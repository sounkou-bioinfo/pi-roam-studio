import { agentTool, defineFacet, lastName, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { AppsIcon, plugin, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import {
	type ItemCall,
	PathChip,
	SessionParts,
	type SidePartProps,
	sidePart,
	toolCard,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useMemo, useRef, useState } from "react";
import { IgvService, IgvToolsKind } from "./contract.ts";
import { igvPlugin } from "./plugin.ts";

const messages = igvPlugin.messages({
	en: {
		title: "IGV Browser",
		snapRunning: "Capturing IGV.js pileup snapshot",
		snapDone: "Captured IGV.js pileup snapshot",
	},
});

const paneToken = plugin(igvPlugin.name).sidePart<string | undefined>("pane");
const NO_PARAMS = {};
const NO_READ = [] as const;

interface IgvTrackSpec {
	name: string;
	url: string;
	indexURL?: string;
}

interface IgvBrowserState {
	genome: string;
	locus: string;
	tracks: IgvTrackSpec[];
	rev: string;
	token?: string;
	snapshotReqId?: string;
}

function extractSnapshotPath(call: ItemCall): string | null {
	const subj = call.subject as Record<string, unknown> | undefined;
	if (subj && typeof subj.path === "string" && subj.path.trim()) return subj.path.trim();
	if (typeof call.output === "string" && call.output.trim()) {
		try {
			const parsed = JSON.parse(call.output) as Record<string, unknown>;
			if (typeof parsed.path === "string" && parsed.path.trim()) return parsed.path.trim();
		} catch {
			const m = call.output.match(/\/[^\s"'`<>|)]+\.png/i);
			if (m) return m[0];
		}
	}
	return null;
}

function IgvSnapshotCard({ call }: { readonly call: ItemCall }) {
	const path = extractSnapshotPath(call);
	if (!path) return null;
	const file = lastName(path);
	const src = `/x/${igvPlugin.name}/image/${encodeURIComponent(file)}`;
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
			<a href={src} target="_blank" rel="noopener noreferrer" title="Open full-size IGV snapshot">
				<img
					src={src}
					alt={file}
					style={{
						display: "block",
						maxWidth: "min(100%, 560px)",
						borderRadius: 8,
						border: "1px solid rgba(148, 163, 184, 0.3)",
						background: "#ffffff",
					}}
				/>
			</a>
			<div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12 }}>
				<PathChip label={file} path={path} />
				<a href={src} target="_blank" rel="noopener noreferrer" style={{ opacity: 0.75, textDecoration: "none" }}>
					Open full size ↗
				</a>
			</div>
		</div>
	);
}

function IgvSidePane({ session, conversation }: SidePartProps<string | undefined>) {
	const hold = useHeld(IgvService, NO_PARAMS, NO_READ);
	const service = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(service);

	const convParams = useMemo(
		() => (session && conversation ? { session, conversation } : undefined),
		[session, conversation],
	);
	const feed = useHeld(AgentConversation, convParams, NO_READ);
	const chatSender = feed.kind === "ready" ? feed.held : undefined;
	const chatSubmit = useAction(chatSender);

	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const lastRevRef = useRef<string>("");
	const lastSnapReqRef = useRef<string>("");
	const [igvState, setIgvState] = useState<IgvBrowserState | null>(null);
	const [locusDraft, setLocusDraft] = useState("");
	const [iframeReady, setIframeReady] = useState(false);

	useEffect(() => {
		if (!service) return;
		let cancelled = false;
		const sync = async () => {
			if (document.hidden) return;
			const res = await action.overlap((ctx) => service.plain.getState({}, ctx));
			if (cancelled || res.kind !== "done") return;
			const parsed = JSON.parse(res.value.reply) as IgvBrowserState;
			if (parsed.rev !== lastRevRef.current) {
				lastRevRef.current = parsed.rev;
				setIgvState(parsed);
				setLocusDraft(parsed.locus);
				if (iframeRef.current?.contentWindow) {
					iframeRef.current.contentWindow.postMessage({ type: "igv:sync", state: parsed }, "*");
				}
			}
			if (parsed.snapshotReqId && parsed.snapshotReqId !== lastSnapReqRef.current && iframeRef.current?.contentWindow) {
				lastSnapReqRef.current = parsed.snapshotReqId;
				iframeRef.current.contentWindow.postMessage(
					{ type: "igv:snapshot", reqId: parsed.snapshotReqId },
					"*",
				);
			}
		};
		void sync();
		const id = window.setInterval(() => void sync(), 1000);
		return () => {
			cancelled = true;
			window.clearInterval(id);
		};
	}, [service]);

	useEffect(() => {
		if (iframeReady && igvState && iframeRef.current?.contentWindow) {
			iframeRef.current.contentWindow.postMessage({ type: "igv:sync", state: igvState }, "*");
			if (igvState.snapshotReqId && igvState.snapshotReqId !== lastSnapReqRef.current) {
				lastSnapReqRef.current = igvState.snapshotReqId;
				iframeRef.current.contentWindow.postMessage(
					{ type: "igv:snapshot", reqId: igvState.snapshotReqId },
					"*",
				);
			}
		}
	}, [iframeReady]);

	useEffect(() => {
		const onMsg = (ev: MessageEvent) => {
			const msg = ev.data;
			if (!msg || typeof msg !== "object") return;
			if (msg.type === "igv:ready") {
				setIframeReady(true);
			} else if (msg.type === "igv:locus" && typeof msg.locus === "string") {
				setLocusDraft(msg.locus);
				if (service) {
					void action.overlap((ctx) => service.plain.updateLocus({ locus: msg.locus }, ctx));
				}
			}
		};
		window.addEventListener("message", onMsg);
		return () => window.removeEventListener("message", onMsg);
	}, [service]);

	const runDispatch = async (act: string, args: Record<string, unknown>) => {
		if (!service) return;
		await action.overlap((ctx) => service.plain.dispatch({ action: act, args: JSON.stringify(args) }, ctx));
	};

	const sendLocusToAgent = async () => {
		if (!chatSender || !igvState) return;
		const trackList = igvState.tracks.map((t) => `- ${t.name} (${t.url})`).join("\n");
		const text = `[IGV Genome Browser · ${igvState.genome} @ ${locusDraft || igvState.locus}]\nLoaded tracks:\n${trackList || "(reference only)"}\n\nTake a snapshot (igv_snapshot) and visually inspect the pileup at this locus.`;
		await chatSubmit.overlap((ctx) => chatSender.plain.submit({ id: uuidv7(), text }, ctx));
	};

	const viewUrl = igvState?.token
		? `/x/${igvPlugin.name}/view?_t=${encodeURIComponent(igvState.token)}`
		: "";

	return (
		<div style={{ display: "flex", flexDirection: "column", height: "100%", width: "100%" }}>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 6,
					padding: "8px 10px",
					borderBottom: "1px solid color-mix(in srgb, currentColor 14%, transparent)",
					flexWrap: "wrap",
				}}
			>
				<strong style={{ fontSize: 13 }}>IGV.js</strong>
				<span style={{ fontSize: 11, opacity: 0.7 }}>{igvState?.genome ?? "hg19"}</span>
				<input
					value={locusDraft}
					onChange={(e) => setLocusDraft(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && locusDraft.trim()) {
							void runDispatch("igv_goto", { locus: locusDraft.trim() });
						}
					}}
					placeholder="Gene or chr:start-end…"
					style={{
						flex: 1,
						minWidth: 140,
						padding: "4px 8px",
						borderRadius: 6,
						border: "1px solid color-mix(in srgb, currentColor 24%, transparent)",
						background: "color-mix(in srgb, currentColor 5%, transparent)",
						color: "inherit",
						fontFamily: "monospace",
						fontSize: 12,
					}}
				/>
				<button
					type="button"
					onClick={() => locusDraft.trim() && void runDispatch("igv_goto", { locus: locusDraft.trim() })}
					style={{ padding: "4px 8px", borderRadius: 6, cursor: "pointer", fontSize: 12 }}
				>
					Go
				</button>
				<button
					type="button"
					onClick={() => void runDispatch("igv_open", { preset: "1000g-tp53" })}
					style={{ padding: "4px 8px", borderRadius: 6, cursor: "pointer", fontSize: 12 }}
					title="Load 1000 Genomes HG00096 BAM at TP53"
				>
					TP53
				</button>
				<button
					type="button"
					onClick={() => void runDispatch("igv_open", { preset: "1000g-brca1" })}
					style={{ padding: "4px 8px", borderRadius: 6, cursor: "pointer", fontSize: 12 }}
					title="Load 1000 Genomes HG00096 BAM at BRCA1"
				>
					BRCA1
				</button>
				{chatSender ? (
					<button
						type="button"
						onClick={() => void sendLocusToAgent()}
						style={{ padding: "4px 8px", borderRadius: 6, cursor: "pointer", fontSize: 12 }}
						title="Ask Pi to take a visual snapshot and inspect this locus"
					>
						Ask Pi →
					</button>
				) : null}
				{viewUrl ? (
					<a
						href={viewUrl}
						target="_blank"
						rel="noopener noreferrer"
						style={{ padding: "4px 8px", borderRadius: 6, textDecoration: "none", fontSize: 12, color: "inherit" }}
						title="Open IGV.js in a new browser tab"
					>
						↗
					</a>
				) : null}
			</div>
			{viewUrl ? (
				<iframe
					ref={iframeRef}
					title="IGV.js Genome Browser"
					src={viewUrl}
					style={{
						flex: 1,
						width: "100%",
						minHeight: "calc(100vh - 120px)",
						height: "100%",
						border: "none",
						background: "#ffffff",
					}}
				/>
			) : (
				<div style={{ padding: 16, fontSize: 13, opacity: 0.7 }}>Connecting to IGV.js…</div>
			)}
		</div>
	);
}

export default defineFacet((_host, self) => {
	self.contribute(SessionParts, [
		sidePart({
			token: paneToken,
			title: messages.message("title"),
			icon: AppsIcon,
			component: IgvSidePane,
			keepMounted: true,
			route: {
				parse: (segments) => segments[0] || undefined,
				format: (value) => (value ? [value] : []),
			},
		}),
	]);
	toolCard(self, agentTool(IgvToolsKind.name, "igv_snapshot"), {
		running: () => ({ kind: "tool", verb: messages.message("snapRunning") }),
		describe: () => ({ kind: "tool", verb: messages.message("snapDone") }),
		standalone: true,
		item: IgvSnapshotCard,
	});
	self.contribute(Translations, messages.translations);
});
