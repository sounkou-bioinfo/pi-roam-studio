import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const ADC_PATH =
	process.env.GOOGLE_APPLICATION_CREDENTIALS ||
	join(homedir(), ".config", "gcloud", "application_default_credentials.json");

interface AdcFile {
	client_id?: string;
	client_secret?: string;
	refresh_token?: string;
	token_uri?: string;
}

interface CachedToken {
	accessToken: string;
	expiresAt: number;
}

let tokenCache: CachedToken | null = null;

export function clearColabTokenCache(): void {
	tokenCache = null;
}

export async function getColabAccessToken(): Promise<string> {
	if (tokenCache && Date.now() < tokenCache.expiresAt - 60_000) {
		return tokenCache.accessToken;
	}
	const raw = await readFile(ADC_PATH, "utf8");
	const adc = JSON.parse(raw) as AdcFile;
	if (!adc.refresh_token || !adc.client_id) {
		throw new Error("Colab ADC credentials missing refresh_token or client_id");
	}
	const body = new URLSearchParams({
		grant_type: "refresh_token",
		client_id: adc.client_id,
		refresh_token: adc.refresh_token,
	});
	if (adc.client_secret) body.set("client_secret", adc.client_secret);

	const res = await fetch(adc.token_uri || "https://oauth2.googleapis.com/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body,
	});
	if (!res.ok) {
		throw new Error(`Google OAuth token refresh failed (${res.status}): ${await res.text()}`);
	}
	const data = (await res.json()) as { access_token: string; expires_in?: number };
	tokenCache = {
		accessToken: data.access_token,
		expiresAt: Date.now() + (data.expires_in ?? 3500) * 1000,
	};
	return data.access_token;
}

async function colabJson<T>(url: string, token: string): Promise<T> {
	const res = await fetch(url, {
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: "application/json",
			"X-Colab-Client-Agent": "vscode",
		},
	});
	if (!res.ok) {
		throw new Error(`Colab REST ${res.status} for ${url}`);
	}
	// Colab tunnel endpoints prepend Google's XSSI guard ")]}'\n"
	const text = (await res.text()).replace(/^\)\]\}'\s*\n?/, "");
	return JSON.parse(text) as T;
}

export interface DirectColabOverview {
	authenticated: boolean;
	email: string | null;
	usage: { balance: string | null; rate: string | null; assignments: string | null; raw: string } | null;
	sessions: Array<{ name: string; detail: string }>;
	error: string | null;
}

export async function fetchColabOverviewDirect(): Promise<DirectColabOverview> {
	let token: string;
	try {
		token = await getColabAccessToken();
	} catch {
		return { authenticated: false, email: null, usage: null, sessions: [], error: null };
	}

	let email: string | null = null;
	let usage: DirectColabOverview["usage"] = null;
	let sessions: Array<{ name: string; detail: string }> = [];
	let error: string | null = null;

	const [userRes, ccuRes, assignRes] = await Promise.allSettled([
		colabJson<{ email?: string }>("https://www.googleapis.com/oauth2/v2/userinfo", token),
		colabJson<{
			currentBalance?: number;
			consumptionRateHourly?: number;
			assignmentsCount?: number;
		}>("https://colab.research.google.com/tun/m/ccu-info?authuser=0", token),
		colabJson<{
			assignments?: Array<{
				endpoint?: string;
				accelerator?: string;
				variant?: string;
				machineShape?: string;
			}>;
		}>("https://colab.research.google.com/tun/m/assignments?authuser=0", token),
	]);

	if (userRes.status === "fulfilled") {
		email = userRes.value.email ?? null;
	}
	if (ccuRes.status === "fulfilled") {
		const c = ccuRes.value;
		const bal = typeof c.currentBalance === "number" ? `${c.currentBalance.toFixed(2)} compute units` : null;
		const rate = typeof c.consumptionRateHourly === "number" ? `${c.consumptionRateHourly.toFixed(2)}/hr` : "0.00/hr";
		const count = typeof c.assignmentsCount === "number" ? String(c.assignmentsCount) : "0";
		usage = {
			balance: bal,
			rate,
			assignments: count,
			raw: JSON.stringify(c),
		};
	} else {
		error = ccuRes.reason instanceof Error ? ccuRes.reason.message : String(ccuRes.reason);
	}
	if (assignRes.status === "fulfilled") {
		const list = Array.isArray(assignRes.value?.assignments) ? assignRes.value.assignments : [];
		sessions = list.map((a) => ({
			name: a.endpoint || "colab",
			detail: [a.accelerator, a.variant, a.machineShape].filter(Boolean).join(" · ") || "active",
		}));
	} else if (!error) {
		error = assignRes.reason instanceof Error ? assignRes.reason.message : String(assignRes.reason);
	}

	return { authenticated: true, email, usage, sessions, error };
}
