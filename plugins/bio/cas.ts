import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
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

export interface StoredCasObject {
	digest: ContentAddress;
	size: number;
	path: string;
}

export interface RemoteCacheEntry {
	etag: string;
	digest: ContentAddress;
	updatedAt: number;
}

/**
 * Immutable, content-addressed byte store (CAS) under `<root>/sha256/<ab>/<hex>`.
 *
 * Design invariants (carried from pi-bio core):
 * - Blobs are immutable and idempotent: putting identical bytes is a no-op.
 * - Large genomic files (VCF/BCF/BAM/Parquet) stream through sha256 into a temp file
 *   and atomically rename into place without buffering in JS memory.
 * - Remote ETag index is keyed by `(scope, url)` and is strictly storage/dedup,
 *   never freshness.
 */
export class FileCasStore {
	readonly root: string;
	private readonly remoteIndexPath: string;

	constructor(root?: string) {
		const dataDir = process.env.PI_BIO_DATA_DIR || join(homedir(), ".pi", "bio");
		this.root = root || join(dataDir, "cas");
		this.remoteIndexPath = join(this.root, "remote-index.json");
	}

	pathFor(digest: ContentAddress): string {
		const m = DIGEST_RE.exec(digest);
		if (!m) throw new Error(`Invalid content address: ${digest}`);
		const hex = m[1];
		return join(this.root, "sha256", hex.slice(0, 2), hex);
	}

	async has(digest: ContentAddress): Promise<boolean> {
		return existsSync(this.pathFor(digest));
	}

	async stat(digest: ContentAddress): Promise<{ size: number; path: string } | null> {
		const p = this.pathFor(digest);
		try {
			const s = await stat(p);
			return { size: s.size, path: p };
		} catch {
			return null;
		}
	}

	async putBytes(data: Uint8Array | string): Promise<StoredCasObject> {
		const buf = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
		const digest = sha256Bytes(buf);
		const dest = this.pathFor(digest);
		if (existsSync(dest)) {
			return { digest, size: buf.byteLength, path: dest };
		}
		await mkdir(dirname(dest), { recursive: true });
		const tmp = `${dest}.tmp.${randomBytes(6).toString("hex")}`;
		await writeFile(tmp, buf);
		try {
			await rename(tmp, dest);
		} catch {
			await unlink(tmp).catch(() => {});
		}
		return { digest, size: buf.byteLength, path: dest };
	}

	async putFile(filePath: string): Promise<StoredCasObject> {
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
			return { digest, size, path: dest };
		}
		await mkdir(dirname(dest), { recursive: true });
		await rename(tmp, dest);
		return { digest, size, path: dest };
	}

	async readRange(digest: ContentAddress, offset: number, length: number): Promise<Uint8Array> {
		const p = this.pathFor(digest);
		const fh = await open(p, "r");
		try {
			const buf = Buffer.allocUnsafe(length);
			const { bytesRead } = await fh.read(buf, 0, length, offset);
			return bytesRead === length ? new Uint8Array(buf.buffer, buf.byteOffset, bytesRead) : new Uint8Array(buf.subarray(0, bytesRead));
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

	private async loadRemoteIndex(): Promise<Record<string, RemoteCacheEntry>> {
		try {
			return JSON.parse(await readFile(this.remoteIndexPath, "utf8")) as Record<string, RemoteCacheEntry>;
		} catch {
			return {};
		}
	}

	async getRemote(url: string, scope: string): Promise<RemoteCacheEntry | undefined> {
		const idx = await this.loadRemoteIndex();
		const entry = idx[`${scope}\0${url}`];
		if (!entry) return undefined;
		if (!(await this.has(entry.digest))) return undefined;
		return entry;
	}

	async putRemote(url: string, etag: string, digest: ContentAddress, scope: string): Promise<void> {
		await mkdir(this.root, { recursive: true });
		const idx = await this.loadRemoteIndex();
		idx[`${scope}\0${url}`] = { etag, digest, updatedAt: Date.now() };
		const tmp = `${this.remoteIndexPath}.tmp.${randomBytes(4).toString("hex")}`;
		await writeFile(tmp, JSON.stringify(idx, null, 2));
		await rename(tmp, this.remoteIndexPath);
	}
}
