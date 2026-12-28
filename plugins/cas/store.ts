import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, open, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type ContentAddress = `sha256:${string}`;

const DIGEST_RE = /^sha256:([0-9a-f]{64})$/;

export function isContentAddress(v: string): v is ContentAddress {
	return DIGEST_RE.test(v);
}

export function sha256Bytes(data: Uint8Array | string): ContentAddress {
	return `sha256:${createHash("sha256").update(data).digest("hex")}`;
}

export interface StoredCasBlob {
	digest: ContentAddress;
	size: number;
	casPath: string;
}

/**
 * Pure filesystem CAS-of-bytes under `<root>/sha256/<ab>/<hex>`.
 *
 * Intentionally stores ONLY immutable bytes (no mutable JSON indexes):
 * receipts, GC roots, and scoped ETag caches belong in Chord tables.
 */
export class CasBlobStore {
	readonly root: string;

	constructor(root?: string) {
		this.root = root || process.env.PI_ROAM_CAS_DIR || join(homedir(), ".pi", "cas");
	}

	pathFor(digest: ContentAddress): string {
		const m = DIGEST_RE.exec(digest);
		if (!m) throw new Error(`Invalid content address: ${digest}`);
		const hex = m[1];
		return join(this.root, "sha256", hex.slice(0, 2), hex);
	}

	async stat(digest: ContentAddress): Promise<{ exists: boolean; size?: number; casPath?: string }> {
		const p = this.pathFor(digest);
		try {
			const s = await stat(p);
			return { exists: true, size: s.size, casPath: p };
		} catch {
			return { exists: false };
		}
	}

	async putBytes(data: Uint8Array | string): Promise<StoredCasBlob> {
		const buf = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
		const digest = sha256Bytes(buf);
		const dest = this.pathFor(digest);
		if (existsSync(dest)) return { digest, size: buf.byteLength, casPath: dest };
		await mkdir(dirname(dest), { recursive: true });
		const tmp = `${dest}.tmp.${randomBytes(6).toString("hex")}`;
		await writeFile(tmp, buf);
		try {
			await rename(tmp, dest);
		} catch {
			await unlink(tmp).catch(() => {});
		}
		return { digest, size: buf.byteLength, casPath: dest };
	}

	async putFile(filePath: string): Promise<StoredCasBlob> {
		const tmpDir = join(this.root, "tmp");
		await mkdir(tmpDir, { recursive: true });
		const tmp = join(tmpDir, `ingest.${randomBytes(8).toString("hex")}`);
		const hash = createHash("sha256");
		let size = 0;

		await new Promise<void>((resolve, reject) => {
			const rs = createReadStream(filePath);
			const ws = createWriteStream(tmp);
			rs.on("data", (chunk: Buffer | string) => {
				const b = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
				hash.update(b);
				size += b.byteLength;
			});
			rs.on("error", reject);
			ws.on("error", reject);
			ws.on("finish", resolve);
			rs.pipe(ws);
		});

		const digest: ContentAddress = `sha256:${hash.digest("hex")}`;
		const dest = this.pathFor(digest);
		if (existsSync(dest)) {
			await unlink(tmp).catch(() => {});
			return { digest, size, casPath: dest };
		}
		await mkdir(dirname(dest), { recursive: true });
		await rename(tmp, dest);
		return { digest, size, casPath: dest };
	}

	async readRange(digest: ContentAddress, offset: number, length: number): Promise<Uint8Array> {
		const p = this.pathFor(digest);
		const fh = await open(p, "r");
		try {
			const buf = Buffer.allocUnsafe(length);
			const { bytesRead } = await fh.read(buf, 0, length, offset);
			return bytesRead === length
				? new Uint8Array(buf.buffer, buf.byteOffset, bytesRead)
				: new Uint8Array(buf.subarray(0, bytesRead));
		} finally {
			await fh.close();
		}
	}

	async verify(digest: ContentAddress): Promise<{ ok: boolean; expected: ContentAddress; actual?: ContentAddress; size?: number }> {
		const p = this.pathFor(digest);
		if (!existsSync(p)) return { ok: false, expected: digest };
		const hash = createHash("sha256");
		let size = 0;
		await new Promise<void>((resolve, reject) => {
			const rs = createReadStream(p);
			rs.on("data", (chunk: Buffer | string) => {
				const b = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
				hash.update(b);
				size += b.byteLength;
			});
			rs.on("error", reject);
			rs.on("end", resolve);
		});
		const actual: ContentAddress = `sha256:${hash.digest("hex")}`;
		return { ok: actual === digest, expected: digest, actual, size };
	}

	async remove(digest: ContentAddress): Promise<boolean> {
		const p = this.pathFor(digest);
		try {
			await unlink(p);
			return true;
		} catch {
			return false;
		}
	}

	async listAll(): Promise<Array<{ digest: ContentAddress; size: number }>> {
		const base = join(this.root, "sha256");
		if (!existsSync(base)) return [];
		const out: Array<{ digest: ContentAddress; size: number }> = [];
		const buckets = await readdir(base);
		for (const bucket of buckets) {
			if (!/^[0-9a-f]{2}$/.test(bucket)) continue;
			const dir = join(base, bucket);
			const entries = await readdir(dir);
			for (const hex of entries) {
				if (!/^[0-9a-f]{64}$/.test(hex)) continue;
				try {
					const s = await stat(join(dir, hex));
					if (s.isFile()) out.push({ digest: `sha256:${hex}`, size: s.size });
				} catch {
					// skip racing unlink
				}
			}
		}
		return out;
	}
}
