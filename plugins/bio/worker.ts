import {
	agentTool,
	contribute,
	defineFacet,
	type JsonValue,
	obj,
	oneOf,
	opt,
	str,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	type CodeModeTool,
	defineTool,
	Shows,
	switchedTools,
	switchesTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { BIO_SWITCHES, BioAgent, BioToolsKind } from "./contract.ts";
import { bioPlugin } from "./plugin.ts";

function callBio(action: (typeof BIO_SWITCHES)[number], args: Record<string, unknown>, context: any, showPane = false) {
	return chord(async (ctx) => {
		const remote = await ctx.get(BioAgent, {});
		const reply = await remote.toolCall({ action, args: JSON.stringify(args) }, ctx);
		if (showPane) {
			try {
				await (await ctx.get(Shows, {})).showPart({ part: bioPlugin.id("pane"), value: undefined }, ctx);
			} catch {
				// ignore if no side-pane host
			}
		}
		return reply;
	}, context);
}

function bioTools(): CodeModeTool[] {
	return [
		defineTool({
			name: agentTool(BioToolsKind.name, "bio_tables"),
			description: "List all durable scientific DuckDB tables, row counts, column schemas, and DuckHTS extension status in science.duckdb.",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => {
				const res = await callBio("bio_tables", {}, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(BioToolsKind.name, "bio_sql"),
			description: "Run bounded SQL over the durable science.duckdb bioinformatics workspace (supports Parquet, VCF/BCF/BAM via DuckHTS if loaded).",
			parameters: obj({ sql: str(), label: opt(str()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callBio("bio_sql", args, context, true);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(BioToolsKind.name, "bio_r_eval"),
			description: "Execute R code in a session-isolated persistent R worker with automatic ragg PNG plot capture (returned directly to vision).",
			parameters: obj({ code: str(), session: opt(str()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callBio("bio_r_eval", args, context, true);
				const parsed = JSON.parse(res.reply) as { media?: Array<{ mimeType: string; data: string }> };
				const media = Array.isArray(parsed.media) ? parsed.media : [];
				const summary = { ...parsed, media: media.map((m) => ({ mimeType: m.mimeType })) };
				if (!media.length) return answered(summary as JsonValue);
				return {
					output: [
						{ type: "text" as const, text: JSON.stringify(summary, null, 2) },
						...media.map((m) => ({ type: "image" as const, mimeType: m.mimeType || "image/png", data: m.data })),
					],
					structuredOutput: summary as JsonValue,
				};
			},
		}),
		defineTool({
			name: agentTool(BioToolsKind.name, "bio_r_reset"),
			description: "Reset a session's persistent R scratch environment cleanly.",
			parameters: obj({ session: opt(str()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callBio("bio_r_reset", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(BioToolsKind.name, "bio_evidence"),
			description: "Query live biomedical evidence APIs directly in TypeScript: 'genebe' (ACMG), 'opentargets', 'gwas', 'europepmc', or 'mygene'.",
			parameters: obj({
				source: oneOf("genebe", "opentargets", "gwas", "europepmc", "mygene"),
				query: str(),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callBio("bio_evidence", args, context, true);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(BioToolsKind.name, "bio_receipts"),
			description: "List immutable CAS provenance receipts (codeDigest, envDigest, inputDigests, outputDigest) for recent Bio runs.",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => {
				const res = await callBio("bio_receipts", {}, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(BioToolsKind.name, "bio_verify"),
			description: "Verify byte-level CAS integrity of a run receipt, its output blob, and all snapshotted input files.",
			parameters: obj({ runId: str() }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callBio("bio_verify", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
	];
}

export default defineFacet((host, self) => {
	switchesTools(self, BioToolsKind, {
		description:
			"Bioinformatics substrate for Pi Roam: crash-isolated DuckDB + DuckHTS scientific tables, session-isolated persistent R with inline ragg plots, VCF Locus Visualizer, and live GeneBe/Open Targets/GWAS/Europe PMC/MyGene APIs.",
		instructions:
			"Use `bio_sql` (with DuckHTS `read_bcf()`) for genomic tables/VCFs, `bio_r_eval` for R analysis & plots, and `bio_evidence` for GeneBe ACMG, Open Targets, GWAS Catalog, Europe PMC, and MyGene lookups.",
		names: BIO_SWITCHES,
		seed: "Bio",
	});
	contribute(host, bioPlugin.id("agent"), (part) => {
		switchedTools(part, BioToolsKind, bioTools());
	});
});
