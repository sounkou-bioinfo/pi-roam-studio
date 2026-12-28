import { defineFacet, PI_WORKSPACE, type SessionId, type TableItem, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { AppsIcon, appView, ErrorLine, homePath, plugin, useAction, useHeld, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { type HomeTileProps, homePart, type PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { SessionParts, type SidePartProps, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { Tastefull, TastefullApp, TastefullCardRenderers, type TastefullCardRendererContribution } from "./contract.ts";
import { tastefullPlugin } from "./plugin.ts";
import styles from "./tastefull.module.css";

const messages = tastefullPlugin.messages({
	en: { title: "Tastefull" },
});

interface SketchOption {
	id: string;
	label: string;
	html?: string;
	port?: number;
	path?: string;
}

interface CopyOption {
	id: string;
	label: string;
	text: string;
}

interface QuestionOption {
	id: string;
	label: string;
}

interface TasteItem {
	id: string;
	kind: string; // built-in: "sketch" | "copy" | "question", or custom via TastefullCardRenderers
	title: string;
	description?: string;
	options?: Array<SketchOption | CopyOption | QuestionOption>;
	scale?: { min: number; max: number; lowLabel?: string; highLabel?: string };
	[key: string]: unknown;
}

interface VisualPin {
	x: number;
	y: number;
	text: string;
}

interface BatchResponse {
	picks: Record<string, string>;
	editedCopy: Record<string, string>;
	pins: Record<string, VisualPin[]>;
	answers: Record<string, string | number>;
	note: string;
}

interface TasteBatch {
	id: string;
	title: string;
	prompt: string;
	items: TasteItem[];
	response: BatchResponse;
	decision: string;
	createdAt: number;
	updatedAt: number;
}

const paneToken = plugin(tastefullPlugin.name).sidePart<string | undefined>("pane");

const TASTEFULL_GLYPH: PixelGlyph = {
	columns: 5,
	cells: [
		[1, 0, "coral"],
		[2, 0, "coral"],
		[3, 0, "coral"],
		[0, 1, "yellow"],
		[4, 1, "yellow"],
		[0, 2, "cyan"],
		[2, 2, "blue"],
		[4, 2, "cyan"],
		[1, 3, "blue"],
		[2, 3, "blue"],
		[3, 3, "blue"],
	],
};

function TastefullTile({ onTile }: HomeTileProps) {
	const here = useWorkspace(PI_WORKSPACE, ["info"]).kind === "ready";
	useLayoutEffect(() => {
		onTile(here ? { title: "Tastefull", glyph: TASTEFULL_GLYPH, path: homePath([], TastefullApp) } : null);
	}, [onTile, here]);
	return null;
}

function TastefullSidePane({ value, session, conversation }: SidePartProps<string | undefined>) {
	return <TastefullView initialBatchId={value} session={session} conversation={conversation} />;
}

let customCardRenderers: ReadonlyMap<string, TastefullCardRendererContribution> = new Map();

export default defineFacet((host, self) => {
	host.serve(TastefullCardRenderers, {
		compose: (table: readonly TableItem<TastefullCardRendererContribution>[]) => {
			const map = new Map<string, TastefullCardRendererContribution>();
			for (const { value } of table) {
				if (!map.has(value.kind)) map.set(value.kind, value);
			}
			customCardRenderers = map;
			return map;
		},
	});
	appView(self, {
		id: TastefullApp,
		title: messages.message("title"),
		icon: AppsIcon,
		component: () => <TastefullView />,
	});
	self.contribute(SessionParts, [
		sidePart({
			token: paneToken,
			title: messages.message("title"),
			icon: AppsIcon,
			component: TastefullSidePane,
			keepMounted: true,
			route: {
				parse: (segments) => segments[0] || undefined,
				format: (value) => (value ? [value] : []),
			},
		}),
	]);
	homePart(self, { slot: "tile", part: tastefullPlugin.id("app"), component: TastefullTile });
	self.contribute(Translations, messages.translations);
});

const NO_PARAMS = {};
const NO_READ = [] as const;
const REV_READ = ["rev"] as const;

function SketchFrame({
	batchId,
	itemId,
	opt,
	version,
	reloadTick,
	portToken,
}: {
	batchId: string;
	itemId: string;
	opt: SketchOption;
	version: number;
	reloadTick: number;
	portToken: string;
}) {
	if (typeof opt.port === "number" && opt.port >= 1024 && opt.port <= 65535) {
		const cleanPath = (opt.path || "").replace(/^\/+/, "");
		const sep = cleanPath.includes("?") ? "&" : "?";
		const params = [`_t=${encodeURIComponent(portToken)}`];
		if (reloadTick > 0) params.push(`_r=${reloadTick}`);
		const src = `/x/${tastefullPlugin.name}/port/${opt.port}/${cleanPath}${sep}${params.join("&")}`;
		return (
			<iframe
				key={reloadTick}
				title={opt.label}
				sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
				src={src}
				className={styles.iframe}
			/>
		);
	}
	const src = `/x/${tastefullPlugin.name}/sketch/${encodeURIComponent(batchId)}/${encodeURIComponent(itemId)}/${encodeURIComponent(opt.id)}?v=${version}`;
	return <iframe title={opt.label} sandbox="allow-scripts" src={src} className={styles.iframe} />;
}

function describeRegion(x: number, y: number): string {
	const v = y < 33 ? "top" : y > 67 ? "bottom" : "middle";
	const h = x < 33 ? "left" : x > 67 ? "right" : "center";
	return v === "middle" && h === "center" ? "center" : `${v}-${h}`;
}

function TastefullView({
	initialBatchId,
	session,
	conversation,
}: {
	initialBatchId?: string;
	session?: SessionId;
	conversation?: ConversationKey;
} = {}) {
	const hold = useHeld(Tastefull, NO_PARAMS, REV_READ);
	const service = hold.kind === "ready" ? hold.held : undefined;
	const rev = hold.kind === "ready" ? hold.held.data.rev : "";
	const action = useAction(service);

	const convParams = useMemo(
		() => (session && conversation ? { session, conversation } : undefined),
		[session, conversation],
	);
	const feed = useHeld(AgentConversation, convParams, NO_READ);
	const chatSender = feed.kind === "ready" ? feed.held : undefined;
	const chatSubmit = useAction(chatSender);

	const [batches, setBatches] = useState<Array<{ id: string; title: string; decision: string }>>([]);
	const [batchId, setBatchId] = useState<string | undefined>(initialBatchId);
	const [batch, setBatch] = useState<TasteBatch | null>(null);
	const [response, setResponse] = useState<BatchResponse>({
		picks: {},
		editedCopy: {},
		pins: {},
		answers: {},
		note: "",
	});
	const [viewportMode, setViewportMode] = useState<"desktop" | "mobile">("desktop");
	const [pinMode, setPinMode] = useState(false);
	const [pendingPin, setPendingPin] = useState<{ key: string; x: number; y: number } | null>(null);
	const [pinText, setPinText] = useState("");
	const [sending, setSending] = useState(false);
	const [toast, setToast] = useState<string | null>(null);
	const [reloadTicks, setReloadTicks] = useState<Record<string, number>>({});
	const [portDraft, setPortDraft] = useState("");
	const [showPortForm, setShowPortForm] = useState(false);
	const [portToken, setPortToken] = useState("");

	useEffect(() => {
		if (initialBatchId && initialBatchId !== batchId) {
			setBatchId(initialBatchId);
		}
	}, [initialBatchId]);

	const load = useCallback(
		(targetId?: string) => {
			if (!service) return;
			void action.overlap(async (ctx) => {
				const [listRes, batchRes] = await Promise.all([
					service.plain.listBatches({}, ctx),
					service.plain.getBatch({ id: targetId }, ctx),
				]);
				const listData = JSON.parse(listRes.reply) as {
					portToken?: string;
					batches: Array<{ id: string; title: string; decision: string }>;
				};
				const list = listData.batches;
				if (listData.portToken) setPortToken(listData.portToken);
				const loaded = (JSON.parse(batchRes.reply) as { batch: TasteBatch | null }).batch;
				setBatches(list);
				setBatch(loaded);
				if (loaded) {
					if (!targetId) setBatchId(loaded.id);
					setResponse({
						picks: loaded.response?.picks ?? {},
						editedCopy: loaded.response?.editedCopy ?? {},
						pins: loaded.response?.pins ?? {},
						answers: loaded.response?.answers ?? {},
						note: loaded.response?.note ?? "",
					});
				}
			});
		},
		[service],
	);

	useEffect(() => {
		if (service) load(batchId);
	}, [service, batchId, rev]);

	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;

	const submitDecision = (decision: "iterate" | "build") => {
		if (!service || !batch || sending) return;
		setSending(true);
		setToast(null);
		void action.overlap(async (ctx) => {
			try {
				await service.plain.saveResponse({ id: batch.id, response: JSON.stringify(response), decision }, ctx);
				if (chatSender?.can.send) {
					const lines = [
						decision === "build"
							? `🚀 Tastefull · Build this: "${batch.title}"`
							: `🎨 Tastefull · Feedback on "${batch.title}"`,
					];
					for (const item of batch.items) {
						const pick = response.picks[item.id];
						const ans = response.answers[item.id];
						if (pick) {
							const optObj = item.options?.find((o) => o.id === pick);
							const edited = response.editedCopy[`${item.id}:${pick}`];
							lines.push(
								`- ${item.title}: picked "${optObj?.label || pick}"${edited ? ` (edited copy: "${edited}")` : ""}`,
							);
						} else if (ans !== undefined && ans !== "") {
							lines.push(`- ${item.title}: ${ans}`);
						}
						for (const o of item.options ?? []) {
							const pins = response.pins[`${item.id}:${o.id}`] ?? [];
							for (const p of pins) {
								lines.push(`  📍 ${o.label} (${describeRegion(p.x, p.y)}, x=${p.x}%, y=${p.y}%): ${p.text}`);
							}
						}
					}
					if (response.note.trim()) lines.push(`Note: ${response.note.trim()}`);
					lines.push(`↳ batch ${batch.id}`);
					const sent = await chatSubmit.overlap((c) =>
						chatSender.can.send.submit({ parts: [lines.join("\n")], whenBusy: "steer", requestId: uuidv7() }, c),
					);
					if (sent.kind === "done") {
						setToast(decision === "build" ? "Sent Build decision to agent!" : "Sent feedback to agent!");
					} else if (sent.kind === "failed") {
						setToast(`Saved locally, chat send failed: ${sent.error}`);
					}
				} else {
					setToast(decision === "build" ? "Locked Build decision (call get_feedback from agent)." : "Saved feedback.");
				}
			} finally {
				setSending(false);
			}
		});
	};

	const createLivePortBatch = () => {
		if (!service) return;
		const ports = portDraft
			.split(/[,\s]+/)
			.map((s) => Number(s.trim()))
			.filter((n) => Number.isInteger(n) && n >= 1024 && n <= 65535 && n !== 8799);
		if (ports.length === 0) {
			setToast("Enter one or more localhost ports (e.g. 3838 or 5173, 5174).");
			return;
		}
		const payload = {
			title: ports.length === 1 ? `Live App · :${ports[0]}` : `Live Port Compare (${ports.map((p) => `:${p}`).join(" vs ")})`,
			prompt: "Interact with the live app(s) below (Shiny / Vite / Quarto autoreload + WebSockets supported). Toggle 📍 Pin to drop visual comments for the agent.",
			items: [
				{
					id: "live",
					kind: "sketch",
					title: ports.length === 1 ? `Live Preview (localhost:${ports[0]})` : "Live Dev Servers",
					options: ports.map((p, i) => ({
						id: `p${p}`,
						label: ports.length === 1 ? `Live :${p}` : `Option ${String.fromCharCode(65 + i)} · :${p}`,
						port: p,
					})),
				},
			],
		};
		void action.overlap(async (ctx) => {
			const res = await service.plain.createBatch({ payload: JSON.stringify(payload) }, ctx);
			const created = (JSON.parse(res.reply) as { batch: TasteBatch }).batch;
			setBatch(created);
			setBatchId(created.id);
			setResponse({ picks: {}, editedCopy: {}, pins: {}, answers: {}, note: "" });
			setShowPortForm(false);
			setPortDraft("");
		});
	};

	const loadSampleBatch = () => {
		if (!service) return;
		const sample = {
			title: "Pricing & Density Taste Check",
			prompt: "Pick a layout direction, edit the headline copy if you want, and pin any visual tweaks before I build it.",
			items: [
				{
					id: "layout",
					kind: "sketch",
					title: "Layout Direction",
					description: "Compare two visual hierarchies side-by-side.",
					options: [
						{
							id: "a",
							label: "Option A · Editorial Minimal",
							html: `<!doctype html><html><body style="margin:0;padding:24px;font-family:system-ui;background:#0f1117;color:#f3f4f6"><div style="max-width:340px;margin:0 auto;border:1px solid #262b36;border-radius:14px;padding:20px;background:#161922"><div style="font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#60a5fa;font-weight:700">Pro Plan</div><div style="font-size:32px;font-weight:700;margin:8px 0">$29<span style="font-size:14px;opacity:.6">/mo</span></div><p style="font-size:13px;opacity:.75;line-height:1.5">Everything you need for fast solo &amp; team workflows.</p><button style="width:100%;padding:10px;border-radius:8px;border:0;background:#2563eb;color:#fff;font-weight:600;margin-top:8px">Start free trial</button></div></body></html>`,
						},
						{
							id: "b",
							label: "Option B · Bold Bento",
							html: `<!doctype html><html><body style="margin:0;padding:24px;font-family:system-ui;background:#09090b;color:#fafafa"><div style="max-width:340px;margin:0 auto;border:2px solid #f59e0b;border-radius:18px;padding:20px;background:linear-gradient(145deg,#18181b,#27272a)"><div style="display:flex;justify-content:space-between;align-items:center"><span style="font-weight:800;font-size:18px">Pro</span><span style="background:#f59e0b;color:#111;font-size:11px;font-weight:800;padding:2px 8px;border-radius:999px">POPULAR</span></div><div style="font-size:36px;font-weight:900;margin:10px 0">$29</div><ul style="padding-left:18px;font-size:13px;opacity:.85;line-height:1.7"><li>Unlimited sessions</li><li>Priority GPU queue</li></ul><button style="width:100%;padding:11px;border-radius:10px;border:0;background:#f59e0b;color:#111;font-weight:800">Get Pro →</button></div></body></html>`,
						},
					],
				},
				{
					id: "headline",
					kind: "copy",
					title: "Welcome Copy (editable inline)",
					options: [
						{ id: "c1", label: "Direct", text: "Pick UI sketches before your agent writes a single line of code." },
						{ id: "c2", label: "Playful", text: "Show, don't prompt — click what has taste, then hit Build." },
					],
				},
				{
					id: "density",
					kind: "question",
					title: "How dense should the workspace feel?",
					scale: { min: 1, max: 5, lowLabel: "Airy", highLabel: "Compact" },
				},
			],
		};
		void action.overlap(async (ctx) => {
			const res = await service.plain.createBatch({ payload: JSON.stringify(sample) }, ctx);
			const created = (JSON.parse(res.reply) as { batch: TasteBatch }).batch;
			setBatch(created);
			setBatchId(created.id);
			setResponse({
				picks: created.response?.picks ?? {},
				editedCopy: created.response?.editedCopy ?? {},
				pins: created.response?.pins ?? {},
				answers: created.response?.answers ?? {},
				note: created.response?.note ?? "",
			});
		});
	};

	return (
		<div className={styles.root}>
			<header className={styles.topbar}>
				<div className={styles.row}>
					<strong>Tastefull</strong>
					{batches.length > 0 && (
						<select
							className={styles.select}
							value={batch?.id || ""}
							onChange={(e) => setBatchId(e.target.value)}
						>
							{batches.map((b) => (
								<option key={b.id} value={b.id}>
									{b.title} ({b.decision})
								</option>
							))}
						</select>
					)}
				</div>
				<div className={styles.row}>
					<button
						type="button"
						className={pinMode ? styles.activeBtn : styles.btn}
						onClick={() => setPinMode((p) => !p)}
						title="Toggle click-to-pin visual comments on sketches"
					>
						📍 {pinMode ? "Pinning ON" : "Pin"}
					</button>
					<button
						type="button"
						className={styles.btn}
						onClick={() => setViewportMode((m) => (m === "desktop" ? "mobile" : "desktop"))}
					>
						{viewportMode === "desktop" ? "🖥 Desktop" : "📱 Mobile"}
					</button>
					<button type="button" className={styles.btn} onClick={() => setShowPortForm((s) => !s)}>
						🟢 Live Port
					</button>
					<button type="button" className={styles.btn} onClick={loadSampleBatch}>
						+ Sample
					</button>
				</div>
			</header>

			{showPortForm && (
				<div className={styles.toast}>
					<input
						className={styles.input}
						placeholder="Localhost port(s), e.g. 3838 or 5173, 5174 (Shiny / Vite / Quarto)…"
						value={portDraft}
						onChange={(e) => setPortDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") createLivePortBatch();
							if (e.key === "Escape") setShowPortForm(false);
						}}
					/>
					<button type="button" className={styles.primaryBtn} onClick={createLivePortBatch}>
						Open Live
					</button>
				</div>
			)}

			{toast && (
				<div className={styles.toast}>
					<span>{toast}</span>
					<button type="button" className={styles.ghostBtn} onClick={() => setToast(null)}>
						✕
					</button>
				</div>
			)}

			<main className={styles.body}>
				{!batch ? (
					<div className={styles.empty}>
						<h3>Pick UI sketches before your agent builds them</h3>
						<p className={styles.muted}>
							Ask your agent to call <code>tastefull.present_batch</code> — or click <strong>+ Sample</strong> above to try it now.
						</p>
					</div>
				) : (
					<>
						<div className={styles.batchHead}>
							<h3>{batch.title}</h3>
							{batch.prompt && <p className={styles.muted}>{batch.prompt}</p>}
						</div>

						{batch.items.map((item) => (
							<section key={item.id} className={styles.section}>
								<div className={styles.secHead}>
									<strong>{item.title}</strong>
									{item.description && <span className={styles.muted}>{item.description}</span>}
								</div>

								{item.kind === "sketch" && (
									<div className={styles.sketchGrid}>
										{((item.options ?? []) as SketchOption[]).map((opt) => {
											const picked = response.picks[item.id] === opt.id;
											const pinKey = `${item.id}:${opt.id}`;
											const pins = response.pins[pinKey] ?? [];
											const isAddingPin = pendingPin?.key === pinKey;
											return (
												<div key={opt.id} className={picked ? styles.cardPicked : styles.card}>
													<div className={styles.cardBar}>
														<span>
															{opt.label}
															{typeof opt.port === "number" ? ` · 🟢 :${opt.port}` : ""}
														</span>
														<div className={styles.row}>
															{typeof opt.port === "number" && (
																<button
																	type="button"
																	className={styles.btn}
																	title={`Reload localhost:${opt.port}`}
																	onClick={() =>
																		setReloadTicks((t) => ({ ...t, [pinKey]: (t[pinKey] ?? 0) + 1 }))
																	}
																>
																	↻
																</button>
															)}
															<button
																type="button"
																className={picked ? styles.primaryBtn : styles.btn}
																onClick={() =>
																	setResponse((r) => ({ ...r, picks: { ...r.picks, [item.id]: opt.id } }))
																}
															>
																{picked ? "✓ Picked" : "Pick"}
															</button>
														</div>
													</div>
													<div
														className={viewportMode === "mobile" ? styles.frameMobile : styles.frameDesktop}
													>
														<SketchFrame
															batchId={batch.id}
															itemId={item.id}
															opt={opt}
															version={batch.updatedAt}
															reloadTick={reloadTicks[pinKey] ?? 0}
															portToken={portToken}
														/>
														{pinMode && (
															<div
																className={styles.pinOverlay}
																onClick={(e) => {
																	const rect = e.currentTarget.getBoundingClientRect();
																	const x = Math.round(((e.clientX - rect.left) / rect.width) * 100);
																	const y = Math.round(((e.clientY - rect.top) / rect.height) * 100);
																	setPendingPin({ key: pinKey, x, y });
																	setPinText("");
																}}
																title="Click anywhere on sketch to drop a visual comment pin"
															/>
														)}
														{pins.map((p, pi) => (
															<span
																key={pi}
																className={styles.pinDot}
																style={{ left: `${p.x}%`, top: `${p.y}%` }}
																title={`#${pi + 1} (${describeRegion(p.x, p.y)}): ${p.text}`}
															>
																{pi + 1}
															</span>
														))}
													</div>
													{isAddingPin && (
														<div className={styles.pinComposer}>
															<input
																className={styles.input}
																placeholder={`Pin at ${describeRegion(pendingPin.x, pendingPin.y)} (Enter to add)…`}
																value={pinText}
																onChange={(e) => setPinText(e.target.value)}
																onKeyDown={(e) => {
																	if (e.key === "Enter" && pinText.trim()) {
																		setResponse((r) => ({
																			...r,
																			pins: {
																				...r.pins,
																				[pinKey]: [...(r.pins[pinKey] ?? []), { x: pendingPin.x, y: pendingPin.y, text: pinText.trim() }],
																			},
																		}));
																		setPendingPin(null);
																		setPinText("");
																	} else if (e.key === "Escape") {
																		setPendingPin(null);
																	}
																}}
															/>
														</div>
													)}
													{pins.length > 0 && (
														<div className={styles.pinChips}>
															{pins.map((p, pi) => (
																<span key={pi} className={styles.pinChip}>
																	<strong>#{pi + 1}</strong> {p.text}
																</span>
															))}
														</div>
													)}
												</div>
											);
										})}
									</div>
								)}

								{item.kind === "copy" && (
									<div className={styles.copyGrid}>
										{((item.options ?? []) as CopyOption[]).map((opt) => {
											const picked = response.picks[item.id] === opt.id;
											const editKey = `${item.id}:${opt.id}`;
											const val = response.editedCopy[editKey] ?? opt.text;
											return (
												<div key={opt.id} className={picked ? styles.cardPicked : styles.card}>
													<div className={styles.cardBar}>
														<span>{opt.label}</span>
														<button
															type="button"
															className={picked ? styles.primaryBtn : styles.btn}
															onClick={() =>
																setResponse((r) => ({ ...r, picks: { ...r.picks, [item.id]: opt.id } }))
															}
														>
															{picked ? "✓ Picked" : "Pick"}
														</button>
													</div>
													<textarea
														className={styles.copyArea}
														rows={3}
														value={val}
														onChange={(e) =>
															setResponse((r) => ({
																...r,
																editedCopy: { ...r.editedCopy, [editKey]: e.target.value },
															}))
														}
													/>
												</div>
											);
										})}
									</div>
								)}

								{item.kind === "question" && (
									<div className={styles.questionBox}>
										{item.scale ? (
											<div className={styles.scaleRow}>
												<span className={styles.muted}>{item.scale.lowLabel || item.scale.min}</span>
												{Array.from(
													{ length: item.scale.max - item.scale.min + 1 },
													(_, i) => item.scale!.min + i,
												).map((n) => (
													<button
														key={n}
														type="button"
														className={response.answers[item.id] === n ? styles.primaryBtn : styles.btn}
														onClick={() =>
															setResponse((r) => ({ ...r, answers: { ...r.answers, [item.id]: n } }))
														}
													>
														{n}
													</button>
												))}
												<span className={styles.muted}>{item.scale.highLabel || item.scale.max}</span>
											</div>
										) : (
											<div className={styles.row}>
												{((item.options ?? []) as QuestionOption[]).map((opt) => (
													<button
														key={opt.id}
														type="button"
														className={response.answers[item.id] === opt.id ? styles.primaryBtn : styles.btn}
														onClick={() =>
															setResponse((r) => ({ ...r, answers: { ...r.answers, [item.id]: opt.id } }))
														}
													>
														{opt.label}
													</button>
												))}
											</div>
										)}
									</div>
								)}

								{item.kind !== "sketch" &&
									item.kind !== "copy" &&
									item.kind !== "question" &&
									customCardRenderers.get(item.kind)?.render({
										batchId: batch.id,
										item,
										response,
										setPick: (itemId, optionId) =>
											setResponse((r) => ({ ...r, picks: { ...r.picks, [itemId]: optionId } })),
										setAnswer: (itemId, value) =>
											setResponse((r) => ({ ...r, answers: { ...r.answers, [itemId]: value } })),
									})}
							</section>
						))}

						<footer className={styles.footer}>
							<input
								className={styles.input}
								placeholder="Optional note for the agent…"
								value={response.note}
								onChange={(e) => setResponse((r) => ({ ...r, note: e.target.value }))}
							/>
							<div className={styles.row}>
								<button
									type="button"
									className={styles.btn}
									disabled={sending}
									onClick={() => submitDecision("iterate")}
								>
									Send Feedback →
								</button>
								<button
									type="button"
									className={styles.buildBtn}
									disabled={sending}
									onClick={() => submitDecision("build")}
								>
									Build this 🚀
								</button>
							</div>
						</footer>
					</>
				)}
			</main>
		</div>
	);
}
