import { allow, defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { serveRequestTypes } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import {
	ccFetch,
	clearConfig,
	executeGuardedAction,
	executeReadAction,
	loadConfig,
	saveConfig,
} from "./api.ts";
import {
	CAROLINA_SWITCHES,
	CarolinaApproveRequest,
	CarolinaCloud,
	CarolinaSetupRequest,
	CarolinaToolsKind,
} from "./contract.ts";
import { carolinaPlugin } from "./plugin.ts";

const switches = carolinaPlugin.thingValue(
	CarolinaToolsKind,
	"switches",
	switchesValue(CAROLINA_SWITCHES),
);

export default defineFacet((host, self) => {
	serveToolSwitches(host, CarolinaToolsKind, CAROLINA_SWITCHES, switches);
	serveRequestTypes(self, [CarolinaSetupRequest, CarolinaApproveRequest]);

	host.serve(
		CarolinaCloud,
		(_params, objSelf) => {
			const configured = objSelf.state("configured", loadConfig().apiKey !== null);

			return {
				configured,
				status: async () => {
					const cfg = loadConfig();
					configured.set(cfg.apiKey !== null);
					if (!cfg.apiKey) {
						return { configured: false, source: cfg.source, baseUrl: cfg.baseUrl };
					}
					const me = await ccFetch("GET", "/api/whoami/");
					const d = (me.data ?? {}) as Record<string, unknown>;
					return {
						configured: true,
						source: cfg.source,
						baseUrl: cfg.baseUrl,
						account:
							typeof d.email === "string"
								? d.email
								: typeof d.username === "string"
									? d.username
									: undefined,
						org: typeof d.organization === "string" ? d.organization : undefined,
					};
				},
				saveApiKey: async ({ apiKey, baseUrl }) => {
					const trimmed = apiKey.trim();
					if (!trimmed) {
						return { ok: false, error: "API key cannot be empty." };
					}
					const verify = await ccFetch("GET", "/api/whoami/", { apiKey: trimmed, baseUrl });
					if (!verify.ok) {
						return {
							ok: false,
							error: `Carolina Cloud rejected the API key (HTTP ${verify.status}).`,
						};
					}
					saveConfig(trimmed, baseUrl);
					configured.set(true);
					const d = (verify.data ?? {}) as Record<string, unknown>;
					return {
						ok: true,
						account:
							typeof d.email === "string"
								? d.email
								: typeof d.username === "string"
									? d.username
									: "verified",
						org: typeof d.organization === "string" ? d.organization : undefined,
					};
				},
				clearApiKey: async () => {
					clearConfig();
					configured.set(loadConfig().apiKey !== null);
					return { ok: true };
				},
				readCall: async ({ action, args }) => {
					let parsed: Record<string, unknown> = {};
					try {
						parsed = args ? (JSON.parse(args) as Record<string, unknown>) : {};
					} catch {
						parsed = {};
					}
					const res = await executeReadAction(action, parsed);
					return {
						ok: res.ok,
						needsSetup: res.needsSetup,
						reply: JSON.stringify(res.data),
					};
				},
				executeApproved: async ({ action, target, payload }) => {
					let parsed: Record<string, unknown> = {};
					try {
						parsed = payload ? (JSON.parse(payload) as Record<string, unknown>) : {};
					} catch {
						parsed = {};
					}
					const res = await executeGuardedAction(action, target, parsed);
					return {
						ok: res.ok,
						reply: JSON.stringify({ status: res.status, data: res.data }),
					};
				},
			};
		},
		{ admit: (_params, _principal, s) => s.derive([], () => allow({})) },
	);
});
