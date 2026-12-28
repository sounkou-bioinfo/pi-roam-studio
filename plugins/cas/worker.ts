import {
	agentTool,
	bool,
	contribute,
	defineFacet,
	type JsonValue,
	obj,
	opt,
	str,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	type CodeModeTool,
	defineTool,
	switchedTools,
	switchesTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { CAS_SWITCHES, Cas, CasToolsKind } from "./contract.ts";
import { casPlugin } from "./plugin.ts";

function callCas(action: (typeof CAS_SWITCHES)[number], args: Record<string, unknown>, context: any) {
	return chord(async (ctx) => {
		const remote = await ctx.get(Cas, {});
		return remote.toolCall({ action, args: JSON.stringify(args) }, ctx);
	}, context);
}

function casTools(): CodeModeTool[] {
	return [
		defineTool({
			name: agentTool(CasToolsKind.name, "cas_put_file"),
			description: "Stream a local file into Pi Roam's immutable sha256 CAS byte store and return its content address.",
			parameters: obj({ path: str() }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callCas("cas_put_file", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(CasToolsKind.name, "cas_verify"),
			description: "Verify byte-level sha256 integrity of a CAS digest or a sealed RunReceipt (by runId).",
			parameters: obj({ digest: opt(str()), runId: opt(str()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callCas("cas_verify", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(CasToolsKind.name, "cas_receipts"),
			description: "List sealed RunReceipts stored in Chord's provenance ledger (optionally filtered by plugin name).",
			parameters: obj({ plugin: opt(str()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callCas("cas_receipts", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(CasToolsKind.name, "cas_gc"),
			description: "Inspect or reclaim unreferenced CAS blobs not rooted by any retained RunReceipt (defaults to dryRun=true).",
			parameters: obj({ dryRun: opt(bool()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callCas("cas_gc", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
	];
}

export default defineFacet((host, self) => {
	switchesTools(self, CasToolsKind, {
		description:
			"Generic content-addressed byte store (sha256) and observed EnvDescriptor / RunReceipt provenance ledger for Pi Roam.",
		instructions:
			"Use `cas_put_file` to snapshot input/output artifacts by sha256, `cas_receipts` to inspect provenance, `cas_verify` to verify byte integrity, and `cas_gc` (default dryRun=true) to check unreferenced blobs.",
		names: CAS_SWITCHES,
		seed: "CAS",
	});
	contribute(host, casPlugin.id("agent"), (part) => {
		switchedTools(part, CasToolsKind, casTools());
	});
});
