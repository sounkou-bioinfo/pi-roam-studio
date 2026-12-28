import { createHash } from "node:crypto";
import { arch, platform, release } from "node:os";
import type { ContentAddress, FileCasStore } from "./cas.ts";

export const ENV_DESCRIPTOR_SCHEMA = "pi-bio.env_descriptor.v1" as const;
export const RUN_RECEIPT_SCHEMA = "pi-bio.run_receipt.v1" as const;

export type EnvLayer =
	| { kind: "platform"; os: string; arch: string; kernel: string }
	| { kind: "executable"; name: string; version?: string }
	| { kind: "duckdb"; version?: string; extensions?: Array<{ name: string; version?: string; source?: string }> };

export interface EnvDescriptor {
	schema: typeof ENV_DESCRIPTOR_SCHEMA;
	kind: "unknown" | "composite";
	layers: EnvLayer[];
}

export interface InputRef {
	path: string;
	digest: ContentAddress;
	size: number;
}

export interface RunReceipt {
	schema: typeof RUN_RECEIPT_SCHEMA;
	runId: string;
	kind: "sql" | "r" | "evidence";
	label: string;
	createdAt: number;
	codeDigest: ContentAddress;
	inputs: InputRef[];
	env: EnvDescriptor;
	envDigest: ContentAddress;
	outputDigest: ContentAddress;
	mediaDigests: Array<{ mimeType: string; digest: ContentAddress; size: number }>;
	receiptDigest: ContentAddress;
}

export function stableStringify(v: unknown): string {
	if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
	if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
	const o = v as Record<string, unknown>;
	const keys = Object.keys(o)
		.filter((k) => o[k] !== undefined)
		.sort();
	return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(",")}}`;
}

function cmp(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeLayer(l: EnvLayer): EnvLayer {
	if (l.kind === "duckdb" && l.extensions) {
		return {
			...l,
			extensions: [...l.extensions].sort((a, b) => cmp(stableStringify(a), stableStringify(b))),
		};
	}
	return l;
}

export function canonicalEnvDescriptor(env: EnvDescriptor): string {
	const layers = env.layers.map(normalizeLayer).sort((a, b) => cmp(stableStringify(a), stableStringify(b)));
	return stableStringify({ schema: env.schema, kind: env.kind, layers });
}

export function computeEnvDigest(env: EnvDescriptor): ContentAddress {
	return `sha256:${createHash("sha256").update(canonicalEnvDescriptor(env)).digest("hex")}`;
}

export function buildObservedEnv(opts: {
	duckdbVersion?: string;
	duckdbExtensions?: Array<{ name: string; version?: string; source?: string }>;
	rVersion?: string;
}): EnvDescriptor {
	const layers: EnvLayer[] = [
		{ kind: "platform", os: platform(), arch: arch(), kernel: release() },
		{ kind: "executable", name: "node", version: process.version },
	];
	if (opts.duckdbVersion || (opts.duckdbExtensions && opts.duckdbExtensions.length > 0)) {
		layers.push({
			kind: "duckdb",
			version: opts.duckdbVersion,
			extensions: opts.duckdbExtensions,
		});
	}
	if (opts.rVersion) {
		layers.push({ kind: "executable", name: "R", version: opts.rVersion });
	}
	return {
		schema: ENV_DESCRIPTOR_SCHEMA,
		kind: layers.length > 0 ? "composite" : "unknown",
		layers,
	};
}

export function sealReceipt(body: Omit<RunReceipt, "schema" | "receiptDigest">): RunReceipt {
	const base = { schema: RUN_RECEIPT_SCHEMA, ...body };
	const receiptDigest: ContentAddress = `sha256:${createHash("sha256").update(stableStringify(base)).digest("hex")}`;
	return { ...base, receiptDigest };
}

export async function verifyRunReceipt(
	receipt: RunReceipt,
	cas: FileCasStore,
): Promise<{
	ok: boolean;
	receiptDigestValid: boolean;
	outputValid: boolean;
	inputs: Array<{ path: string; digest: ContentAddress; ok: boolean }>;
}> {
	const { receiptDigest, ...rest } = receipt;
	const expected: ContentAddress = `sha256:${createHash("sha256").update(stableStringify(rest)).digest("hex")}`;
	const receiptDigestValid = expected === receiptDigest;
	const outCheck = await cas.verify(receipt.outputDigest);
	const inputs = [];
	for (const inp of receipt.inputs) {
		const c = await cas.verify(inp.digest);
		inputs.push({ path: inp.path, digest: inp.digest, ok: c.ok });
	}
	const ok = receiptDigestValid && outCheck.ok && inputs.every((i) => i.ok);
	return { ok, receiptDigestValid, outputValid: outCheck.ok, inputs };
}

/** Extract local file paths referenced in DuckDB/DuckHTS table functions (read_bcf, read_parquet, read_csv, etc.). */
export function extractReferencedFiles(sql: string): string[] {
	const out = new Set<string>();
	const re = /\b(?:read_bcf|read_vcf|read_bam|read_cram|read_bed|read_gff|read_fasta|read_fastq|read_parquet|read_csv|read_csv_auto|read_json)\s*\(\s*'([^']+)'/gi;
	let m: RegExpExecArray | null;
	while ((m = re.exec(sql)) !== null) {
		const p = m[1].trim();
		if (p && !/^https?:\/\//i.test(p) && !/^s3:\/\//i.test(p) && !p.includes("*")) {
			out.add(p);
		}
	}
	return [...out];
}
