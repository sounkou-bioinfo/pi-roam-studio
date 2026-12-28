import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { GuardedAction } from "./contract.ts";

export const DEFAULT_BASE_URL = "https://api.carolinacloud.io";
export const CONSOLE_URL = "https://console.carolinacloud.io/";

interface StoredConfig {
	apiKey: string;
	baseUrl?: string;
}

function configPath(): string {
	const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
	return join(xdg, "pi", "carolina-cloud.json");
}

export function loadConfig(): { apiKey: string | null; baseUrl: string; source: string } {
	const envKey = process.env.CAROLINA_CLOUD_API_KEY?.trim();
	const p = configPath();
	if (existsSync(p)) {
		try {
			const parsed = JSON.parse(readFileSync(p, "utf8")) as Partial<StoredConfig>;
			if (parsed.apiKey && parsed.apiKey.trim()) {
				return {
					apiKey: parsed.apiKey.trim(),
					baseUrl: (parsed.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, ""),
					source: "config-file",
				};
			}
		} catch {
			// Fall through to env
		}
	}
	if (envKey) {
		return {
			apiKey: envKey,
			baseUrl: (process.env.CAROLINA_CLOUD_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ""),
			source: "env",
		};
	}
	return { apiKey: null, baseUrl: DEFAULT_BASE_URL, source: "none" };
}

export function saveConfig(apiKey: string, baseUrl?: string): void {
	const p = configPath();
	mkdirSync(dirname(p), { recursive: true });
	const data: StoredConfig = {
		apiKey: apiKey.trim(),
		baseUrl: (baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, ""),
	};
	writeFileSync(p, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
	try {
		chmodSync(p, 0o600);
	} catch {
		// ignore on non-POSIX
	}
}

export function clearConfig(): void {
	const p = configPath();
	if (existsSync(p)) unlinkSync(p);
}

export async function ccFetch(
	method: "GET" | "POST" | "PATCH" | "DELETE",
	path: string,
	options?: { apiKey?: string; baseUrl?: string; body?: unknown },
): Promise<{ status: number; ok: boolean; data: unknown }> {
	const cfg = loadConfig();
	const key = options?.apiKey ?? cfg.apiKey;
	if (!key) {
		return { status: 401, ok: false, data: { error: "Carolina Cloud API key is not configured." } };
	}
	const base = (options?.baseUrl || cfg.baseUrl).replace(/\/+$/, "");
	const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
	const headers: Record<string, string> = {
		Authorization: `Bearer ${key}`,
		Accept: "application/json",
	};
	let body: string | undefined;
	if (options?.body !== undefined && method !== "GET") {
		headers["Content-Type"] = "application/json";
		body = JSON.stringify(options.body);
	}
	const res = await fetch(url, {
		method,
		headers,
		body,
		signal: AbortSignal.timeout(25_000),
	});
	const text = await res.text();
	let data: unknown = text;
	try {
		data = text ? JSON.parse(text) : { status: res.status };
	} catch {
		data = { raw: text };
	}
	return { status: res.status, ok: res.ok, data };
}

export async function executeReadAction(
	action: string,
	args: Record<string, unknown>,
): Promise<{ ok: boolean; data: unknown; needsSetup?: boolean }> {
	const cfg = loadConfig();
	if (!cfg.apiKey) {
		return {
			ok: false,
			needsSetup: true,
			data: {
				error: "Carolina Cloud API key is not configured. Call `carolina_request_setup` to open the setup dialogue for the user.",
			},
		};
	}

	switch (action) {
		case "carolina_whoami": {
			const [me, limits, org] = await Promise.all([
				ccFetch("GET", "/api/whoami/"),
				ccFetch("GET", "/api/limits/"),
				ccFetch("GET", "/api/org/"),
			]);
			return {
				ok: me.ok,
				data: { whoami: me.data, limits: limits.data, org: org.data },
			};
		}
		case "carolina_list_instances": {
			const res = await ccFetch("GET", "/api/instance/");
			return { ok: res.ok, data: res.data };
		}
		case "carolina_get_instance": {
			const uuid = String(args.uuid ?? "").trim();
			if (!uuid) return { ok: false, data: { error: "uuid is required" } };
			const res = await ccFetch("GET", `/api/instance/${encodeURIComponent(uuid)}/`);
			return { ok: res.ok, data: res.data };
		}
		case "carolina_instance_stats": {
			const uuid = String(args.uuid ?? "").trim();
			if (!uuid) return { ok: false, data: { error: "uuid is required" } };
			const res = await ccFetch("GET", `/api/instance/${encodeURIComponent(uuid)}/stats/`);
			return { ok: res.ok, data: res.data };
		}
		case "carolina_list_pipelines": {
			const res = await ccFetch("GET", "/api/pipeline-run/");
			return { ok: res.ok, data: res.data };
		}
		case "carolina_get_pipeline": {
			const id = String(args.id ?? "").trim();
			if (!id) return { ok: false, data: { error: "id is required" } };
			const view = String(args.view ?? "summary");
			const suffix =
				view === "console"
					? "/console/"
					: view === "tasks"
						? "/tasks/"
						: view === "debug-log"
							? "/debug-log/"
							: view === "resource-report"
								? "/resource-report/"
								: "/";
			const res = await ccFetch("GET", `/api/pipeline-run/${encodeURIComponent(id)}${suffix}`);
			return { ok: res.ok, data: res.data };
		}
		case "carolina_list_buckets": {
			const res = await ccFetch("GET", "/api/buckets/");
			return { ok: res.ok, data: res.data };
		}
		case "carolina_list_projects": {
			const res = await ccFetch("GET", "/api/projects/");
			return { ok: res.ok, data: res.data };
		}
		case "carolina_project_spend": {
			const id = String(args.id ?? "").trim();
			if (!id) return { ok: false, data: { error: "id is required" } };
			const res = await ccFetch("GET", `/api/projects/${encodeURIComponent(id)}/spend/`);
			return { ok: res.ok, data: res.data };
		}
		default:
			return { ok: false, data: { error: `Unknown read action: ${action}` } };
	}
}

export async function executeGuardedAction(
	action: GuardedAction,
	target: string | undefined,
	payload: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; data: unknown }> {
	const enc = (v?: string) => encodeURIComponent((v ?? "").trim());
	switch (action) {
		case "create_instance":
			return ccFetch("POST", "/api/instance/", { body: payload });
		case "update_instance":
			return ccFetch("PATCH", `/api/instance/${enc(target)}/`, { body: payload });
		case "stop_instance":
			return ccFetch("POST", `/api/instance/${enc(target)}/stop/`, { body: payload });
		case "restart_instance":
			return ccFetch("POST", `/api/instance/${enc(target)}/restart/`, { body: payload });
		case "delete_instance":
			return ccFetch("DELETE", `/api/instance/${enc(target)}/`);
		case "clone_instance":
			return ccFetch("POST", `/api/instance/${enc(target)}/clone/`, { body: payload });
		case "restore_instance":
			return ccFetch("POST", `/api/instance/${enc(target)}/restore/`, { body: payload });
		case "add_port":
			return ccFetch("POST", `/api/instance/${enc(target)}/add-port/`, { body: payload });
		case "remove_port":
			return ccFetch("POST", `/api/instance/${enc(target)}/remove-port/`, { body: payload });
		case "launch_pipeline":
			return ccFetch("POST", "/api/pipeline-launch/", { body: payload });
		case "cancel_pipeline":
			return ccFetch("DELETE", `/api/pipeline-run/${enc(target)}/`);
		case "share_pipeline":
			return ccFetch("POST", `/api/pipeline-run/${enc(target)}/share/`, { body: payload });
		case "unshare_pipeline":
			return ccFetch("DELETE", `/api/pipeline-run/${enc(target)}/share/`);
		case "create_bucket":
			return ccFetch("POST", "/api/buckets/", { body: payload });
		case "delete_bucket":
			return ccFetch("DELETE", `/api/buckets/${enc(target)}/`);
		case "get_bucket_keys":
			return ccFetch("GET", `/api/buckets/${enc(target)}/keys/`);
		case "create_project":
			return ccFetch("POST", "/api/projects/", { body: payload });
		case "archive_project":
			return ccFetch("POST", `/api/projects/${enc(target)}/archive/`, { body: payload });
	}
}
