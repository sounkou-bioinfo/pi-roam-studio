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
				"Initialize or reset the IGV.js genome browser side pane. Pass genome (e.g. 'hg19', 'hg38', 'mm39'), locus (e.g. 'chr17:7,577,000-7,579,500' or 'TP53'), or preset='1000g-tp53' to load real public 1000 Genomes HG00096 exome BAM + chr17 VCF tracks at TP53.",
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
			description: "Navigate or zoom the live IGV.js browser to a gene symbol or genomic coordinate locus (e.g. 'TP53', 'chr17:7,577,019-7,577,155').",
			parameters: obj({
				locus: str(),
			}),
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
			description: "Remove all custom tracks from the IGV.js browser (keeps reference sequence & gene track).",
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
	];
}

export default defineFacet((host, self) => {
	switchesTools(self, IgvToolsKind, {
		description: "Agent-controllable IGV.js genome browser side pane for public or CAS-backed BAM/VCF/BED/BigWig tracks.",
		instructions:
			"Use `igv_open` (try preset='1000g-tp53' or preset='1000g-brca1' for instant public 1000 Genomes BAM + VCF demos), `igv_load_track` to add BAM/VCF/BigWig URLs, `igv_goto` to jump/zoom to a gene or coordinate locus, and `igv_state` to inspect what the user is viewing.",
		names: IGV_SWITCHES,
		seed: "IGV Genome Browser",
	});
	contribute(host, igvPlugin.id("agent"), (part) => {
		switchedTools(part, IgvToolsKind, igvTools());
	});
});
