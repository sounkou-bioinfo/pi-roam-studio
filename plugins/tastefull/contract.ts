import { bool, method, obj, opt, Server, str } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import type { ReactNode } from "react";
import { tastefullPlugin } from "./plugin.ts";

export const TastefullApp = tastefullPlugin.app("app");

// ---------------------------------------------------------------------------
// Public Extension API for third-party Pi Roam plugins
// ---------------------------------------------------------------------------
export interface TastefullCardRendererContribution {
	/** Custom item.kind handled by this renderer (e.g. "plot", "vcf-locus", "approval"). */
	kind: string;
	render(ctx: {
		batchId: string;
		item: Record<string, unknown>;
		response: {
			picks: Record<string, string>;
			editedCopy: Record<string, string>;
			pins: Record<string, Array<{ x: number; y: number; text: string }>>;
			answers: Record<string, string | number>;
			note: string;
		};
		setPick: (itemId: string, optionId: string) => void;
		setAnswer: (itemId: string, value: string | number) => void;
	}): ReactNode;
}

export interface TastefullFeedbackHookContribution {
	id: string;
	onDecision(event: {
		batchId: string;
		title: string;
		decision: string;
		response: Record<string, unknown>;
	}): Promise<void> | void;
}

/** Web-side registry for custom review card kinds (e.g. R/ggsql plots, VCF loci, ERP approvals). */
export const TastefullCardRenderers = tastefullPlugin.registry<
	TastefullCardRendererContribution,
	ReadonlyMap<string, TastefullCardRendererContribution>
>("card-renderers", { version: 1 });

/** Server-side registry for hooks invoked whenever a user submits feedback or clicks Build this. */
export const TastefullFeedbackHooks = tastefullPlugin.registry<
	TastefullFeedbackHookContribution,
	readonly TastefullFeedbackHookContribution[]
>("feedback-hooks", { version: 1 });

export const TASTEFULL_SWITCHES = [
	"present_batch",
	"get_feedback",
	"list_batches",
] as const;

export const TastefullToolsKind = tastefullPlugin.thing(
	"tools",
	toolSwitches(TASTEFULL_SWITCHES, "Tastefull"),
);

export const Tastefull = tastefullPlugin.remote("tastefull", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { rev: str() },
	methods: {
		listBatches: method(obj({}), obj({ reply: str() })),
		getBatch: method(obj({ id: opt(str()) }), obj({ reply: str() })),
		createBatch: method(obj({ payload: str() }), obj({ reply: str() })),
		saveResponse: method(
			obj({
				id: str(),
				response: str(), // JSON of picks, editedCopy, pins, answers, note
				decision: opt(str()), // "reviewing" | "iterate" | "build"
			}),
			obj({ reply: str() }),
		),
		deleteBatch: method(obj({ id: str() }), obj({ ok: bool() })),
		toolCall: method(obj({ action: str(), args: str() }), obj({ reply: str() })),
	},
});
