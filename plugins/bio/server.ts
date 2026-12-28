import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { pluginFile } from "@earendil-works/chord/plugins";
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
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { FileCasStore, isContentAddress, sha256Bytes } from "./cas.ts";
import { BIO_SWITCHES, BioAgent, BioToolsKind } from "./contract.ts";
import { queryBiomedicalEvidence } from "./evidence.ts";
import { QuartoEnginesRef } from "./extensions.ts";
import { bioPlugin } from "./plugin.ts";
import {
	buildObservedEnv,
	computeEnvDigest,
	extractReferencedFiles,
	type InputRef,
	type RunReceipt,
	sealReceipt,
	verifyRunReceipt,
} from "./reproducibility.ts";
import { buildVcfDataset, VCF_MIME, type VcfDataset } from "./vcf.ts";

// ---------------------------------------------------------------------------
// Crash-isolated DuckDB / DuckHTS Node child worker
// ---------------------------------------------------------------------------
interface WorkerResp {
	id: string;
	ok: boolean;
	data?: any;
	error?: string;
}

class BioDuckWorker {
	private child: ChildProcessWithoutNullStreams | null = null;
	private pending = new Map<string, { resolve: (r: WorkerResp) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
	private queue: Promise<unknown> = Promise.resolve();

	private ensureStarted(): ChildProcessWithoutNullStreams {
		if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
		const child = spawn(process.execPath, [pluginFile("bio-worker.mjs")], {
			stdio: ["pipe", "pipe", "pipe"],
			env: { ...process.env },
		});
		const rl = createInterface({ input: child.stdout });
		rl.on("line", (line) => {
			const trimmed = line.trim();
			if (!trimmed) return;
			try {
				const msg = JSON.parse(trimmed) as WorkerResp;
				const p = this.pending.get(msg.id);
				if (p) {
					clearTimeout(p.timer);
					this.pending.delete(msg.id);
					p.resolve(msg);
				}
			} catch {
				// ignore
			}
		});
		child.on("close", (code) => {
			for (const [, p] of this.pending) {
				clearTimeout(p.timer);
				p.reject(new Error(`Bio DuckDB worker exited (code ${code ?? "null"}) — auto-restarts on next query`));
			}
			this.pending.clear();
			this.child = null;
		});
		this.child = child;
		return child;
	}

	request(op: "tables" | "sql", sql = ""): Promise<any> {
		const next = this.queue.then(
			() =>
				new Promise<any>((resolvePromise, rejectPromise) => {
					const child = this.ensureStarted();
					const id = randomUUID();
					const timer = setTimeout(() => {
						this.pending.delete(id);
						child.kill("SIGKILL");
						rejectPromise(new Error("Bio DuckDB query timed out after 120s"));
					}, 120_000);
					this.pending.set(id, {
						resolve: (r) => (r.ok ? resolvePromise(r.data) : rejectPromise(new Error(r.error || "DuckDB error"))),
						reject: rejectPromise,
						timer,
					});
					child.stdin.write(`${JSON.stringify({ id, op, sql })}\n`);
				}),
		);
		this.queue = next.catch(() => {});
		return next;
	}

	stop(): void {
		if (this.child && this.child.exitCode === null) {
			try {
				this.child.stdin.end();
			} catch {
				// ignore
			}
			this.child.kill("SIGTERM");
		}
		this.child = null;
	}
}

// ---------------------------------------------------------------------------
// Session-isolated persistent R worker (r-worker.R)
// ---------------------------------------------------------------------------
class BioRWorker {
	private child: ChildProcessWithoutNullStreams | null = null;
	private pending = new Map<string, { resolve: (r: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
	private queue: Promise<unknown> = Promise.resolve();

	private ensureStarted(): ChildProcessWithoutNullStreams {
		if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
		const child = spawn("Rscript", ["--vanilla", pluginFile("r-worker.R")], {
			stdio: ["pipe", "pipe", "pipe"],
			env: { ...process.env },
		});
		const rl = createInterface({ input: child.stdout });
		rl.on("line", (line) => {
			const trimmed = line.trim();
			if (!trimmed) return;
			try {
				const msg = JSON.parse(trimmed);
				const p = this.pending.get(msg.id);
				if (p) {
					clearTimeout(p.timer);
					this.pending.delete(msg.id);
					p.resolve(msg);
				}
			} catch {
				// ignore
			}
		});
		child.on("close", (code) => {
			for (const [, p] of this.pending) {
				clearTimeout(p.timer);
				p.reject(new Error(`Bio R worker exited (code ${code ?? "null"})`));
			}
			this.pending.clear();
			this.child = null;
		});
		this.child = child;
		return child;
	}

	request(op: "eval" | "env" | "reset", code = ""): Promise<any> {
		const next = this.queue.then(
			() =>
				new Promise<any>((resolvePromise, rejectPromise) => {
					const child = this.ensureStarted();
					const id = randomUUID();
					const timer = setTimeout(() => {
						this.pending.delete(id);
						child.kill("SIGINT");
						rejectPromise(new Error("R execution timed out after 180s"));
					}, 180_000);
					this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
					child.stdin.write(`${JSON.stringify({ id, op, code })}\n`);
				}),
		);
		this.queue = next.catch(() => {});
		return next;
	}

	stop(): void {
		if (this.child && this.child.exitCode === null) this.child.kill("SIGTERM");
		this.child = null;
	}
}

const G = globalThis as Record<string, unknown>;
(G.__piRoamBioDuck as { stop?: () => void } | undefined)?.stop?.();
const duckWorker = new BioDuckWorker();
G.__piRoamBioDuck = duckWorker;

const prevR = G.__piRoamBioRKernels as Map<string, { stop: () => void }> | undefined;
if (prevR) {
	for (const k of prevR.values()) k.stop();
	prevR.clear();
}
const rWorkers = new Map<string, BioRWorker>();
G.__piRoamBioRKernels = rWorkers;

function getR(session = "default"): BioRWorker {
	const key = session.trim() || "default";
	let w = rWorkers.get(key);
	if (!w) {
		w = new BioRWorker();
		rWorkers.set(key, w);
	}
	return w;
}

// ---------------------------------------------------------------------------
// Chord Durable Run History (zero-polling reactive rev push)
// ---------------------------------------------------------------------------
const Runs = bioPlugin.table("runs-v2", {
	version: 1,
	columns: {
		id: str(),
		kind: str(), // "sql" | "r" | "evidence"
		label: str(),
		input: str(),
		output: str(),
		error: str(),
		mediaJson: str(),
		receiptJson: str(),
		createdAt: EpochMs,
	},
	key: ["id"],
});

const RunObj = obj({
	id: str(),
	kind: str(),
	label: str(),
	input: str(),
	output: str(),
	error: str(),
	mediaJson: str(),
	receiptJson: str(),
	createdAt: EpochMs,
});

const BioStore = bioPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		changes: queries(obj({ id: str(), createdAt: EpochMs }), { all: obj({}) }),
		listRuns: method(obj({}), arr(RunObj)),
		getRun: method(obj({ id: str() }), nullable(RunObj)),
		putRun: method(RunObj, bool()),
	},
});

const switches = bioPlugin.thingValue(BioToolsKind, "switches", { ...switchesValue(BIO_SWITCHES), version: 2 });
const cas = new FileCasStore();

async function snapshotInputsFromSql(sql: string): Promise<InputRef[]> {
	const refs: InputRef[] = [];
	for (const p of extractReferencedFiles(sql)) {
		if (!existsSync(p)) continue;
		try {
			const stored = await cas.putFile(p);
			refs.push({ path: p, digest: stored.digest, size: stored.size });
		} catch {
			// skip unreadable paths
		}
	}
	return refs;
}

async function sealAndStoreRun(opts: {
	runId: string;
	kind: "sql" | "r" | "evidence";
	label: string;
	input: string;
	output: string;
	media: Array<{ mimeType: string; data: string }>;
	inputs: InputRef[];
	duckdbVersion?: string;
	duckdbExtensions?: Array<{ name: string; version?: string; source?: string }>;
	rVersion?: string;
}): Promise<RunReceipt> {
	const env = buildObservedEnv({
		duckdbVersion: opts.duckdbVersion,
		duckdbExtensions: opts.duckdbExtensions,
		rVersion: opts.rVersion,
	});
	const envDigest = computeEnvDigest(env);
	const outObj = await cas.putBytes(opts.output);
	const mediaDigests = [];
	for (const m of opts.media) {
		const mObj = await cas.putBytes(Buffer.from(m.data, "base64"));
		mediaDigests.push({ mimeType: m.mimeType, digest: mObj.digest, size: mObj.size });
	}
	const receipt = sealReceipt({
		runId: opts.runId,
		kind: opts.kind,
		label: opts.label,
		createdAt: epochNow(),
		codeDigest: sha256Bytes(opts.input),
		inputs: opts.inputs,
		env,
		envDigest,
		outputDigest: outObj.digest,
		mediaDigests,
	});
	await cas.putBytes(JSON.stringify(receipt, null, 2));
	return receipt;
}

function buildVcfMedia(
	data: any,
	title?: string,
	provenance?: VcfDataset["provenance"],
): Array<{ mimeType: string; data: string }> {
	if (!data || !Array.isArray(data.columns) || !Array.isArray(data.records)) return [];
	const dataset = buildVcfDataset(data.columns, data.records, title, provenance);
	if (!dataset) return [];
	return [{ mimeType: VCF_MIME, data: Buffer.from(JSON.stringify(dataset), "utf8").toString("base64") }];
}

export default defineFacet((host) => {
	serveToolSwitches(host, BioToolsKind, BIO_SWITCHES, switches);

	// Authenticated HTTP Range route for streaming CAS blobs (indexed VCF/BCF/BAM/Parquet/receipts)
	contribute(host, bioPlugin.id("cas-http"), (self) => {
		self.contribute(Http, {
			routes: {
				[`GET /x/${bioPlugin.name}/cas/:digest`]: {
					handler: async (request) => {
						const digest = request.params.digest;
						if (!digest || !isContentAddress(digest)) {
							return { kind: "error", status: 400, message: "Invalid sha256 content address" };
						}
						const st = await cas.stat(digest);
						if (!st) return { kind: "error", status: 404, message: "CAS object not found" };
						return {
							kind: "bytes",
							mime: "application/octet-stream",
							size: st.size,
							ranges: true,
							inline: true,
							read: (offset, length) => cas.readRange(digest, offset, length),
						};
					},
				},
			},
		});
	});

	// Optional Pi Roam Quarto integration: registers Bio DuckHTS as a live Quarto Workbench engine
	contribute(host, bioPlugin.id("quarto-engine"), (self) => {
		self.contribute(QuartoEnginesRef, {
			id: "bio-duckhts",
			label: "Bio DuckHTS (science.duckdb)",
			kinds: ["sql", "vcf"],
			execute: async ({ source }) => {
				try {
					const inputs = await snapshotInputsFromSql(source);
					const data = await duckWorker.request("sql", source);
					const output = data.table || `(${data.rowCount} rows)`;
					const receipt = await sealAndStoreRun({
						runId: uuidv7(),
						kind: "sql",
						label: "Quarto · Bio DuckHTS",
						input: source,
						output,
						media: [],
						inputs,
						duckdbVersion: data.duckdbVersion,
						duckdbExtensions: data.extensions,
					});
					const media = buildVcfMedia(data, "DuckHTS · VCF Schema Inspector", {
						receiptDigest: receipt.receiptDigest,
						envDigest: receipt.envDigest,
						codeDigest: receipt.codeDigest,
						inputs: receipt.inputs,
					});
					return { output, media };
				} catch (err) {
					return {
						output: "",
						error: err instanceof Error ? err.message : String(err),
					};
				}
			},
		});
	});

	host.serve(BioStore, (_params, self) => {
		const runs = self.table(Runs);
		return {
			changes: self.queries(
				runs,
				{ reads: ["id", "createdAt"], map: ({ id, createdAt }) => ({ id, createdAt }) },
				{ all: () => query(Runs) },
			),
			listRuns: (_args, ctx) =>
				self.tx(async (tx) => {
					const out = [];
					for await (const r of tx.rows(runs, query(Runs))) out.push(r);
					return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, 30);
				}, ctx),
			getRun: ({ id }, ctx) => self.tx(async (tx) => (await tx.get(runs, { id })) ?? null, ctx),
			putRun: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(runs, row);
					return true;
				}, ctx),
		};
	});

	host.serve(
		BioAgent,
		(_params, _principal, _admitted, self) => {
			const store = self.get(BioStore, {});
			const changeRows = self.liveQuery(store.changes.all, {}, { first: 200 });

			async function execSql(sql: string, label: string | undefined, ctx: Parameters<typeof store.putRun>[1]) {
				const runId = uuidv7();
				const inputs = await snapshotInputsFromSql(sql);
				try {
					const data = await duckWorker.request("sql", sql);
					const output = data.table || `(${data.rowCount} rows)`;
					const receipt = await sealAndStoreRun({
						runId,
						kind: "sql",
						label: label || "DuckDB SQL",
						input: sql,
						output,
						media: [],
						inputs,
						duckdbVersion: data.duckdbVersion,
						duckdbExtensions: data.extensions,
					});
					const media = buildVcfMedia(data, label || "VCF / BCF Schema Inspector", {
						receiptDigest: receipt.receiptDigest,
						envDigest: receipt.envDigest,
						codeDigest: receipt.codeDigest,
						inputs: receipt.inputs,
					});
					await store.putRun(
						{
							id: runId,
							kind: "sql",
							label: label || "DuckDB SQL",
							input: sql,
							output,
							error: "",
							mediaJson: JSON.stringify(media),
							receiptJson: JSON.stringify(receipt),
							createdAt: receipt.createdAt,
						},
						ctx,
					);
					return { ...data, media, receipt };
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					await store.putRun(
						{
							id: runId,
							kind: "sql",
							label: label || "DuckDB SQL",
							input: sql,
							output: "",
							error: msg,
							mediaJson: "[]",
							receiptJson: "{}",
							createdAt: epochNow(),
						},
						ctx,
					);
					throw err;
				}
			}

			async function execR(code: string, session: string | undefined, ctx: Parameters<typeof store.putRun>[1]) {
				const runId = uuidv7();
				const res = await getR(session).request("eval", code);
				const media = Array.isArray(res.images) ? res.images : [];
				const output = res.output ?? "";
				const receipt = await sealAndStoreRun({
					runId,
					kind: "r",
					label: `R (${session || "default"})`,
					input: code,
					output,
					media,
					inputs: [],
					rVersion: typeof res.rVersion === "string" ? res.rVersion : "R",
				});
				await store.putRun(
					{
						id: runId,
						kind: "r",
						label: `R (${session || "default"})`,
						input: code,
						output,
						error: res.error ?? "",
						mediaJson: JSON.stringify(media),
						receiptJson: JSON.stringify(receipt),
						createdAt: receipt.createdAt,
					},
					ctx,
				);
				return {
					ok: Boolean(res.ok),
					output,
					error: res.error ?? "",
					media,
					env: res.env ?? [],
					receipt,
				};
			}

			async function execEvidence(source: string, q: string, ctx: Parameters<typeof store.putRun>[1]) {
				const runId = uuidv7();
				const data = await queryBiomedicalEvidence(source, q);
				const output = JSON.stringify(data, null, 2);
				const receipt = await sealAndStoreRun({
					runId,
					kind: "evidence",
					label: `${source}: ${q}`,
					input: `${source} ${q}`,
					output,
					media: [],
					inputs: [],
				});
				await store.putRun(
					{
						id: runId,
						kind: "evidence",
						label: `${source}: ${q}`,
						input: `${source} ${q}`,
						output,
						error: "",
						mediaJson: "[]",
						receiptJson: JSON.stringify(receipt),
						createdAt: receipt.createdAt,
					},
					ctx,
				);
				return { ...data, receipt };
			}

			async function verifyRunById(runId: string, ctx: Parameters<typeof store.getRun>[1]) {
				const row = await store.getRun({ id: runId }, ctx);
				if (!row || !row.receiptJson || row.receiptJson === "{}") {
					return { ok: false, error: `No receipt found for run ${runId}` };
				}
				const receipt = JSON.parse(row.receiptJson) as RunReceipt;
				return { runId, ...(await verifyRunReceipt(receipt, cas)) };
			}

			return {
				rev: self.derive([changeRows], ([{ rows }]) =>
					`${rows.length}:${rows.reduce((m, r) => Math.max(m, r.createdAt), 0)}`,
				),
				listTables: async () => ({ reply: JSON.stringify(await duckWorker.request("tables")) }),
				runSql: async ({ sql, label }, ctx) => ({ reply: JSON.stringify(await execSql(sql, label, ctx)) }),
				runR: async ({ code, session }, ctx) => ({ reply: JSON.stringify(await execR(code, session, ctx)) }),
				resetR: async ({ session }) => ({ reply: JSON.stringify(await getR(session).request("reset")) }),
				queryEvidence: async ({ source, query: q }, ctx) => ({
					reply: JSON.stringify(await execEvidence(source, q, ctx)),
				}),
				recentRuns: async (_args, ctx) => {
					const list = await store.listRuns({}, ctx);
					return {
						reply: JSON.stringify({
							runs: list.map((r) => ({
								...r,
								media: (() => {
									try {
										return JSON.parse(r.mediaJson || "[]");
									} catch {
										return [];
									}
								})(),
								receipt: (() => {
									try {
										const p = JSON.parse(r.receiptJson || "{}");
										return p && p.receiptDigest ? p : null;
									} catch {
										return null;
									}
								})(),
							})),
						}),
					};
				},
				verifyReceipt: async ({ runId }, ctx) => ({ reply: JSON.stringify(await verifyRunById(runId, ctx)) }),
				toolCall: async ({ action, args }, ctx) => {
					const a = args ? (JSON.parse(args) as Record<string, unknown>) : {};
					if (action === "bio_tables") {
						return { reply: JSON.stringify(await duckWorker.request("tables")) };
					}
					if (action === "bio_receipts") {
						const list = await store.listRuns({}, ctx);
						return {
							reply: JSON.stringify({
								receipts: list
									.map((r) => {
										try {
											const p = JSON.parse(r.receiptJson || "{}");
											return p && p.receiptDigest ? p : null;
										} catch {
											return null;
										}
									})
									.filter(Boolean),
							}),
						};
					}
					if (action === "bio_verify") {
						const runId = typeof a.runId === "string" ? a.runId : "";
						if (!runId) throw new Error("bio_verify requires runId");
						return { reply: JSON.stringify(await verifyRunById(runId, ctx)) };
					}
					if (action === "bio_sql") {
						const sql = typeof a.sql === "string" ? a.sql : "";
						if (!sql.trim()) throw new Error("bio_sql requires sql");
						return { reply: JSON.stringify(await execSql(sql, typeof a.label === "string" ? a.label : undefined, ctx)) };
					}
					if (action === "bio_r_eval") {
						const code = typeof a.code === "string" ? a.code : "";
						if (!code.trim()) throw new Error("bio_r_eval requires code");
						return { reply: JSON.stringify(await execR(code, typeof a.session === "string" ? a.session : undefined, ctx)) };
					}
					if (action === "bio_r_reset") {
						return {
							reply: JSON.stringify(
								await getR(typeof a.session === "string" ? a.session : undefined).request("reset"),
							),
						};
					}
					if (action === "bio_evidence") {
						const source = typeof a.source === "string" ? a.source : "opentargets";
						const q = typeof a.query === "string" ? a.query : "";
						return { reply: JSON.stringify(await execEvidence(source, q, ctx)) };
					}
					throw new Error(`Unknown bio action: ${action}`);
				},
			};
		},
		{ admit: (_params, _principal, self) => self.derive([], () => allow({})) },
	);
});
