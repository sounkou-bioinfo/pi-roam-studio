import {
	allow,
	arr,
	bool,
	contribute,
	defineFacet,
	EpochMs,
	epochNow,
	method,
	nullable,
	obj,
	queries,
	query,
	str,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { CAS_SWITCHES, Cas, CasToolsKind } from "./contract.ts";
import { casPlugin } from "./plugin.ts";
import { rootedDigestsOf, type RunReceipt, stableStringify } from "./reproducibility.ts";
import { CasBlobStore, type ContentAddress, isContentAddress, sha256Bytes } from "./store.ts";

// Chord durable tables: receipts + scoped remote ETag cache (backed up by pi.backup).
// Large bytes live on disk via CasBlobStore; Chord indexes metadata & GC roots.
const Receipts = casPlugin.table("receipts", {
	version: 1,
	columns: {
		runId: str(),
		plugin: str(),
		kind: str(),
		label: str(),
		receiptDigest: str(),
		receiptJson: str(),
		createdAt: EpochMs,
	},
	key: ["runId"],
});

const RemoteCache = casPlugin.table("remote-cache", {
	version: 1,
	columns: {
		cacheKey: str(), // `${scope}\0${url}`
		scope: str(),
		url: str(),
		etag: str(),
		digest: str(),
		updatedAt: EpochMs,
	},
	key: ["cacheKey"],
});

const ReceiptRow = obj({
	runId: str(),
	plugin: str(),
	kind: str(),
	label: str(),
	receiptDigest: str(),
	receiptJson: str(),
	createdAt: EpochMs,
});

const RemoteRow = obj({
	cacheKey: str(),
	scope: str(),
	url: str(),
	etag: str(),
	digest: str(),
	updatedAt: EpochMs,
});

const CasIndex = casPlugin.local("index", {
	version: 1,
	params: {},
	members: {
		changes: queries(obj({ runId: str(), createdAt: EpochMs }), { all: obj({}) }),
		listReceipts: method(obj({}), arr(ReceiptRow)),
		getReceipt: method(obj({ runId: str() }), nullable(ReceiptRow)),
		putReceipt: method(ReceiptRow, bool()),
		getRemote: method(obj({ cacheKey: str() }), nullable(RemoteRow)),
		putRemote: method(RemoteRow, bool()),
		listRemotes: method(obj({}), arr(RemoteRow)),
		deleteRemote: method(obj({ cacheKey: str() }), bool()),
	},
});

const switches = casPlugin.thingValue(CasToolsKind, "switches", switchesValue(CAS_SWITCHES));
const blobs = new CasBlobStore();

export default defineFacet((host) => {
	serveToolSwitches(host, CasToolsKind, CAS_SWITCHES, switches);

	// Authenticated HTTP 206 Range route for streaming CAS blobs (VCF/BCF/BAM/Parquet/IGV.js)
	contribute(host, casPlugin.id("http"), (self) => {
		self.contribute(Http, {
			routes: {
				[`GET /x/${casPlugin.name}/blob/:digest`]: {
					handler: async (request) => {
						const digest = request.params.digest;
						if (!digest || !isContentAddress(digest)) {
							return { kind: "error", status: 400, message: "Invalid sha256 content address" };
						}
						const st = await blobs.stat(digest);
						if (!st.exists || st.size === undefined) {
							return { kind: "error", status: 404, message: "CAS object not found" };
						}
						return {
							kind: "bytes",
							mime: "application/octet-stream",
							size: st.size,
							ranges: true,
							inline: true,
							read: (offset, length) => blobs.readRange(digest, offset, length),
						};
					},
				},
			},
		});
	});

	host.serve(CasIndex, (_params, self) => {
		const receipts = self.table(Receipts);
		const remotes = self.table(RemoteCache);
		return {
			changes: self.queries(
				receipts,
				{ reads: ["runId", "createdAt"], map: ({ runId, createdAt }) => ({ runId, createdAt }) },
				{ all: () => query(Receipts) },
			),
			listReceipts: (_args, ctx) =>
				self.tx(async (tx) => {
					const out = [];
					for await (const r of tx.rows(receipts, query(Receipts))) out.push(r);
					return out.sort((a, b) => b.createdAt - a.createdAt);
				}, ctx),
			getReceipt: ({ runId }, ctx) => self.tx(async (tx) => (await tx.get(receipts, { runId })) ?? null, ctx),
			putReceipt: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(receipts, row);
					return true;
				}, ctx),
			getRemote: ({ cacheKey }, ctx) => self.tx(async (tx) => (await tx.get(remotes, { cacheKey })) ?? null, ctx),
			putRemote: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(remotes, row);
					return true;
				}, ctx),
			listRemotes: (_args, ctx) =>
				self.tx(async (tx) => {
					const out = [];
					for await (const r of tx.rows(remotes, query(RemoteCache))) out.push(r);
					return out;
				}, ctx),
			deleteRemote: ({ cacheKey }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(remotes, { cacheKey });
					return true;
				}, ctx),
		};
	});

	host.serve(
		Cas,
		(_params, _principal, _admitted, self) => {
			const index = self.get(CasIndex, {});
			const changeRows = self.liveQuery(index.changes.all, {}, { first: 200 });

			async function verifyReceiptInternal(runId: string, ctx: Parameters<typeof index.getReceipt>[1]) {
				const row = await index.getReceipt({ runId }, ctx);
				if (!row) return { ok: false, error: `Receipt not found for runId '${runId}'` };
				const receipt = JSON.parse(row.receiptJson) as RunReceipt;
				const { receiptDigest, ...rest } = receipt;
				const expected = sha256Bytes(stableStringify(rest));
				const receiptDigestValid = expected === receiptDigest;
				const output = await blobs.verify(receipt.outputDigest);
				const inputs = [];
				for (const inp of receipt.inputs) {
					const v = await blobs.verify(inp.digest);
					inputs.push({ path: inp.path, digest: inp.digest, ok: v.ok });
				}
				const outputs = [];
				for (const o of receipt.outputs) {
					const v = await blobs.verify(o.digest);
					outputs.push({ label: o.label, digest: o.digest, ok: v.ok });
				}
				const ok = receiptDigestValid && output.ok && inputs.every((i) => i.ok) && outputs.every((o) => o.ok);
				return { runId, ok, receiptDigestValid, outputValid: output.ok, inputs, outputs };
			}

			async function runGcInternal(dryRun: boolean, ctx: Parameters<typeof index.listReceipts>[1]) {
				const rows = await index.listReceipts({}, ctx);
				const rooted = new Set<ContentAddress>();
				for (const r of rows) {
					if (isContentAddress(r.receiptDigest)) rooted.add(r.receiptDigest);
					try {
						const parsed = JSON.parse(r.receiptJson) as RunReceipt;
						for (const d of rootedDigestsOf(parsed)) rooted.add(d);
					} catch {
						// ignore corrupt receipt JSON
					}
				}
				const all = await blobs.listAll();
				const reclaimed: Array<{ digest: ContentAddress; size: number }> = [];
				let reclaimedBytes = 0;
				for (const b of all) {
					if (!rooted.has(b.digest)) {
						if (!dryRun) await blobs.remove(b.digest);
						reclaimed.push(b);
						reclaimedBytes += b.size;
					}
				}
				// Sweep dangling remote-cache entries whose blobs are no longer rooted
				let sweptRemotes = 0;
				const remotes = await index.listRemotes({}, ctx);
				for (const rem of remotes) {
					if (!isContentAddress(rem.digest) || !rooted.has(rem.digest)) {
						if (!dryRun) await index.deleteRemote({ cacheKey: rem.cacheKey }, ctx);
						sweptRemotes += 1;
					}
				}
				return {
					dryRun,
					totalBlobs: all.length,
					rootedBlobs: rooted.size,
					reclaimedCount: reclaimed.length,
					reclaimedBytes,
					sweptRemotes,
				};
			}

			return {
				rev: self.derive([changeRows], ([{ rows }]) =>
					`${rows.length}:${rows.reduce((m, r) => Math.max(m, r.createdAt), 0)}`,
				),
				putFile: ({ path }) => blobs.putFile(path),
				putBytes: ({ dataBase64 }) => blobs.putBytes(Buffer.from(dataBase64, "base64")),
				stat: ({ digest }) => {
					if (!isContentAddress(digest)) throw new Error(`Invalid content address: ${digest}`);
					return blobs.stat(digest);
				},
				verify: ({ digest }) => {
					if (!isContentAddress(digest)) throw new Error(`Invalid content address: ${digest}`);
					return blobs.verify(digest);
				},
				recordReceipt: async ({ receiptJson }, ctx) => {
					const parsed = JSON.parse(receiptJson) as RunReceipt;
					if (!parsed.runId || !parsed.receiptDigest) {
						throw new Error("Invalid RunReceipt: runId and receiptDigest are required");
					}
					await blobs.putBytes(receiptJson);
					await index.putReceipt(
						{
							runId: parsed.runId,
							plugin: parsed.plugin || "unknown",
							kind: parsed.kind || "run",
							label: parsed.label || parsed.runId,
							receiptDigest: parsed.receiptDigest,
							receiptJson,
							createdAt: parsed.createdAt || epochNow(),
						},
						ctx,
					);
					return { receiptDigest: parsed.receiptDigest };
				},
				listReceipts: async ({ limit, plugin }, ctx) => {
					const rows = await index.listReceipts({}, ctx);
					const filtered = plugin ? rows.filter((r) => r.plugin === plugin) : rows;
					const sliced = filtered.slice(0, limit && limit > 0 ? limit : 50);
					return {
						reply: JSON.stringify({
							receipts: sliced.map((r) => JSON.parse(r.receiptJson)),
						}),
					};
				},
				verifyReceipt: async ({ runId }, ctx) => ({
					reply: JSON.stringify(await verifyReceiptInternal(runId, ctx)),
				}),
				getRemote: async ({ scope, url }, ctx) => {
					const row = await index.getRemote({ cacheKey: `${scope}\0${url}` }, ctx);
					if (!row || !isContentAddress(row.digest)) return { reply: JSON.stringify({ hit: false }) };
					const st = await blobs.stat(row.digest);
					if (!st.exists) return { reply: JSON.stringify({ hit: false }) };
					return { reply: JSON.stringify({ hit: true, etag: row.etag, digest: row.digest, casPath: st.casPath }) };
				},
				putRemote: async ({ scope, url, etag, digest }, ctx) => {
					if (!isContentAddress(digest)) throw new Error(`Invalid content address: ${digest}`);
					await index.putRemote(
						{ cacheKey: `${scope}\0${url}`, scope, url, etag, digest, updatedAt: epochNow() },
						ctx,
					);
					return { ok: true };
				},
				gc: async ({ dryRun }, ctx) => ({
					reply: JSON.stringify(await runGcInternal(dryRun !== false, ctx)),
				}),
				toolCall: async ({ action, args }, ctx) => {
					const a = args ? (JSON.parse(args) as Record<string, unknown>) : {};
					if (action === "cas_put_file") {
						const p = typeof a.path === "string" ? a.path : "";
						if (!p) throw new Error("cas_put_file requires path");
						return { reply: JSON.stringify(await blobs.putFile(p)) };
					}
					if (action === "cas_verify") {
						if (typeof a.runId === "string" && a.runId.trim()) {
							return { reply: JSON.stringify(await verifyReceiptInternal(a.runId.trim(), ctx)) };
						}
						const digest = typeof a.digest === "string" ? a.digest : "";
						if (!isContentAddress(digest)) throw new Error("cas_verify requires runId or valid sha256 digest");
						return { reply: JSON.stringify(await blobs.verify(digest)) };
					}
					if (action === "cas_receipts") {
						const rows = await index.listReceipts({}, ctx);
						const plugin = typeof a.plugin === "string" ? a.plugin : undefined;
						const filtered = plugin ? rows.filter((r) => r.plugin === plugin) : rows;
						return { reply: JSON.stringify({ receipts: filtered.slice(0, 30).map((r) => JSON.parse(r.receiptJson)) }) };
					}
					if (action === "cas_gc") {
						return { reply: JSON.stringify(await runGcInternal(a.dryRun !== false, ctx)) };
					}
					throw new Error(`Unknown cas action: ${action}`);
				},
			};
		},
		{ admit: (_params, _principal, self) => self.derive([], () => allow({})) },
	);
});
