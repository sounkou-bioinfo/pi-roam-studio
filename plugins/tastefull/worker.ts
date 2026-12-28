import {
	agentTool,
	arr,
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
	Shows,
	switchedTools,
	switchesTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { TASTEFULL_SWITCHES, Tastefull, TastefullToolsKind } from "./contract.ts";
import { tastefullPlugin } from "./plugin.ts";

function callTastefull(
	action: (typeof TASTEFULL_SWITCHES)[number],
	args: Record<string, unknown>,
	context: any,
	openPane = false,
) {
	return chord(async (ctx) => {
		const remote = await ctx.get(Tastefull, {});
		const reply = await remote.toolCall({ action, args: JSON.stringify(args) }, ctx);
		if (openPane) {
			try {
				const parsed = JSON.parse(reply.reply) as { batchId?: string };
				await (await ctx.get(Shows, {})).showPart(
					{ part: tastefullPlugin.id("pane"), value: parsed.batchId || undefined },
					ctx,
				);
			} catch {
				// ignore if no side-pane host
			}
		}
		return reply;
	}, context);
}

function tastefullTools(): CodeModeTool[] {
	return [
		defineTool({
			name: agentTool(TastefullToolsKind.name, "present_batch"),
			description:
				"Present UI design sketches, live localhost apps (Shiny, Vite, Quarto preview with WebSocket/autoreload), inline-editable copy options, or quick taste questions side-by-side in the Tastefull pane beside Chat before building code. Each item in `items` has { id, kind: 'sketch'|'copy'|'question', title, description?, options: [...] }. For 'sketch': options have { id, label, html } OR { id, label, port, path? } to proxy a live localhost port (1024-65535). For 'copy': options have { id, label, text }. For 'question': options have { id, label } or scale { min, max, lowLabel, highLabel }.",
			parameters: obj({
				title: str(),
				prompt: opt(str()),
				items: arr(unknown()),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callTastefull("present_batch", args, context, true);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(TastefullToolsKind.name, "get_feedback"),
			description:
				"Read the user's picks, inline copy edits, visual pin comments (with x%, y% coordinates), question answers, and build decision for a Tastefull batch (latest if batchId omitted).",
			parameters: obj({ batchId: opt(str()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callTastefull("get_feedback", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(TastefullToolsKind.name, "list_batches"),
			description: "List all Tastefull UI review batches and their current decisions.",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => {
				const res = await callTastefull("list_batches", {}, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
	];
}

export default defineFacet((host, self) => {
	switchesTools(self, TastefullToolsKind, {
		description:
			"Native Pi Roam UI-taste & live-app review studio: present side-by-side HTML sketches, live localhost apps (R Shiny, Vite, Quarto with WebSocket/autoreload), inline-editable copy, and taste questions beside Chat.",
		instructions:
			"Call `present_batch` to show sketches or live localhost ports (`{ id, label, port }`) in the Tastefull side pane, and `get_feedback` to read the user's picks, visual pins, and Build decision.",
		names: TASTEFULL_SWITCHES,
		seed: "Tastefull",
	});
	contribute(host, tastefullPlugin.id("agent"), (part) => {
		switchedTools(part, TastefullToolsKind, tastefullTools());
	});
});
