import {
	agentTool,
	bool,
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
import { WORKBENCH_SWITCHES, Workbench, WorkbenchToolsKind } from "./contract.ts";
import { workbenchPlugin } from "./plugin.ts";

function callRemote(
	action: (typeof WORKBENCH_SWITCHES)[number],
	args: Record<string, unknown>,
	context: any,
	showPaneNotebook?: string,
) {
	return chord(async (ctx) => {
		const remote = await ctx.get(Workbench, {});
		const reply = await remote.toolCall({ action, args: JSON.stringify(args) }, ctx);
		if (showPaneNotebook !== undefined) {
			try {
				await (await ctx.get(Shows, {})).showPart(
					{ part: workbenchPlugin.id("pane"), value: showPaneNotebook || "main" },
					ctx,
				);
			} catch {
				// ignore if chat has no side-pane host
			}
		}
		return reply;
	}, context);
}

const VISION_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function withMedia(parsed: any) {
	const media = Array.isArray(parsed?.media) ? parsed.media : [];
	const visionImages = media.filter((m: { mimeType?: string; data?: string }) =>
		Boolean(m?.data) && VISION_IMAGE_MIMES.has(String(m?.mimeType || "image/png").toLowerCase()),
	);
	const mediaSummary = media.map((m: { mimeType?: string; data?: string }) => ({
		mimeType: m?.mimeType || "image/png",
		bytes: m?.data ? Math.round((m.data.length * 3) / 4) : 0,
		attachedToVision: VISION_IMAGE_MIMES.has(String(m?.mimeType || "image/png").toLowerCase()),
	}));
	const summary = { ...parsed, media: mediaSummary };
	if (!visionImages.length) return answered(summary as JsonValue);
	return {
		output: [
			{ type: "text" as const, text: JSON.stringify(summary, null, 2) },
			...visionImages.map((img: { mimeType: string; data: string }) => ({
				type: "image" as const,
				mimeType: img.mimeType || "image/png",
				data: img.data,
			})),
		],
		structuredOutput: summary as JsonValue,
	};
}

function workbenchTools(): CodeModeTool[] {
	return [
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "cells"),
			description: "Read all cells (R, Python, SQL, ggsql, Markdown), backends, outputs, errors, and media metadata in a Workbench notebook. Call view_cell(id) to visually inspect a cell's rendered plots/media without re-running it.",
			parameters: obj({ notebook: opt(str()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("cells", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "view_cell"),
			description: "Inspect a specific Workbench cell by id, returning its source, output, and rendered plots/media (multimodal images attached directly to vision without re-running the cell).",
			parameters: obj({ id: str() }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("view_cell", args, context);
				return withMedia(JSON.parse(res.reply));
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "add_cell"),
			description:
				"Add an R, Python, SQL (DuckDB), ggsql (DuckDB + Grammar of Graphics), or Markdown cell to the shared Workbench notebook. Backend defaults to 'local-r' for R, 'local-py' for Python, 'local-duckdb' for SQL, 'local-ggsql' for ggsql, or 'colab:<session>' for Colab GPU/TPU. Set run=true to execute immediately and return output + inline plots.",
			parameters: obj({
				notebook: opt(str()),
				kind: opt(oneOf("r", "python", "sql", "ggsql", "markdown")),
				backend: opt(str()),
				source: str(),
				afterId: opt(str()),
				run: opt(bool()),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("add_cell", args, context, args.notebook || "main");
				return withMedia(JSON.parse(res.reply));
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "edit_cell"),
			description:
				"Edit a Workbench cell by id (source, optional kind, per-cell execution backend 'local-r' | 'local-py' | 'local-duckdb' | 'local-ggsql' | 'colab:<session>', or clear/update inline comment). Set run=true to re-execute immediately.",
			parameters: obj({
				id: str(),
				source: opt(str()),
				kind: opt(oneOf("r", "python", "sql", "ggsql", "markdown")),
				backend: opt(str()),
				comment: opt(str()),
				run: opt(bool()),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("edit_cell", args, context, "main");
				return withMedia(JSON.parse(res.reply));
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "run_cell"),
			description: "Execute a Workbench cell by id on its configured backend (Local R 4.6.2 or Colab GPU/TPU) and return output + inline PNG plots.",
			parameters: obj({ id: str() }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("run_cell", args, context, "main");
				return withMedia(JSON.parse(res.reply));
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "delete_cell"),
			description: "Delete a cell by id from the Workbench notebook.",
			parameters: obj({ id: str() }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("delete_cell", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "env"),
			description: "Inspect all live objects in the persistent Local R 4.6.2 environment (name, class, shape, size, preview).",
			parameters: obj({ notebook: opt(str()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("env", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "reset_r"),
			description: "Clear all objects in the persistent Local R environment for a notebook.",
			parameters: obj({ notebook: opt(str()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("reset_r", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "open_qmd"),
			description: "Load a Quarto (.qmd) file from disk into a live Workbench notebook.",
			parameters: obj({ path: str(), notebook: opt(str()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("open_qmd", args, context, args.notebook || "main");
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "save_qmd"),
			description: "Export a live Workbench notebook to a clean Quarto (.qmd) file on disk (plus a .dialog.md sidecar when cells carry comments or diffs).",
			parameters: obj({ notebook: opt(str()), path: str() }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("save_qmd", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "render_qmd"),
			description: "Save a live Workbench notebook to .qmd and render it via Quarto (`quarto render`) to html, gfm, pdf, or typst.",
			parameters: obj({ notebook: opt(str()), path: str(), format: opt(str()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("render_qmd", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "colab_usage"),
			description: "Show Google Colab Compute Unit (CCU) balance, burn rate, and active assignments.",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => {
				const res = await callRemote("colab_usage", {}, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "colab_sessions"),
			description: "List active Google Colab GPU/TPU sessions.",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => {
				const res = await callRemote("colab_sessions", {}, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "colab_new"),
			description: "Provision a Google Colab CPU/GPU/TPU runtime session (remember to stop when done).",
			parameters: obj({
				session: opt(str()),
				gpu: opt(oneOf("T4", "L4", "G4", "A100", "H100")),
				tpu: opt(oneOf("V5E1", "V6E1")),
				highMem: opt(bool()),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("colab_new", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
		defineTool({
			name: agentTool(WorkbenchToolsKind.name, "colab_stop"),
			description: "Stop one Google Colab session by name or all sessions (all=true).",
			parameters: obj({ session: opt(str()), all: opt(bool()) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => {
				const res = await callRemote("colab_stop", args, context);
				return answered(JSON.parse(res.reply) as JsonValue);
			},
		}),
	];
}

export default defineFacet((host, self) => {
	switchesTools(self, WorkbenchToolsKind, {
		description:
			"Polyglot Quarto (.qmd) Workbench: persistent Local R 4.6.2 (with ragg inline plots & live Variables inspector) + Google Colab GPU/TPU runtimes in one SolveIt-style shared notebook.",
		instructions:
			"Use `cells`, `add_cell`, `edit_cell`, `run_cell`, and `env` to co-edit and run R or Colab Python cells with the user live in Pi Roam's Workbench app. Use `open_qmd` and `save_qmd` to sync with Quarto files on disk.",
		names: WORKBENCH_SWITCHES,
		seed: "Workbench",
	});
	contribute(host, workbenchPlugin.id("agent"), (part) => {
		switchedTools(part, WorkbenchToolsKind, workbenchTools());
	});
});
