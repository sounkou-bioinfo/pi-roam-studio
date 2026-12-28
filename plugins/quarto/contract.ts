import { bool, method, obj, opt, Server, str } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import type { ReactNode } from "react";
import { workbenchPlugin } from "./plugin.ts";

export const WorkbenchApp = workbenchPlugin.app("app");

// ---------------------------------------------------------------------------
// Public Extension API for third-party Pi Roam plugins
// ---------------------------------------------------------------------------
export interface QuartoEngineExecutionRequest {
	notebook: string;
	cellId: string;
	kind: string;
	source: string;
}

export interface QuartoEngineExecutionResult {
	output: string;
	error?: string;
	media?: Array<{ mimeType: string; data: string }>;
}

export interface QuartoEngineContribution {
	id: string;
	label: string;
	kinds: readonly string[];
	execute(req: QuartoEngineExecutionRequest): Promise<QuartoEngineExecutionResult>;
}

export interface QuartoMediaRendererContribution {
	mimeType: string;
	render(item: { mimeType: string; data: string; cellId: string; index: number }): ReactNode;
}

export interface QuartoCellActionContribution {
	id: string;
	label: string;
	title?: string;
	onClick(cell: { id: string; notebook: string; kind: string; backend: string; source: string }): void;
}

/** Server-side registry for pluggable execution engines (e.g. WebR, Julia, piknit/ducknng, Slurm). */
export const QuartoEngines = workbenchPlugin.registry<
	QuartoEngineContribution,
	ReadonlyMap<string, QuartoEngineContribution>
>("engines", { version: 1 });

/** Web-side registry for custom MIME output renderers (e.g. Vega-Lite, Plotly, GenUI, IGV). */
export const QuartoMediaRenderers = workbenchPlugin.registry<
	QuartoMediaRendererContribution,
	ReadonlyMap<string, QuartoMediaRendererContribution>
>("media-renderers", { version: 1 });

/** Web-side registry for custom cell-gutter actions (e.g. Promote to _targets.R, Send to Kanban). */
export const QuartoCellActions = workbenchPlugin.registry<
	QuartoCellActionContribution,
	readonly QuartoCellActionContribution[]
>("cell-actions", { version: 1 });

export const WORKBENCH_SWITCHES = [
	"cells",
	"view_cell",
	"add_cell",
	"edit_cell",
	"run_cell",
	"delete_cell",
	"env",
	"open_qmd",
	"save_qmd",
	"render_qmd",
	"reset_r",
	"colab_usage",
	"colab_sessions",
	"colab_new",
	"colab_stop",
] as const;

export const WorkbenchToolsKind = workbenchPlugin.thing(
	"tools",
	toolSwitches(WORKBENCH_SWITCHES, "Workbench"),
);

export const Workbench = workbenchPlugin.remote("workbench", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { rev: str() },
	methods: {
		// Notebook CRUD & execution (Chord durable store)
		listNotebooks: method(obj({}), obj({ reply: str() })),
		listEngines: method(obj({}), obj({ reply: str() })),
		listCells: method(obj({ notebook: str(), since: opt(str()) }), obj({ reply: str() })),
		addCell: method(
			obj({
				notebook: str(),
				kind: str(), // "r" | "python" | "markdown"
				backend: opt(str()), // "local-r" | "colab:<session>"
				source: str(),
				afterId: opt(str()),
				run: opt(bool()),
			}),
			obj({ reply: str() }),
		),
		editCell: method(
			obj({
				id: str(),
				source: opt(str()),
				kind: opt(str()),
				backend: opt(str()),
				comment: opt(str()),
				aiMode: opt(str()), // "visible" | "pinned" | "hidden"
				run: opt(bool()),
			}),
			obj({ reply: str() }),
		),
		runCell: method(obj({ id: str() }), obj({ reply: str() })),
		moveCell: method(obj({ id: str(), direction: str() }), obj({ reply: str() })),
		deleteCell: method(obj({ id: str() }), obj({ ok: bool() })),
		runAllCells: method(obj({ notebook: str() }), obj({ reply: str() })),
		// Local R environment & kernel
		rEnv: method(obj({ notebook: str() }), obj({ reply: str() })),
		resetR: method(obj({ notebook: str() }), obj({ reply: str() })),
		// Quarto .qmd import / export / render
		openQmd: method(obj({ path: str(), notebook: opt(str()) }), obj({ reply: str() })),
		saveQmd: method(obj({ notebook: str(), path: str() }), obj({ reply: str() })),
		renderQmd: method(obj({ notebook: str(), path: str(), format: opt(str()) }), obj({ reply: str() })),
		// Colab runtime & OAuth management
		colabOverview: method(obj({}), obj({ reply: str() })),
		colabStartLogin: method(obj({}), obj({ authUrl: str(), stateId: str() })),
		colabFinishLogin: method(obj({ stateId: str(), code: str() }), obj({ email: str() })),
		colabLogout: method(obj({}), obj({ ok: bool() })),
		colabCreateSession: method(
			obj({ name: str(), accelerator: str(), highMem: opt(bool()) }),
			obj({ reply: str() }),
		),
		colabStopSession: method(obj({ name: opt(str()), all: opt(bool()) }), obj({ reply: str() })),
		colabSessionUrl: method(obj({ name: str() }), obj({ url: str() })),
		// Agent tool bridge
		toolCall: method(obj({ action: str(), args: str() }), obj({ reply: str() })),
	},
});
