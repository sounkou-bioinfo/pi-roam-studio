import { Markdown } from "@earendil-works/elanor-markdown/react";
import { defineFacet, PI_WORKSPACE, type SessionId, type TableItem, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	Apps,
	AppsIcon,
	appView,
	ErrorLine,
	homePath,
	plugin,
	useAction,
	useHeld,
	useLinkHref,
	useRegistry,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { type HomeTileProps, homePart, type PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { SessionParts, type SidePartProps, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
	type QuartoCellActionContribution,
	QuartoCellActions,
	type QuartoMediaRendererContribution,
	QuartoMediaRenderers,
	Workbench,
	WorkbenchApp,
} from "./contract.ts";
import { HighlightedEditor } from "./highlight.tsx";
import { workbenchPlugin } from "./plugin.ts";
import styles from "./workbench.module.css";

const messages = workbenchPlugin.messages({
	en: {
		title: "Workbench",
	},
});

interface CellMedia {
	mimeType: string;
	data: string;
}

interface EnvVar {
	name: string;
	class: string;
	shape: string;
	size: string;
	preview: string;
}

interface NotebookCell {
	id: string;
	notebook: string;
	seq: number;
	kind: "r" | "python" | "sql" | "ggsql" | "markdown";
	backend: string;
	source: string;
	output: string;
	error: string;
	media: CellMedia[];
	status: string;
	runCount: number;
	updatedAt: number;
	comment: string;
	prevSource: string;
	lastRunSource: string;
	aiMode: "visible" | "pinned" | "hidden";
}

function lineDiff(before: string, after: string): Array<{ kind: "ctx" | "add" | "del"; text: string }> {
	const a = before.split("\n");
	const b = after.split("\n");
	const out: Array<{ kind: "ctx" | "add" | "del"; text: string }> = [];
	const max = Math.max(a.length, b.length);
	for (let i = 0; i < max; i++) {
		const la = a[i];
		const lb = b[i];
		if (la === lb && la !== undefined) {
			out.push({ kind: "ctx", text: la });
		} else {
			if (la !== undefined) out.push({ kind: "del", text: la });
			if (lb !== undefined) out.push({ kind: "add", text: lb });
		}
	}
	return out;
}

interface ColabOverview {
	authenticated: boolean;
	email: string | null;
	usage: { balance: string | null; rate: string | null; assignments: string | null; raw: string } | null;
	sessions: Array<{ name: string; detail: string }>;
	error: string | null;
}

const ACCELERATORS = [
	{ value: "CPU", label: "CPU" },
	{ value: "T4", label: "T4 GPU" },
	{ value: "L4", label: "L4 GPU" },
	{ value: "G4", label: "G4 GPU" },
	{ value: "A100", label: "A100 GPU" },
	{ value: "H100", label: "H100 GPU" },
	{ value: "V5E1", label: "TPU v5e-1" },
	{ value: "V6E1", label: "TPU v6e-1" },
];

const paneToken = plugin(workbenchPlugin.name).sidePart<string | undefined>("pane");

export default defineFacet((host, self) => {
	host.serve(QuartoMediaRenderers, {
		compose: (table: readonly TableItem<QuartoMediaRendererContribution>[]) => {
			const map = new Map<string, QuartoMediaRendererContribution>();
			for (const { value } of table) {
				if (!map.has(value.mimeType)) map.set(value.mimeType, value);
			}
			return map;
		},
	});
	host.serve(QuartoCellActions, {
		compose: (table: readonly TableItem<QuartoCellActionContribution>[]) =>
			table.map(({ value }) => value),
	});
	appView(self, {
		id: WorkbenchApp,
		title: messages.message("title"),
		icon: AppsIcon,
		component: () => <WorkbenchView />,
	});
	self.contribute(SessionParts, [
		sidePart({
			token: paneToken,
			title: messages.message("title"),
			icon: AppsIcon,
			component: WorkbenchSidePane,
			keepMounted: true,
			route: {
				parse: (segments) => segments[0] || undefined,
				format: (value) => (value ? [value] : []),
			},
		}),
	]);
	homePart(self, { slot: "tile", part: workbenchPlugin.id("app"), component: WorkbenchTile });
	self.contribute(Translations, messages.translations);
});

function WorkbenchSidePane({ value, session, conversation }: SidePartProps<string | undefined>) {
	return <WorkbenchView initialNotebook={value || "main"} compact session={session} conversation={conversation} />;
}

const WORKBENCH_GLYPH: PixelGlyph = {
	columns: 5,
	cells: [
		[0, 0, "blue"],
		[1, 0, "blue"],
		[2, 0, "cyan"],
		[0, 1, "blue"],
		[2, 1, "cyan"],
		[0, 2, "blue"],
		[1, 2, "cyan"],
		[0, 3, "blue"],
		[2, 3, "yellow"],
		[3, 3, "coral"],
		[4, 3, "coral"],
		[3, 4, "yellow"],
	],
};

function WorkbenchTile({ onTile }: HomeTileProps) {
	const here = useWorkspace(PI_WORKSPACE, ["info"]).kind === "ready";
	useLayoutEffect(() => {
		onTile(here ? { title: "Workbench", glyph: WORKBENCH_GLYPH, path: homePath([], WorkbenchApp) } : null);
	}, [onTile, here]);
	return null;
}

const NO_PARAMS = {};
const NO_READ = [] as const;
const REV_READ = ["rev"] as const;

function WorkbenchView({
	initialNotebook,
	compact,
	session,
	conversation,
}: {
	initialNotebook?: string;
	compact?: boolean;
	session?: SessionId;
	conversation?: ConversationKey;
} = {}) {
	const hold = useHeld(Workbench, NO_PARAMS, REV_READ);
	const service = hold.kind === "ready" ? hold.held : undefined;
	const rev = hold.kind === "ready" ? hold.held.data.rev : "";
	const convParams = useMemo(
		() => (session && conversation ? { session, conversation } : undefined),
		[session, conversation],
	);
	const feed = useHeld(AgentConversation, convParams, NO_READ);
	const chatSender = feed.kind === "ready" ? feed.held : undefined;
	const chatSubmit = useAction(chatSender);
	const apps = useRegistry(Apps);
	const customRenderers = useRegistry(QuartoMediaRenderers);
	const customActions = useRegistry(QuartoCellActions) ?? [];
	const href = useLinkHref();
	const codingApp = Array.from(apps?.byId.values() ?? [], ({ value }) => value).find((a) => a.id === "pi.coding.app");

	const [drawer, setDrawer] = useState<"none" | "env" | "colab" | "qmd">("none");
	const [notebooks, setNotebooks] = useState<string[]>(["main"]);
	const [extraEngines, setExtraEngines] = useState<Array<{ id: string; label: string; kinds: string[] }>>([]);
	const [collapsedOutputs, setCollapsedOutputs] = useState<Record<string, boolean>>({});
	const [notebook, setNotebook] = useState(initialNotebook || "main");
	const [commentingId, setCommentingId] = useState<string | null>(null);
	const [commentDraft, setCommentDraft] = useState("");
	const [sendingComment, setSendingComment] = useState(false);
	const [diffOpen, setDiffOpen] = useState<Record<string, boolean>>({});
	const [diffCommentTarget, setDiffCommentTarget] = useState<{
		cellId: string;
		lineIdx: number;
		prefix: string;
		lineText: string;
	} | null>(null);
	const [diffCommentDraft, setDiffCommentDraft] = useState("");
	const [plotPins, setPlotPins] = useState<
		Record<string, Array<{ x: number; y: number; text: string }>>
	>({});
	const [activePin, setActivePin] = useState<{
		cellId: string;
		mediaIdx: number;
		x: number;
		y: number;
	} | null>(null);
	const [pinDraft, setPinDraft] = useState("");

	useEffect(() => {
		if (initialNotebook && initialNotebook !== notebook) {
			setNotebook(initialNotebook);
			setDrafts({});
		}
	}, [initialNotebook]);
	const [cells, setCells] = useState<NotebookCell[]>([]);
	const [drafts, setDrafts] = useState<Record<string, string>>({});
	const [editingMd, setEditingMd] = useState<Record<string, boolean>>({});
	const [env, setEnv] = useState<EnvVar[]>([]);
	const [runningCellId, setRunningCellId] = useState<string | null>(null);
	const [qmdPath, setQmdPath] = useState("./analysis.qmd");

	const [colab, setColab] = useState<ColabOverview | null>(null);
	const [authUrl, setAuthUrl] = useState<string | null>(null);
	const [stateId, setStateId] = useState<string | null>(null);
	const [authCode, setAuthCode] = useState("");
	const [sessionName, setSessionName] = useState("gpu-1");
	const [accelerator, setAccelerator] = useState("T4");
	const [highMem, setHighMem] = useState(false);

	const [toast, setToast] = useState<{ kind: "info" | "error"; text: string } | null>(null);

	const cellAction = useAction(service);
	const colabAction = useAction(service);

	const lastSigRef = useRef<string>("");

	const loadNotebook = useCallback(
		(nb: string, force = false) => {
			if (!service) return;
			void cellAction.overlap(async (ctx) => {
				try {
					const since = force ? undefined : lastSigRef.current || undefined;
					const listRes = await service.plain.listCells({ notebook: nb, since }, ctx);
					const parsed = JSON.parse(listRes.reply) as {
						unchanged?: boolean;
						sig?: string;
						cells?: NotebookCell[];
						env?: EnvVar[];
					};
					if (parsed.unchanged) return;
					if (parsed.sig) lastSigRef.current = parsed.sig;

					const nbRes = await service.plain.listNotebooks({}, ctx);
					const nbParsed = JSON.parse(nbRes.reply) as { notebooks: string[] };
					const nextCells = parsed.cells ?? [];
					setNotebooks(nbParsed.notebooks);
					setEnv(parsed.env ?? []);
					setCells((prevCells) => {
						const prevById = new Map(prevCells.map((p) => [p.id, p]));
						setDrafts((prevDrafts) => {
							const next = { ...prevDrafts };
							for (const c of nextCells) {
								const prevCell = prevById.get(c.id);
								// Sync from server whenever cell is new OR user hasn't locally diverged from previous server source
								if (!(c.id in next) || (prevCell && next[c.id] === prevCell.source)) {
									next[c.id] = c.source;
								}
							}
							return next;
						});
						return nextCells;
					});
				} catch (err) {
					setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
				}
			});
		},
		[service],
	);

	const loadColab = useCallback(() => {
		if (!service) return;
		void colabAction.overlap(async (ctx) => {
			try {
				const res = await service.plain.colabOverview({}, ctx);
				setColab(JSON.parse(res.reply) as ColabOverview);
			} catch {
				// non-fatal
			}
		});
	}, [service]);

	useEffect(() => {
		if (service) {
			lastSigRef.current = "";
			loadNotebook(notebook, true);
		}
	}, [service, notebook]);

	// Event-driven zero-polling sync: Chord pushes `rev` over WebSocket on every mutation
	useEffect(() => {
		if (service && rev) {
			loadNotebook(notebook, false);
		}
	}, [service, notebook, rev, loadNotebook]);

	useEffect(() => {
		if (service) {
			void cellAction.overlap(async (ctx) => {
				try {
					const res = await service.plain.listEngines({}, ctx);
					const parsed = JSON.parse(res.reply) as { engines: Array<{ id: string; label: string; kinds: string[] }> };
					setExtraEngines(parsed.engines ?? []);
				} catch {
					// non-fatal
				}
			});
		}
	}, [service]);

	useEffect(() => {
		if (service && !colab) {
			loadColab();
		}
	}, [service]);

	const defaultColabBackend = colab?.sessions[0]?.name ? `colab:${colab.sessions[0].name}` : "colab:gpu-1";
	const backendOptions = [
		{ value: "local-r", label: "Local R 4.6" },
		{ value: "local-py", label: "Local Py" },
		{ value: "local-duckdb", label: "DuckDB" },
		{ value: "local-ggsql", label: "ggsql" },
		...extraEngines.map((e) => ({ value: e.id, label: e.label })),
		...(colab?.sessions.length
			? colab.sessions.map((s) => ({ value: `colab:${s.name}`, label: `Colab:${s.name}` }))
			: [{ value: "colab:gpu-1", label: "Colab:gpu-1" }]),
	];

	const describeRegion = (x: number, y: number) => {
		const v = y < 33 ? "top" : y > 67 ? "bottom" : "middle";
		const h = x < 33 ? "left" : x > 67 ? "right" : "center";
		return v === "middle" && h === "center" ? "center" : `${v}-${h}`;
	};

	const handleSendPinComment = (
		cell: NotebookCell,
		idx: number,
		mediaIdx: number,
		x: number,
		y: number,
		text: string,
	) => {
		if (!service || sendingComment) return;
		const trimmed = text.trim();
		if (!trimmed) return;
		const region = describeRegion(x, y);
		const pinKey = `${cell.id}:${mediaIdx}`;
		setPlotPins((prev) => ({
			...prev,
			[pinKey]: [...(prev[pinKey] ?? []), { x, y, text: trimmed }],
		}));
		setActivePin(null);
		setPinDraft("");
		setToast(null);
		setSendingComment(true);
		void cellAction.overlap(async (ctx) => {
			try {
				const note = `📍 plot #${mediaIdx + 1} (${region}, x=${x}%, y=${y}%): ${trimmed}`;
				const res = await service.plain.editCell({ id: cell.id, comment: note, run: false }, ctx);
				const parsed = JSON.parse(res.reply) as { cell: NotebookCell };
				setCells((prev) => prev.map((c) => (c.id === parsed.cell.id ? parsed.cell : c)));

				if (chatSender?.can.send) {
					const payload = `📍 ${notebook}.qmd #${idx + 1} plot #${mediaIdx + 1} (${region}, x=${x}%, y=${y}%): ${trimmed}\n↳ cell ${cell.id}`;
					const sent = await chatSubmit.overlap((c) =>
						chatSender.can.send.submit(
							{ parts: [payload], whenBusy: "steer", requestId: uuidv7() },
							c,
						),
					);
					if (sent.kind === "done") {
						setToast({ kind: "info", text: `Sent visual pin comment (${region}) on cell #${idx + 1} to agent.` });
					} else if (sent.kind === "failed") {
						setToast({ kind: "error", text: `Saved pin, but chat send failed: ${sent.error}` });
					}
				} else {
					setToast({ kind: "info", text: `Pinned visual remark (${region}) on cell #${idx + 1}.` });
				}
			} catch (err) {
				setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			} finally {
				setSendingComment(false);
			}
		});
	};

	const handleSendDiffComment = (
		cell: NotebookCell,
		idx: number,
		snippet: string,
		text: string,
	) => {
		if (!service || sendingComment) return;
		const trimmed = text.trim();
		if (!trimmed) return;
		setToast(null);
		setSendingComment(true);
		void cellAction.overlap(async (ctx) => {
			try {
				const note = `[diff: ${snippet}] ${trimmed}`;
				const res = await service.plain.editCell({ id: cell.id, comment: note, run: false }, ctx);
				const parsed = JSON.parse(res.reply) as { cell: NotebookCell };
				setCells((prev) => prev.map((c) => (c.id === parsed.cell.id ? parsed.cell : c)));
				setDiffCommentTarget(null);
				setDiffCommentDraft("");

				if (chatSender?.can.send) {
					const kindLabel =
						cell.kind === "r"
							? "R"
							: cell.kind === "sql"
								? "SQL"
								: cell.kind === "ggsql"
									? "ggsql"
									: cell.kind === "python"
										? "Py"
										: "Note";
					const shortSnippet = snippet.length > 72 ? `${snippet.slice(0, 69)}…` : snippet;
					const payload = `💬 ${notebook}.qmd #${idx + 1} (${kindLabel} · diff \`${shortSnippet}\`): ${trimmed}\n↳ cell ${cell.id}`;
					const sent = await chatSubmit.overlap((c) =>
						chatSender.can.send.submit(
							{ parts: [payload], whenBusy: "steer", requestId: uuidv7() },
							c,
						),
					);
					if (sent.kind === "done") {
						setToast({ kind: "info", text: `Sent diff review comment on cell #${idx + 1} to agent.` });
					} else if (sent.kind === "failed") {
						setToast({ kind: "error", text: `Saved comment, but chat send failed: ${sent.error}` });
					}
				} else {
					setToast({ kind: "info", text: `Saved diff comment on cell #${idx + 1} (open beside Coding chat to send live).` });
				}
			} catch (err) {
				setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			} finally {
				setSendingComment(false);
			}
		});
	};

	const handleSendComment = (cell: NotebookCell, idx: number, text: string) => {
		if (!service || sendingComment) return;
		const trimmed = text.trim();
		setToast(null);
		setSendingComment(true);
		void cellAction.overlap(async (ctx) => {
			try {
				const res = await service.plain.editCell({ id: cell.id, comment: trimmed, run: false }, ctx);
				const parsed = JSON.parse(res.reply) as { cell: NotebookCell };
				setCells((prev) => prev.map((c) => (c.id === parsed.cell.id ? parsed.cell : c)));
				setCommentingId(null);
				setCommentDraft("");

				if (trimmed && chatSender?.can.send) {
					const kindLabel = cell.kind === "r" ? "R" : cell.kind === "sql" ? "SQL" : cell.kind === "ggsql" ? "ggsql" : cell.kind === "python" ? "Py" : "Note";
					const payload = `💬 ${notebook}.qmd #${idx + 1} (${kindLabel} · ${cell.backend}): ${trimmed}\n↳ cell ${cell.id}`;
					const sent = await chatSubmit.overlap((c) =>
						chatSender.can.send.submit(
							{ parts: [payload], whenBusy: "steer", requestId: uuidv7() },
							c,
						),
					);
					if (sent.kind === "done") {
						setToast({ kind: "info", text: `Sent comment on cell #${idx + 1} to agent.` });
					} else if (sent.kind === "failed") {
						setToast({ kind: "error", text: `Saved comment, but chat send failed: ${sent.error}` });
					}
				} else if (trimmed) {
					setToast({ kind: "info", text: `Saved comment on cell #${idx + 1} (open Workbench beside a Coding chat to send live).` });
				}
			} catch (err) {
				setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			} finally {
				setSendingComment(false);
			}
		});
	};

	const handleAddCell = (kind: "r" | "python" | "sql" | "ggsql" | "markdown", afterId?: string) => {
		if (!service) return;
		setToast(null);
		const backend =
			kind === "ggsql"
				? "local-ggsql"
				: kind === "sql"
					? "local-duckdb"
					: kind === "python"
						? "local-py"
						: "local-r";
		void cellAction.overlap(async (ctx) => {
			try {
				const res = await service.plain.addCell(
					{ notebook, kind, backend, source: "", afterId, run: false },
					ctx,
				);
				const parsed = JSON.parse(res.reply) as { cell: NotebookCell };
				setDrafts((prev) => ({ ...prev, [parsed.cell.id]: parsed.cell.source }));
				if (kind === "markdown") setEditingMd((prev) => ({ ...prev, [parsed.cell.id]: true }));
				loadNotebook(notebook);
			} catch (err) {
				setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			}
		});
	};

	const handleSaveAndRun = (cell: NotebookCell, run: boolean, nextBackend?: string) => {
		if (!service) return;
		const src = drafts[cell.id] ?? cell.source;
		setToast(null);
		if (run) setRunningCellId(cell.id);
		void cellAction.overlap(async (ctx) => {
			try {
				const res = await service.plain.editCell(
					{ id: cell.id, source: src, backend: nextBackend ?? cell.backend, run },
					ctx,
				);
				const parsed = JSON.parse(res.reply) as { cell: NotebookCell; env: EnvVar[] };
				setCells((prev) => prev.map((c) => (c.id === parsed.cell.id ? parsed.cell : c)));
				if (parsed.env) setEnv(parsed.env);
				if (cell.kind === "markdown") setEditingMd((prev) => ({ ...prev, [cell.id]: false }));
			} catch (err) {
				setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			} finally {
				if (run) setRunningCellId(null);
			}
		});
	};

	const handleMoveCell = (id: string, direction: "up" | "down") => {
		if (!service) return;
		void cellAction.overlap(async (ctx) => {
			const res = await service.plain.moveCell({ id, direction }, ctx);
			setCells((JSON.parse(res.reply) as { cells: NotebookCell[] }).cells);
		});
	};

	const handleDeleteCell = (id: string) => {
		if (!service) return;
		void cellAction.overlap(async (ctx) => {
			await service.plain.deleteCell({ id }, ctx);
			setCells((prev) => prev.filter((c) => c.id !== id));
		});
	};

	const handleRunAll = () => {
		if (!service) return;
		setToast(null);
		setRunningCellId("__all__");
		void cellAction.overlap(async (ctx) => {
			try {
				for (const c of cells) {
					const d = drafts[c.id];
					if (d !== undefined && d !== c.source) {
						await service.plain.editCell({ id: c.id, source: d, run: false }, ctx);
					}
				}
				const res = await service.plain.runAllCells({ notebook }, ctx);
				const parsed = JSON.parse(res.reply) as { cells: NotebookCell[]; env: EnvVar[] };
				setCells(parsed.cells);
				if (parsed.env) setEnv(parsed.env);
			} catch (err) {
				setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			} finally {
				setRunningCellId(null);
			}
		});
	};

	const handleResetR = () => {
		if (!service) return;
		void cellAction.overlap(async (ctx) => {
			const res = await service.plain.resetR({ notebook }, ctx);
			setEnv((JSON.parse(res.reply) as { env: EnvVar[] }).env);
			setToast({ kind: "info", text: "R environment cleared." });
		});
	};

	const handleOpenQmd = () => {
		if (!service || !qmdPath.trim()) return;
		void cellAction.overlap(async (ctx) => {
			try {
				const res = await service.plain.openQmd({ path: qmdPath.trim() }, ctx);
				const parsed = JSON.parse(res.reply) as { notebook: string; count: number; path: string };
				setNotebook(parsed.notebook);
				setDrafts({});
				setDrawer("none");
				setToast({ kind: "info", text: `Opened ${parsed.path} (${parsed.count} cells).` });
				loadNotebook(parsed.notebook);
			} catch (err) {
				setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			}
		});
	};

	const handleSaveQmd = () => {
		if (!service || !qmdPath.trim()) return;
		void cellAction.overlap(async (ctx) => {
			try {
				for (const c of cells) {
					const d = drafts[c.id];
					if (d !== undefined && d !== c.source) {
						await service.plain.editCell({ id: c.id, source: d, run: false }, ctx);
					}
				}
				const res = await service.plain.saveQmd({ notebook, path: qmdPath.trim() }, ctx);
				const parsed = JSON.parse(res.reply) as { path: string; cells: number };
				setDrawer("none");
				setToast({ kind: "info", text: `Saved ${parsed.cells} cells to ${parsed.path}.` });
			} catch (err) {
				setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			}
		});
	};

	const handleColabStartLogin = () => {
		if (!service) return;
		void colabAction.run(async (ctx) => {
			try {
				const res = await service.plain.colabStartLogin({}, ctx);
				setAuthUrl(res.authUrl);
				setStateId(res.stateId);
				setAuthCode("");
			} catch (err) {
				setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			}
		});
	};

	const handleColabFinishLogin = () => {
		if (!service || !stateId || !authCode.trim()) return;
		void colabAction.run(async (ctx) => {
			try {
				const res = await service.plain.colabFinishLogin({ stateId, code: authCode.trim() }, ctx);
				setAuthUrl(null);
				setStateId(null);
				setAuthCode("");
				setToast({ kind: "info", text: `Signed in as ${res.email}.` });
				loadColab();
			} catch (err) {
				setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			}
		});
	};

	const handleColabCreate = () => {
		if (!service) return;
		const name = sessionName.trim() || "gpu-1";
		setToast({ kind: "info", text: `Provisioning Colab ${accelerator} '${name}'...` });
		void colabAction.run(async (ctx) => {
			try {
				const res = await service.plain.colabCreateSession({ name, accelerator, highMem }, ctx);
				setToast({ kind: "info", text: res.reply });
				loadColab();
			} catch (err) {
				setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			}
		});
	};

	const handleColabStop = (name?: string, all?: boolean) => {
		if (!service) return;
		void colabAction.run(async (ctx) => {
			try {
				const res = await service.plain.colabStopSession({ name, all }, ctx);
				setToast({ kind: "info", text: res.reply });
				loadColab();
			} catch (err) {
				setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
			}
		});
	};

	const handleColabOpenUrl = (name: string) => {
		if (!service) return;
		void colabAction.run(async (ctx) => {
			const res = await service.plain.colabSessionUrl({ name }, ctx);
			if (res.url) window.open(res.url, "_blank", "noopener,noreferrer");
		});
	};

	if (hold.kind === "failed") {
		return (
			<div className={styles.root}>
				<ErrorLine text={hold.error} />
			</div>
		);
	}

	const toggleDrawer = (next: "env" | "colab" | "qmd") => setDrawer((cur) => (cur === next ? "none" : next));
	const ccuShort = colab?.usage?.balance?.replace(/\s*compute units/i, " CCU") ?? (colab?.authenticated ? "Colab" : "Sign in");

	return (
		<div className={styles.root}>
			{/* Single slim SolveIt-style top bar */}
			<header className={styles.topbar}>
				<div className={styles.barLeft}>
					<select
						className={styles.nbSelect}
						value={notebook}
						onChange={(e) => {
							setNotebook(e.target.value);
							setDrafts({});
						}}
						aria-label="Notebook"
					>
						{Array.from(new Set([...notebooks, notebook])).map((nb) => (
							<option key={nb} value={nb}>
								{nb}.qmd
							</option>
						))}
					</select>
					<button
						type="button"
						className={drawer === "qmd" ? styles.pillBtnActive : styles.pillBtn}
						onClick={() => toggleDrawer("qmd")}
					>
						.qmd
					</button>
				</div>

				<div className={styles.barRight}>
					<button type="button" className={styles.addBtnR} onClick={() => handleAddCell("r")}>
						+ R
					</button>
					<button type="button" className={styles.pillBtn} onClick={() => handleAddCell("python")}>
						+ Py
					</button>
					<button type="button" className={styles.pillBtn} onClick={() => handleAddCell("sql")}>
						+ SQL
					</button>
					<button type="button" className={styles.pillBtn} onClick={() => handleAddCell("ggsql")}>
						+ ggsql
					</button>
					<button type="button" className={styles.pillBtn} onClick={() => handleAddCell("markdown")}>
						+ Note
					</button>
					<button
						type="button"
						className={styles.pillBtn}
						onClick={handleRunAll}
						disabled={runningCellId !== null || cells.length === 0}
						title="Run all cells"
					>
						{runningCellId === "__all__" ? "…" : "▶ All"}
					</button>
					<button
						type="button"
						className={drawer === "env" ? styles.pillBtnActive : styles.pillBtn}
						onClick={() => toggleDrawer("env")}
					>
						Env ({env.length})
					</button>
					<button
						type="button"
						className={drawer === "colab" ? styles.pillBtnActive : styles.pillBtn}
						onClick={() => toggleDrawer("colab")}
					>
						<span className={colab?.sessions.length ? styles.dotAmber : styles.dotGreen} />
						{ccuShort}
					</button>
					{!compact && codingApp && (
						<a href={href(homePath([], codingApp.id))} className={styles.pillBtn}>
							Chat →
						</a>
					)}
				</div>
			</header>

			{toast && (
				<div className={toast.kind === "error" ? styles.toastError : styles.toastInfo}>
					<span>{toast.text}</span>
					<button type="button" className={styles.ghostBtn} onClick={() => setToast(null)}>
						✕
					</button>
				</div>
			)}

			{/* Collapsible inline drawer for .qmd / Env / Colab */}
			{drawer === "qmd" && (
				<section className={styles.drawer}>
					<div className={styles.drawerRow}>
						<input
							type="text"
							className={styles.input}
							value={qmdPath}
							onChange={(e) => setQmdPath(e.target.value)}
							placeholder="./analysis.qmd"
						/>
						<button type="button" className={styles.pillBtn} onClick={handleOpenQmd}>
							Open
						</button>
						<button type="button" className={styles.addBtnR} onClick={handleSaveQmd}>
							Save
						</button>
						<button
							type="button"
							className={styles.pillBtn}
							onClick={() => {
								if (!service) return;
								setToast({ kind: "info", text: `Rendering ${qmdPath} via Quarto…` });
								void cellAction.overlap(async (ctx) => {
									try {
										const res = await service.plain.renderQmd({ notebook, path: qmdPath, format: "html" }, ctx);
										const parsed = JSON.parse(res.reply) as { path: string; format: string };
										setToast({ kind: "info", text: `Rendered ${parsed.path} (${parsed.format})` });
									} catch (err) {
										setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
									}
								});
							}}
						>
							Render
						</button>
					</div>
				</section>
			)}

			{drawer === "env" && (
				<section className={styles.drawer}>
					<div className={styles.drawerHeader}>
						<strong>Local R 4.6.2 Environment ({env.length})</strong>
						<div className={styles.barRight}>
							<button type="button" className={styles.pillBtn} onClick={() => loadNotebook(notebook)}>
								↻
							</button>
							<button
								type="button"
								className={styles.pillBtn}
								onClick={() => {
									if (!service) return;
									setRunningCellId("__all__");
									void cellAction.overlap(async (ctx) => {
										try {
											await service.plain.resetR({ notebook }, ctx);
											const res = await service.plain.runAllCells({ notebook }, ctx);
											const parsed = JSON.parse(res.reply) as { cells: NotebookCell[]; env: EnvVar[] };
											setCells(parsed.cells);
											setEnv(parsed.env ?? []);
											setToast({ kind: "info", text: `Restarted R and ran ${parsed.cells.length} cell(s) cleanly.` });
										} catch (err) {
											setToast({ kind: "error", text: err instanceof Error ? err.message : String(err) });
										} finally {
											setRunningCellId(null);
										}
									});
								}}
								disabled={runningCellId !== null}
								title="Restart R session and run all cells top-to-bottom"
							>
								↻ Restart &amp; Run All
							</button>
							<button type="button" className={styles.dangerBtn} onClick={handleResetR}>
								Clear
							</button>
						</div>
					</div>
					{env.length === 0 ? (
						<p className={styles.muted}>No variables yet. Run an R cell to populate.</p>
					) : (
						<div className={styles.envTable}>
							{env.map((v) => (
								<div key={v.name} className={styles.envRow}>
									<code className={styles.envName}>{v.name}</code>
									<span className={styles.envType}>
										{v.class} · {v.shape}
									</span>
									<span className={styles.envPreview}>{v.preview}</span>
								</div>
							))}
						</div>
					)}
				</section>
			)}

			{drawer === "colab" && (
				<section className={styles.drawer}>
					{!colab?.authenticated ? (
						<div className={styles.colabAuth}>
							<p className={styles.muted}>Sign in with Google to use your Colab GPU/TPU Compute Units.</p>
							{!authUrl ? (
								<button type="button" className={styles.addBtnR} onClick={handleColabStartLogin}>
									Start Google Sign-In
								</button>
							) : (
								<div className={styles.drawerRow}>
									<a href={authUrl} target="_blank" rel="noopener noreferrer" className={styles.addBtnR}>
										Open Google ↗
									</a>
									<input
										type="text"
										className={styles.input}
										placeholder="Paste code (4/0A...)"
										value={authCode}
										onChange={(e) => setAuthCode(e.target.value)}
									/>
									<button
										type="button"
										className={styles.addBtnR}
										onClick={handleColabFinishLogin}
										disabled={!authCode.trim()}
									>
										Verify
									</button>
								</div>
							)}
						</div>
					) : (
						<div className={styles.colabBody}>
							<div className={styles.drawerHeader}>
								<span>
									<strong>{colab.usage?.balance ?? "Connected"}</strong> · {colab.usage?.rate ?? "0.00/hr"} ·{" "}
									{colab.sessions.length} running ({colab.email})
								</span>
								{colab.sessions.length > 0 && (
									<button type="button" className={styles.dangerBtn} onClick={() => handleColabStop(undefined, true)}>
										Stop All
									</button>
								)}
							</div>
							<div className={styles.drawerRow}>
								<input
									type="text"
									className={styles.inputSmall}
									value={sessionName}
									onChange={(e) => setSessionName(e.target.value)}
								/>
								<select className={styles.nbSelect} value={accelerator} onChange={(e) => setAccelerator(e.target.value)}>
									{ACCELERATORS.map((a) => (
										<option key={a.value} value={a.value}>
											{a.label}
										</option>
									))}
								</select>
								<label className={styles.check}>
									<input type="checkbox" checked={highMem} onChange={(e) => setHighMem(e.target.checked)} />
									High RAM
								</label>
								<button type="button" className={styles.addBtnR} onClick={handleColabCreate}>
									Launch
								</button>
							</div>
							{colab.sessions.map((s) => (
								<div key={s.name} className={styles.sessionRow}>
									<div>
										<strong>{s.name}</strong> <span className={styles.muted}>{s.detail}</span>
									</div>
									<div className={styles.barRight}>
										<button type="button" className={styles.pillBtn} onClick={() => handleColabOpenUrl(s.name)}>
											Colab ↗
										</button>
										<button type="button" className={styles.dangerBtn} onClick={() => handleColabStop(s.name, false)}>
											Stop
										</button>
									</div>
								</div>
							))}
						</div>
					)}
				</section>
			)}

			{/* SolveIt Document Stream */}
			<main className={compact ? styles.streamCompact : styles.stream}>
				{cells.length === 0 ? (
					<div className={styles.empty}>
						<p>
							Clean slate for <strong>{notebook}.qmd</strong>.
						</p>
						<p className={styles.muted}>
							Add an <strong>R</strong>, <strong>Python</strong>, or <strong>Note</strong> cell above — or ask your
							agent in chat to write &amp; run cells here live.
						</p>
					</div>
				) : (
					cells.map((cell, idx) => {
						const draft = drafts[cell.id] ?? cell.source;
						const dirty = draft !== cell.source;
						const isRunning = runningCellId === cell.id || cell.status === "running";
						const isMd = cell.kind === "markdown";
						const isEditingMd = isMd && (editingMd[cell.id] || !draft.trim());

						return (
							<article
								key={cell.id}
								className={
									isMd
										? styles.cellMd
										: cell.kind === "r"
											? styles.cellR
											: cell.kind === "sql"
												? styles.cellSql
												: cell.kind === "ggsql"
													? styles.cellGgsql
													: styles.cellPy
								}
							>
								<div className={styles.cellGutter}>
									<span className={styles.cellNum}>{idx + 1}</span>
									<span className={styles.cellKind}>
										{isMd
											? "md"
											: cell.kind === "r"
												? "R"
												: cell.kind === "sql"
													? "sql"
													: cell.kind === "ggsql"
														? "ggsql"
														: "py"}
									</span>
									{!isMd && (
										<select
											className={styles.backendPick}
											value={cell.backend}
											onChange={(e) => handleSaveAndRun(cell, false, e.target.value)}
										>
											{backendOptions.map((o) => (
												<option key={o.value} value={o.value}>
													{o.label}
												</option>
											))}
										</select>
									)}
									{!isMd && cell.lastRunSource && cell.lastRunSource !== draft && (
										<span className={styles.staleBadge} title="Edited since last run">
											stale
										</span>
									)}
									{dirty && <span className={styles.dirtyDot} title="Unsaved" />}
									<div className={styles.cellTools}>
										<button
											type="button"
											className={cell.aiMode === "pinned" ? styles.pillBtnActive : styles.ghostBtn}
											onClick={() => {
												if (!service) return;
												const nextMode =
													cell.aiMode === "visible"
														? "pinned"
														: cell.aiMode === "pinned"
															? "hidden"
															: "visible";
												void cellAction.overlap(async (ctx) => {
													const res = await service.plain.editCell(
														{ id: cell.id, aiMode: nextMode, run: false },
														ctx,
													);
													const parsed = JSON.parse(res.reply) as { cell: NotebookCell };
													setCells((prev) => prev.map((c) => (c.id === parsed.cell.id ? parsed.cell : c)));
												});
											}}
											title={
												cell.aiMode === "pinned"
													? "AI context: Pinned (click to hide from AI)"
													: cell.aiMode === "hidden"
														? "AI context: Hidden from AI (click to show)"
														: "AI context: Visible (click to pin)"
											}
										>
											{cell.aiMode === "pinned" ? "📌" : cell.aiMode === "hidden" ? "🙈" : "👁"}
										</button>
										{customActions.map((act) => (
											<button
												key={act.id}
												type="button"
												className={styles.ghostBtn}
												title={act.title || act.label}
												onClick={() =>
													act.onClick({
														id: cell.id,
														notebook,
														kind: cell.kind,
														backend: cell.backend,
														source: drafts[cell.id] ?? cell.source,
													})
												}
											>
												{act.label}
											</button>
										))}
										{cell.prevSource && cell.prevSource !== cell.source && (
											<button
												type="button"
												className={diffOpen[cell.id] ? styles.pillBtnActive : styles.ghostBtn}
												onClick={() => setDiffOpen((p) => ({ ...p, [cell.id]: !p[cell.id] }))}
												title="Show diff vs previous revision"
											>
												Δ Diff
											</button>
										)}
										<button
											type="button"
											className={styles.ghostBtn}
											onClick={() => {
												if (commentingId === cell.id) {
													setCommentingId(null);
												} else {
													setCommentingId(cell.id);
													setCommentDraft(cell.comment || "");
												}
											}}
											title="Comment & send to agent"
										>
											💬
										</button>
										{!isMd && (
											<button
												type="button"
												className={styles.runBtn}
												onClick={() => handleSaveAndRun(cell, true)}
												disabled={isRunning}
											>
												{isRunning ? "…" : "▶"}
											</button>
										)}
										{isMd && !isEditingMd && (
											<button
												type="button"
												className={styles.ghostBtn}
												onClick={() => setEditingMd((p) => ({ ...p, [cell.id]: true }))}
											>
												Edit
											</button>
										)}
										{dirty && (
											<button
												type="button"
												className={styles.ghostBtn}
												onClick={() => handleSaveAndRun(cell, false)}
											>
												Save
											</button>
										)}
										<button
											type="button"
											className={styles.ghostBtn}
											onClick={() => handleMoveCell(cell.id, "up")}
											disabled={idx === 0}
										>
											↑
										</button>
										<button
											type="button"
											className={styles.ghostBtn}
											onClick={() => handleMoveCell(cell.id, "down")}
											disabled={idx === cells.length - 1}
										>
											↓
										</button>
										<button
											type="button"
											className={styles.ghostBtn}
											onClick={() => handleAddCell("r", cell.id)}
											title="Insert R cell below"
										>
											+R
										</button>
										<button
											type="button"
											className={styles.ghostDanger}
											onClick={() => handleDeleteCell(cell.id)}
										>
											✕
										</button>
									</div>
								</div>

								{diffOpen[cell.id] && cell.prevSource && cell.prevSource !== cell.source && (
									<div className={styles.diffBox}>
										<div className={styles.diffHeader}>
											<span>Changes since previous edit (click any line to comment)</span>
											<div className={styles.barRight}>
												<button
													type="button"
													className={styles.ghostBtn}
													onClick={() => {
														setDiffCommentTarget({
															cellId: cell.id,
															lineIdx: -1,
															prefix: "Δ",
															lineText: "whole diff",
														});
														setDiffCommentDraft("");
													}}
													title="Comment on this diff and send to agent"
												>
													💬 Comment diff
												</button>
												<button
													type="button"
													className={styles.ghostBtn}
													onClick={() => {
														const reverted = cell.prevSource;
														setDrafts((p) => ({ ...p, [cell.id]: reverted }));
														setDiffOpen((p) => ({ ...p, [cell.id]: false }));
														if (!service) return;
														void cellAction.overlap(async (ctx) => {
															const res = await service.plain.editCell(
																{ id: cell.id, source: reverted, run: false },
																ctx,
															);
															const parsed = JSON.parse(res.reply) as { cell: NotebookCell };
															setCells((prev) => prev.map((c) => (c.id === parsed.cell.id ? parsed.cell : c)));
														});
													}}
												>
													↶ Undo
												</button>
											</div>
										</div>
										{diffCommentTarget?.cellId === cell.id && diffCommentTarget.lineIdx === -1 && (
											<div className={styles.diffCommentRow}>
												<input
													type="text"
													className={styles.input}
													placeholder="Review comment on this diff (Enter sends to agent)…"
													value={diffCommentDraft}
													onChange={(e) => setDiffCommentDraft(e.target.value)}
													onKeyDown={(e) => {
														if (e.key === "Enter") {
															e.preventDefault();
															handleSendDiffComment(cell, idx, "whole diff", diffCommentDraft);
														} else if (e.key === "Escape") {
															setDiffCommentTarget(null);
														}
													}}
												/>
												<button
													type="button"
													className={styles.addBtnR}
													disabled={sendingComment || !diffCommentDraft.trim()}
													onClick={() => handleSendDiffComment(cell, idx, "whole diff", diffCommentDraft)}
												>
													{sendingComment ? "…" : chatSender?.can.send ? "Send →" : "Save"}
												</button>
											</div>
										)}
										<pre className={styles.diffPre}>
											{lineDiff(cell.prevSource, cell.source).map((line, i) => {
												const prefix = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
												const isTarget =
													diffCommentTarget?.cellId === cell.id && diffCommentTarget.lineIdx === i;
												return (
													<div key={i}>
														<div
															role="button"
															tabIndex={0}
															className={`${styles.diffLine} ${
																line.kind === "add"
																	? styles.diffAdd
																	: line.kind === "del"
																		? styles.diffDel
																		: styles.diffCtx
															}`}
															onClick={() => {
																setDiffCommentTarget(
																	isTarget
																		? null
																		: { cellId: cell.id, lineIdx: i, prefix, lineText: line.text.trim() },
																);
																setDiffCommentDraft("");
															}}
															onKeyDown={(e) => {
																if (e.key === "Enter" || e.key === " ") {
																	e.preventDefault();
																	setDiffCommentTarget(
																		isTarget
																			? null
																			: { cellId: cell.id, lineIdx: i, prefix, lineText: line.text.trim() },
																	);
																	setDiffCommentDraft("");
																}
															}}
															title="Click to comment on this diff line"
														>
															<span>
																{prefix} {line.text}
															</span>
															<span className={styles.diffLineHint}>💬</span>
														</div>
														{isTarget && (
															<div className={styles.diffCommentRow}>
																<input
																	type="text"
																	className={styles.input}
																	placeholder={`Comment on "${prefix} ${line.text.trim().slice(0, 36)}" (Enter sends to agent)…`}
																	value={diffCommentDraft}
																	onChange={(e) => setDiffCommentDraft(e.target.value)}
																	onKeyDown={(e) => {
																		if (e.key === "Enter") {
																			e.preventDefault();
																			handleSendDiffComment(
																				cell,
																				idx,
																				`${prefix} ${line.text.trim()}`,
																				diffCommentDraft,
																			);
																		} else if (e.key === "Escape") {
																			setDiffCommentTarget(null);
																		}
																	}}
																/>
																<button
																	type="button"
																	className={styles.addBtnR}
																	disabled={sendingComment || !diffCommentDraft.trim()}
																	onClick={() =>
																		handleSendDiffComment(
																			cell,
																			idx,
																			`${prefix} ${line.text.trim()}`,
																			diffCommentDraft,
																		)
																	}
																>
																	{sendingComment ? "…" : chatSender?.can.send ? "Send →" : "Save"}
																</button>
															</div>
														)}
													</div>
												);
											})}
										</pre>
									</div>
								)}

								{cell.comment && commentingId !== cell.id && (
									<div className={styles.commentBanner}>
										<span>💬 {cell.comment}</span>
										<div className={styles.barRight}>
											<button
												type="button"
												className={styles.ghostBtn}
												onClick={() => {
													setCommentingId(cell.id);
													setCommentDraft(cell.comment);
												}}
											>
												Edit
											</button>
											<button
												type="button"
												className={styles.ghostDanger}
												onClick={() => handleSendComment(cell, idx, "")}
												title="Clear comment"
											>
												✕
											</button>
										</div>
									</div>
								)}

								{commentingId === cell.id && (
									<div className={styles.commentComposer}>
										<input
											type="text"
											className={styles.input}
											placeholder={
												chatSender?.can.send
													? "Comment on this cell (Enter sends directly to agent)…"
													: "Add inline comment on this cell…"
											}
											value={commentDraft}
											onChange={(e) => setCommentDraft(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === "Enter") {
													e.preventDefault();
													handleSendComment(cell, idx, commentDraft);
												} else if (e.key === "Escape") {
													setCommentingId(null);
												}
											}}
										/>
										<button
											type="button"
											className={styles.addBtnR}
											disabled={sendingComment}
											onClick={() => handleSendComment(cell, idx, commentDraft)}
										>
											{sendingComment ? "…" : chatSender?.can.send ? "Send →" : "Save"}
										</button>
									</div>
								)}

								{isMd && !isEditingMd ? (
									<div
										className={styles.mdPreview}
										onDoubleClick={() => setEditingMd((p) => ({ ...p, [cell.id]: true }))}
									>
										<Markdown text={draft} />
									</div>
								) : isMd ? (
									<textarea
										className={styles.mdEditor}
										rows={Math.max(2, Math.min(24, draft.split("\n").length))}
										value={draft}
										spellCheck
										placeholder="Write markdown prose… (Esc to render)"
										onChange={(e) => setDrafts((p) => ({ ...p, [cell.id]: e.target.value }))}
										onBlur={() => handleSaveAndRun(cell, false)}
										onKeyDown={(e) => {
											if (e.key === "Escape") {
												handleSaveAndRun(cell, false);
											} else if ((e.shiftKey || e.ctrlKey || e.metaKey) && e.key === "Enter") {
												e.preventDefault();
												handleSaveAndRun(cell, false);
											}
										}}
									/>
								) : (
									<HighlightedEditor
										value={draft}
										lang={
											cell.kind === "python"
												? "python"
												: cell.kind === "sql"
													? "sql"
													: cell.kind === "ggsql"
														? "ggsql"
														: "r"
										}
										placeholder={
											cell.kind === "r"
												? "R code… (Shift+Enter to run)"
												: cell.kind === "sql"
													? "DuckDB SQL… (Shift+Enter to run)"
													: cell.kind === "ggsql"
														? "ggsql VISUALISE … DRAW … (Shift+Enter to run)"
														: "Python code… (Shift+Enter to run)"
										}
										onChange={(next) => setDrafts((p) => ({ ...p, [cell.id]: next }))}
										onRun={() => handleSaveAndRun(cell, true)}
									/>
								)}

								{(cell.output || cell.error || cell.media.length > 0) && (
									<div className={styles.output}>
										<div className={styles.outputBar}>
											<button
												type="button"
												className={styles.ghostBtn}
												onClick={() => setCollapsedOutputs((p) => ({ ...p, [cell.id]: !p[cell.id] }))}
												title="Collapse / expand output"
											>
												{collapsedOutputs[cell.id] ? "▸ Output hidden" : "▾ Output"}
											</button>
										</div>
										{!collapsedOutputs[cell.id] && (
											<>
												{cell.output && <pre className={styles.stdout}>{cell.output}</pre>}
												{cell.error && <pre className={styles.stderr}>{cell.error}</pre>}
												{cell.media.length > 0 && (
													<div className={styles.plots}>
														{cell.media.map((item, i) => {
															const mime = (item.mimeType || "image/png").toLowerCase();
															const extRenderer = customRenderers?.get(mime);
															if (extRenderer) {
																return (
																	<div key={`${cell.id}-${i}`}>
																		{extRenderer.render({ mimeType: mime, data: item.data, cellId: cell.id, index: i })}
																	</div>
																);
															}
															const dataUrl = `data:${mime};base64,${item.data}`;
													if (mime.startsWith("video/")) {
														return (
															<video
																key={`${cell.id}-${i}`}
																src={dataUrl}
																controls
																playsInline
																className={styles.plotImg}
															/>
														);
													}
													if (mime.startsWith("audio/")) {
														return <audio key={`${cell.id}-${i}`} src={dataUrl} controls />;
													}
													if (mime === "text/html") {
														let html = "";
														try {
															html = atob(item.data);
														} catch {
															html = "";
														}
														return (
															<iframe
																key={`${cell.id}-${i}`}
																title={`HTML output ${i + 1}`}
																sandbox="allow-scripts"
																srcDoc={html}
																className={styles.plotImg}
																style={{ width: "100%", minHeight: "260px", border: 0 }}
															/>
														);
													}
													const pinKey = `${cell.id}:${i}`;
													const pins = plotPins[pinKey] ?? [];
													const isPinning =
														activePin?.cellId === cell.id && activePin.mediaIdx === i;
													return (
														<div key={`${cell.id}-${i}`} className={styles.plotBlock}>
															<div
																className={styles.plotAnnotWrap}
																onClick={(e) => {
																	const rect = e.currentTarget.getBoundingClientRect();
																	const x = Math.round(((e.clientX - rect.left) / rect.width) * 100);
																	const y = Math.round(((e.clientY - rect.top) / rect.height) * 100);
																	setActivePin({ cellId: cell.id, mediaIdx: i, x, y });
																	setPinDraft("");
																}}
																title="Click anywhere on plot to drop a visual comment pin"
															>
																<img
																	src={dataUrl}
																	alt={`Media ${i + 1} (${mime})`}
																	className={styles.plotImg}
																/>
																{pins.map((p, pi) => (
																	<span
																		key={pi}
																		className={styles.plotPin}
																		style={{ left: `${p.x}%`, top: `${p.y}%` }}
																		title={`#${pi + 1} (${describeRegion(p.x, p.y)}): ${p.text}`}
																		onClick={(e) => e.stopPropagation()}
																	>
																		{pi + 1}
																	</span>
																))}
																{isPinning && (
																	<span
																		className={styles.plotPinActive}
																		style={{ left: `${activePin.x}%`, top: `${activePin.y}%` }}
																	>
																		+
																	</span>
																)}
															</div>
															{isPinning && (
																<div className={styles.diffCommentRow}>
																	<span className={styles.muted}>
																		📍 {describeRegion(activePin.x, activePin.y)} ({activePin.x}%, {activePin.y}%)
																	</span>
																	<input
																		type="text"
																		className={styles.input}
																		placeholder="Visual remark on this spot (Enter sends to agent)…"
																		value={pinDraft}
																		onChange={(e) => setPinDraft(e.target.value)}
																		onKeyDown={(e) => {
																			if (e.key === "Enter") {
																				e.preventDefault();
																				handleSendPinComment(
																					cell,
																					idx,
																					i,
																					activePin.x,
																					activePin.y,
																					pinDraft,
																				);
																			} else if (e.key === "Escape") {
																				setActivePin(null);
																			}
																		}}
																	/>
																	<button
																		type="button"
																		className={styles.addBtnR}
																		disabled={sendingComment || !pinDraft.trim()}
																		onClick={() =>
																			handleSendPinComment(
																				cell,
																				idx,
																				i,
																				activePin.x,
																				activePin.y,
																				pinDraft,
																			)
																		}
																	>
																		{sendingComment ? "…" : chatSender?.can.send ? "Send →" : "Pin"}
																	</button>
																</div>
															)}
															{pins.length > 0 && (
																<div className={styles.pinList}>
																	{pins.map((p, pi) => (
																		<span key={pi} className={styles.pinChip}>
																			<strong>#{pi + 1}</strong> ({describeRegion(p.x, p.y)}): {p.text}
																		</span>
																	))}
																	<button
																		type="button"
																		className={styles.ghostBtn}
																		onClick={() =>
																			setPlotPins((prev) => {
																				const next = { ...prev };
																				delete next[pinKey];
																				return next;
																			})
																		}
																	>
																		Clear pins
																	</button>
																</div>
															)}
														</div>
													);
												})}
											</div>
												)}
											</>
										)}
									</div>
								)}
							</article>
						);
					})
				)}
			</main>
		</div>
	);
}
