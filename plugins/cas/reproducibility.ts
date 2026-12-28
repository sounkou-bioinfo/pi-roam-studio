import { createHash } from "node:crypto";
import type { ContentAddress } from "./store.ts";

export const ENV_DESCRIPTOR_SCHEMA = "pi-roam.env_descriptor.v1" as const;
export const RUN_RECEIPT_SCHEMA = "pi-roam.run_receipt.v1" as const;

export type EnvLayer =
	| { kind: "platform"; os?: string; arch?: string; kernel?: string }
	| { kind: "executable"; name: string; version?: string; digest?: ContentAddress }
	| { kind: "package_lock"; manager: string; path?: string; digest: ContentAddress }
	| { kind: "container_image"; image?: string; digest?: string }
	| { kind: "duckdb"; version?: string; extensions?: Array<{ name: string; version?: string; source?: string }> }
	| { kind: "module"; name: string; version?: string };

export interface EnvDescriptor {
	schema: typeof ENV_DESCRIPTOR_SCHEMA;
	kind: "unknown" | "composite";
	layers: EnvLayer[];
	/** Human annotations — explicitly excluded from envDigest. */
	notes?: string[];
}

export interface ReceiptArtifactRef {
	label?: string;
	path?: string;
	mimeType?: string;
	digest: ContentAddress;
	size: number;
}

export interface RunReceipt {
	schema: typeof RUN_RECEIPT_SCHEMA;
	runId: string;
	plugin: string;
	kind: string;
	label: string;
	createdAt: number;
	codeDigest: ContentAddress;
	inputs: ReceiptArtifactRef[];
	env: EnvDescriptor;
	envDigest: ContentAddress;
	outputDigest: ContentAddress;
	outputs: ReceiptArtifactRef[];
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

export function sealReceipt(body: Omit<RunReceipt, "schema" | "receiptDigest">): RunReceipt {
	const base = { schema: RUN_RECEIPT_SCHEMA, ...body };
	const receiptDigest: ContentAddress = `sha256:${createHash("sha256").update(stableStringify(base)).digest("hex")}`;
	return { ...base, receiptDigest };
}

/** Collect every CAS content address rooted by a retained receipt (for GC reachability). */
export function rootedDigestsOf(receipt: RunReceipt): ContentAddress[] {
	const set = new Set<ContentAddress>();
	set.add(receipt.outputDigest);
	for (const i of receipt.inputs) set.add(i.digest);
	for (const o of receipt.outputs) set.add(o.digest);
	return [...set];
}
