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
import { IGV_SWITCHES, IgvService, IgvToolsKind } from "./contract.ts";
import { igvPlugin } from "./plugin.ts";

function callIgv(action: string, args: Record<string, unknown>, context: any, showPane = false) {
	return chord(async (ctx) => {
		const remote = await ctx.get(IgvService, {});
		const reply = await remote.dispatch({ action, args: JSON.stringify(args) }, ctx);
		if (showPane) {
			try {
				await (await ctx.get(Shows, {})).showPart(
					{ part: igvPlugin.id("pane"), value: "igv" },
					ctx,
				);
			} catch {
				// ignore if chat has no side-pane host
			}
		}
		return reply;
	}, context);
}

function igvTools(): CodeModeTool[] {
	return [
		defineTool({
			name: agentTool(IgvToolsKind.name, "igv_open"),
			description:
				"Open or reset the IGV.js genome browser side pane beside Chat. Pass genome ('hg19', 'hg38', etc.), locus, or preset='1000g-tp53' / '1000g-brca1' for live 1000 Genomes HG00096 Exome BAM pileups.",
			parameters: obj({
				genome: opt(str()),
				locus: opt(str()),
				preset: opt(oneOf("1000g-tp53", "1000g-brca1")),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callIgv("igv_open", args, context, true);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(IgvToolsKind.name, "igv_goto"),
			description: "Navigate or zoom the live IGV.js browser to a gene symbol or genomic coordinate locus (e.g. 'chr17:7,578,100-7,578,600').",
			parameters: obj({ locus: str() }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callIgv("igv_goto", args, context, true);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(IgvToolsKind.name, "igv_load_track"),
			description:
				"Load a genomic track (BAM, CRAM, VCF, BED, BigWig, GFF) into the live IGV.js browser from any public HTTPS URL or local CAS URL (/x/sounkou-bioinfo.cas/blob/...).",
			parameters: obj({
				name: str(),
				url: str(),
				indexURL: opt(str()),
				format: opt(str()),
				type: opt(str()),
				color: opt(str()),
				displayMode: opt(oneOf("COLLAPSED", "EXPANDED", "SQUISHED")),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callIgv("igv_load_track", args, context, true);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(IgvToolsKind.name, "igv_remove_track"),
			description: "Remove a loaded track by its display name.",
			parameters: obj({ name: str() }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callIgv("igv_remove_track", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(IgvToolsKind.name, "igv_clear_tracks"),
			description: "Remove all custom tracks from the IGV.js browser.",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => {
				const res = await callIgv("igv_clear_tracks", {}, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(IgvToolsKind.name, "igv_state"),
			description: "Read the current IGV.js genome, locus, and loaded tracks.",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => {
				const res = await callIgv("igv_state", {}, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(IgvToolsKind.name, "igv_snapshot"),
			description:
				"Capture a crisp PNG screenshot of the live IGV.js pileup (coverage, reads, mismatch base colors, variants, exons) so you can visually inspect it and answer visual-only questions (zygosity, strand bias, soft-clipping, pair orientation). Also renders inline in Chat.",
			parameters: obj({}),
			structuredOutputSchema: obj({
				path: str(),
				genome: str(),
				locus: str(),
			}),
			execute: async (_args, _api, context) => {
				const res = await chord(async (ctx) => {
					try {
						await (await ctx.get(Shows, {})).showPart(
							{ part: igvPlugin.id("pane"), value: "igv" },
							ctx,
						);
					} catch {
						// ignore
					}
					const remote = await ctx.get(IgvService, {});
					return remote.captureSnapshot({}, ctx);
				}, context);
				return {
					output: [
						{
							type: "text",
							text: `Captured IGV.js pileup snapshot at ${res.genome} ${res.locus} (${res.path}). Visually inspect the attached PNG image to answer the user's question.`,
						},
						{
							type: "image",
							mimeType: "image/png",
							data: res.dataBase64,
						},
					],
					structuredOutput: {
						path: res.path,
						genome: res.genome,
						locus: res.locus,
					},
				};
			},
		}),
	];
}

export default defineFacet((host, self) => {
	switchesTools(self, IgvToolsKind, {
		description: "Agent-controllable IGV.js genome browser side pane with multimodal visual pileup snapshots.",
		instructions:
			"Use `igv_open` (preset='1000g-tp53' or '1000g-brca1') and `igv_goto` to navigate IGV.js beside Chat. Whenever the user asks you to visually inspect reads, coverage, mismatch colors, zygosity, strand bias, or soft-clipping, call `igv_snapshot` to capture and SEE the actual rendered pileup PNG.",
		names: IGV_SWITCHES,
		seed: "IGV Genome Browser",
	});
	contribute(host, igvPlugin.id("agent"), (part) => {
		switchedTools(part, IgvToolsKind, igvTools());
	});
});
