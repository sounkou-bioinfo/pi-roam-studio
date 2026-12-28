import { plugin } from "@earendil-works/pi-roam/v1";
import type { ReactNode } from "react";

// Lightweight Chord registry references for optional peer plugins.
// Zero hard package coupling: when pi-roam-quarto or pi-roam-tastefull is
// installed alongside pi-roam-bio, Chord wires these contributions live.

const quartoPluginRef = plugin("sounkou-bioinfo.workbench");
const tastefullPluginRef = plugin("sounkou-bioinfo.tastefull");

export interface QuartoEngineContribution {
	id: string;
	label: string;
	kinds: readonly string[];
	execute(req: { notebook: string; cellId: string; kind: string; source: string }): Promise<{
		output: string;
		error?: string;
		media?: Array<{ mimeType: string; data: string }>;
	}>;
}

export interface QuartoMediaRendererContribution {
	mimeType: string;
	render(item: { mimeType: string; data: string; cellId: string; index: number }): ReactNode;
}

export interface TastefullCardRendererContribution {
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

export const QuartoEnginesRef = quartoPluginRef.registry<
	QuartoEngineContribution,
	ReadonlyMap<string, QuartoEngineContribution>
>("engines", { version: 1 });

export const QuartoMediaRenderersRef = quartoPluginRef.registry<
	QuartoMediaRendererContribution,
	ReadonlyMap<string, QuartoMediaRendererContribution>
>("media-renderers", { version: 1 });

export const TastefullCardRenderersRef = tastefullPluginRef.registry<
	TastefullCardRendererContribution,
	ReadonlyMap<string, TastefullCardRendererContribution>
>("card-renderers", { version: 1 });
