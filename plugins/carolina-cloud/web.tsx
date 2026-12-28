import { Button, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, type Static } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	KeyIcon,
	type RequestFormProps,
	requestForm,
	useAction,
	useHeld,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import {
	CarolinaApproveRequest,
	CarolinaCloud,
	CarolinaSetupRequest,
} from "./contract.ts";

const NO_PARAMS = {};
const NO_READ: readonly never[] = [];

type SetupProps = RequestFormProps<
	Static<typeof CarolinaSetupRequest.input>,
	Static<typeof CarolinaSetupRequest.answer>
>;

type ApproveProps = RequestFormProps<
	Static<typeof CarolinaApproveRequest.input>,
	Static<typeof CarolinaApproveRequest.answer>
>;

function SetupDescription({ input }: Pick<SetupProps, "input">) {
	return `Connect Carolina Cloud — ${input.reason}`;
}

function ApproveDescription({ input }: Pick<ApproveProps, "input">) {
	const tag =
		input.severity === "destructive"
			? "[DESTRUCTIVE]"
			: input.severity === "billable"
				? "[BILLABLE]"
				: "[CONFIRM]";
	return `${tag} ${input.action}: ${input.summary}`;
}

function CarolinaSetupForm(form: SetupProps) {
	const held = useHeld(CarolinaCloud, NO_PARAMS, NO_READ);
	const service = held.kind === "ready" ? held.held : undefined;
	const action = useAction(service);
	const [apiKey, setApiKey] = useState("");
	const [showKey, setShowKey] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	if (!form.canAnswer && !form.refreshing) return null;

	const handleSave = async () => {
		if (!service || !apiKey.trim()) return;
		setBusy(true);
		setError(null);
		try {
			const call = await action.overlap((ctx) =>
				service.plain.saveApiKey({ apiKey: apiKey.trim() }, ctx),
			);
			if (call.kind !== "done") {
				setError("Request cancelled or failed.");
				setBusy(false);
				return;
			}
			const res = call.value;
			if (!res.ok) {
				setError(res.error ?? "Failed to verify Carolina Cloud API key.");
				setBusy(false);
				return;
			}
			setApiKey("");
			await form.answer({ configured: true, account: res.account });
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div hidden={form.refreshing} inert={form.refreshing || form.pending || busy}>
			<Stack align="stretch" gap="small">
				<Text>
					Paste your Carolina Cloud API key from{" "}
					<a href={form.input.consoleUrl} rel="noreferrer" target="_blank">
						console.carolinacloud.io
					</a>
					. It is verified live against <code>/api/whoami/</code> and saved server-side with{" "}
					<code>0600</code> permissions (never exposed to the LLM).
				</Text>
				<div style={{ display: "flex", gap: 6, alignItems: "center" }}>
					<input
						type={showKey ? "text" : "password"}
						placeholder="cc_live_... (Bearer API key)"
						value={apiKey}
						onChange={(e) => setApiKey(e.target.value)}
						style={{
							flex: 1,
							padding: "8px 10px",
							borderRadius: 6,
							border: "1px solid color-mix(in srgb, currentColor 28%, transparent)",
							background: "color-mix(in srgb, currentColor 5%, transparent)",
							color: "inherit",
							fontFamily: "monospace",
							fontSize: 13,
						}}
					/>
					<Button
						disabled={form.pending || busy}
						hierarchy="tertiary"
						onClick={() => setShowKey((v) => !v)}
					>
						{showKey ? "Hide" : "Show"}
					</Button>
				</div>
				{error ? <ErrorLine text={error} /> : null}
				<Stack align="end">
					<Stack align="center" direction="row" gap="small" wrap="wrap">
						<Button disabled={form.pending || busy} hierarchy="tertiary" onClick={() => void form.decline()}>
							Decline
						</Button>
						<Button
							disabled={!service || !apiKey.trim() || form.pending || busy}
							pending={busy}
							onClick={() => void handleSave()}
						>
							Verify &amp; Save Key
						</Button>
					</Stack>
				</Stack>
			</Stack>
		</div>
	);
}

function CarolinaApproveForm(form: ApproveProps) {
	const held = useHeld(CarolinaCloud, NO_PARAMS, NO_READ);
	const service = held.kind === "ready" ? held.held : undefined;
	const actionRunner = useAction(service);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	if (!form.canAnswer && !form.refreshing) return null;

	const { action, severity, summary, target, payload } = form.input;
	const badgeBg =
		severity === "destructive"
			? "#991b1b"
			: severity === "billable"
				? "#92400e"
				: "#1e3a8a";

	let prettyPayload = payload;
	try {
		prettyPayload = JSON.stringify(JSON.parse(payload), null, 2);
	} catch {
		// keep raw
	}

	const handleApprove = async () => {
		if (!service) return;
		setBusy(true);
		setError(null);
		try {
			const call = await actionRunner.overlap((ctx) =>
				service.plain.executeApproved({ action, target, payload }, ctx),
			);
			if (call.kind !== "done") {
				setError("Request cancelled or failed.");
				setBusy(false);
				return;
			}
			const res = call.value;
			await form.answer({ approved: true, ok: res.ok, reply: res.reply });
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div hidden={form.refreshing} inert={form.refreshing || form.pending || busy}>
			<Stack align="stretch" gap="small">
				<div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
					<span
						style={{
							background: badgeBg,
							color: "#fff",
							fontSize: 11,
							fontWeight: 700,
							padding: "2px 8px",
							borderRadius: 999,
							letterSpacing: "0.04em",
							textTransform: "uppercase",
						}}
					>
						{severity}
					</span>
					<code style={{ fontSize: 12 }}>{action}</code>
					{target ? <code style={{ fontSize: 12, opacity: 0.85 }}>target={target}</code> : null}
				</div>
				<Text>{summary}</Text>
				{prettyPayload && prettyPayload !== "{}" ? (
					<pre
						style={{
							margin: 0,
							padding: "8px 10px",
							borderRadius: 6,
							background: "color-mix(in srgb, currentColor 6%, transparent)",
							border: "1px solid color-mix(in srgb, currentColor 20%, transparent)",
							color: "inherit",
							fontSize: 12,
							overflowX: "auto",
							maxHeight: 200,
						}}
					>
						{prettyPayload}
					</pre>
				) : null}
				{error ? <ErrorLine text={error} /> : null}
				<Stack align="end">
					<Stack align="center" direction="row" gap="small" wrap="wrap">
						<Button disabled={form.pending || busy} hierarchy="tertiary" onClick={() => void form.decline()}>
							Decline
						</Button>
						<Button
							disabled={!service || form.pending || busy}
							pending={busy}
							onClick={() => void handleApprove()}
						>
							{severity === "destructive" ? "Approve Destructive Action" : "Approve & Execute"}
						</Button>
					</Stack>
				</Stack>
			</Stack>
		</div>
	);
}

export default defineFacet((_host, self) => {
	requestForm(self, CarolinaSetupRequest, CarolinaSetupForm, {
		title: "Connect Carolina Cloud",
		icon: KeyIcon,
		description: SetupDescription,
		keepDraft: true,
	});
	requestForm(self, CarolinaApproveRequest, CarolinaApproveForm, {
		title: "Approve Carolina Cloud Action",
		icon: KeyIcon,
		description: ApproveDescription,
		keepDraft: true,
	});
});
