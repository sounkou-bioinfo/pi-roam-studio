import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pluginFile } from "@earendil-works/chord/plugins";
import {
	allow,
	arr,
	bool,
	defineFacet,
	EpochMs,
	epochNow,
	evolveTable,
	int,
	method,
	nullable,
	obj,
	queries,
	query,
	str,
	type TableItem,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { clearColabTokenCache, fetchColabOverviewDirect } from "./colab-api.ts";
import {
	type QuartoEngineContribution,
	QuartoEngines,
	WORKBENCH_SWITCHES,
	Workbench,
	WorkbenchToolsKind,
} from "./contract.ts";
import { runDuckDBSql, runGgsqlWasm } from "./native-engines.ts";
import { workbenchPlugin } from "./plugin.ts";

const COLAB_BIN = process.env.COLAB_BIN || join(homedir(), ".local", "bin", "colab");
const COLAB_PYTHON =
	process.env.COLAB_PYTHON ||
	join(homedir(), ".local", "share", "uv", "tools", "google-colab-cli", "bin", "python");
const ADC_PATH =
	process.env.GOOGLE_APPLICATION_CREDENTIALS ||
	join(homedir(), ".config", "gcloud", "application_default_credentials.json");
const LEGACY_TOKEN_PATH = join(homedir(), ".config", "colab-cli", "token.json");
const CMD_TIMEOUT_MS = 180_000;
const MEDIA_MARKER_RE = /__PI_MEDIA__([a-z0-9.+/-]+)__([A-Za-z0-9+/=]+)__END__/gi;

const CellsV1 = workbenchPlugin.table("cells", {
	version: 1,
	columns: {
		id: str(),
		notebook: str(),
		seq: int(),
		kind: str(), // "r" | "python" | "markdown"
		backend: str(), // "local-r" | "local-py" | "colab:<session>"
		source: str(),
		output: str(),
		error: str(),
		images: str(),
		status: str(),
		runCount: int(),
		updatedAt: EpochMs,
	},
	key: ["id"],
	indexes: {
		by_notebook: ["notebook", "seq"],
	},
});

const CellsV2 = evolveTable(CellsV1, (t) => t.add("comment", str({ default: "" })));
const CellsV3 = evolveTable(CellsV2, (t) =>
	t.add("prevSource", str({ default: "" })).add("lastRunSource", str({ default: "" })),
);
const Cells = evolveTable(CellsV3, (t) => t.add("aiMode", str({ default: "visible" })));

const StoredCell = obj({
	id: str(),
	notebook: str(),
	seq: int(),
	kind: str(),
	backend: str(),
	source: str(),
	output: str(),
	error: str(),
	images: str(),
	status: str(),
	runCount: int(),
	updatedAt: EpochMs,
	comment: str(),
	prevSource: str(),
	lastRunSource: str(),
	aiMode: str(),
});

type CellRow = {
	id: string;
	notebook: string;
	seq: number;
	kind: string;
	backend: string;
	source: string;
	output: string;
	error: string;
	images: string;
	status: string;
	runCount: number;
	updatedAt: number;
	comment: string;
	prevSource: string;
	lastRunSource: string;
	aiMode: string;
};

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

// ---------------------------------------------------------------------------
// Persistent Local R 4.6.2 Worker Pool (1 R process per notebook)
// ---------------------------------------------------------------------------
interface RWorkerResponse {
	id: string;
	ok: boolean;
	output?: string;
	error?: string;
	images?: CellMedia[];
	env?: EnvVar[];
}

class LocalRKernel {
	private child: ChildProcessWithoutNullStreams | null = null;
	private pending = new Map<string, { resolve: (r: RWorkerResponse) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
	private queue: Promise<unknown> = Promise.resolve();
	private lastEnv: EnvVar[] = [];

	private ensureStarted(): ChildProcessWithoutNullStreams {
		if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
		const scriptPath = pluginFile("r-worker.R");
		const child = spawn("Rscript", ["--vanilla", scriptPath], {
			stdio: ["pipe", "pipe", "pipe"],
			env: { ...process.env },
		});
		const rl = createInterface({ input: child.stdout });
		rl.on("line", (line) => {
			const trimmed = line.trim();
			if (!trimmed) return;
			try {
				const msg = JSON.parse(trimmed) as RWorkerResponse;
				if (Array.isArray(msg.env)) this.lastEnv = msg.env;
				const p = this.pending.get(msg.id);
				if (p) {
					clearTimeout(p.timer);
					this.pending.delete(msg.id);
					p.resolve(msg);
				}
			} catch {
				// ignore non-JSON stdout noise
			}
		});
		child.on("close", (code) => {
			for (const [, p] of this.pending) {
				clearTimeout(p.timer);
				p.reject(new Error(`Local R worker exited unexpectedly (code ${code ?? "null"})`));
			}
			this.pending.clear();
			this.child = null;
		});
		this.child = child;
		return child;
	}

	request(op: "eval" | "env" | "reset", code = ""): Promise<RWorkerResponse> {
		const next = this.queue.then(
			() =>
				new Promise<RWorkerResponse>((resolvePromise, rejectPromise) => {
					const child = this.ensureStarted();
					const id = randomUUID();
					const timer = setTimeout(() => {
						this.pending.delete(id);
						child.kill("SIGINT");
						rejectPromise(new Error("R execution timed out after 180s"));
					}, CMD_TIMEOUT_MS);
					this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
					child.stdin.write(`${JSON.stringify({ id, op, code })}\n`);
				}),
		);
		this.queue = next.catch(() => {});
		return next;
	}

	getCachedEnv(): EnvVar[] {
		return this.lastEnv;
	}

	stop(): void {
		if (this.child && this.child.exitCode === null) {
			this.child.kill("SIGTERM");
		}
		this.child = null;
		this.lastEnv = [];
	}
}

const GLOBAL_KERNELS_KEY = "__piRoamWorkbenchRKernels";
const prevKernels = (globalThis as Record<string, unknown>)[GLOBAL_KERNELS_KEY] as
	| Map<string, { stop: () => void }>
	| undefined;
if (prevKernels) {
	for (const k of prevKernels.values()) {
		try {
			k.stop();
		} catch {
			// ignore
		}
	}
	prevKernels.clear();
}

const rKernels = new Map<string, LocalRKernel>();
(globalThis as Record<string, unknown>)[GLOBAL_KERNELS_KEY] = rKernels;

function getRKernel(notebook: string): LocalRKernel {
	let k = rKernels.get(notebook);
	if (!k) {
		k = new LocalRKernel();
		rKernels.set(notebook, k);
	}
	return k;
}

// ---------------------------------------------------------------------------
// Colab CLI & OAuth Helpers
// ---------------------------------------------------------------------------
interface PendingLogin {
	codeVerifier: string;
	createdAt: number;
}
const pendingLogins = new Map<string, PendingLogin>();

async function fileExists(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isFile();
	} catch {
		return false;
	}
}

function execProcess(
	bin: string,
	args: string[],
	options: { timeoutMs?: number; stdin?: string } = {},
): Promise<{ stdout: string; stderr: string; code: number }> {
	return new Promise((resolvePromise, rejectPromise) => {
		const child = spawn(bin, args, {
			stdio: [options.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
			env: { ...process.env, NO_COLOR: "1", RICH_DISABLE: "1" },
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (c) => {
			stdout += String(c);
		});
		child.stderr.on("data", (c) => {
			stderr += String(c);
		});
		const timeoutMs = options.timeoutMs ?? CMD_TIMEOUT_MS;
		const timer = setTimeout(() => {
			child.kill("SIGTERM");
			rejectPromise(new Error(`Command timed out after ${Math.round(timeoutMs / 1000)}s`));
		}, timeoutMs);
		child.on("error", (err) => {
			clearTimeout(timer);
			rejectPromise(new Error(`Failed to run ${bin}: ${err.message}`));
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolvePromise({ stdout: stdout.trim(), stderr: stderr.trim(), code: code ?? 1 });
		});
		if (options.stdin !== undefined && child.stdin) {
			child.stdin.write(options.stdin);
			child.stdin.end();
		}
	});
}

async function runColab(args: string[], timeoutMs = CMD_TIMEOUT_MS): Promise<string> {
	const res = await execProcess(COLAB_BIN, ["--auth=adc", ...args], { timeoutMs });
	if (res.code !== 0) {
		throw new Error((res.stderr || res.stdout || `colab exited with code ${res.code}`).trim());
	}
	return res.stdout;
}

function wrapRForColab(source: string): string {
	// Execute R code on a Colab VM via Rscript (preinstalled on Colab) and capture PNG plots.
	const b64Code = Buffer.from(source, "utf8").toString("base64");
	return [
		"import base64 as _b64, glob as _glob, os as _os, subprocess as _sp, tempfile as _tf",
		`_r_code = _b64.b64decode(${JSON.stringify(b64Code)}).decode('utf-8')`,
		"_r_dir = _tf.mkdtemp(prefix='pi_colab_r_')",
		"_r_script = _os.path.join(_r_dir, 'cell.R')",
		"_r_plot = _os.path.join(_r_dir, 'plot_%03d.png')",
		"_wrapper = (",
		"    f'png(filename={_r_plot!r}, width=800, height=520, res=120)\\n'",
		"    + _r_code + '\\n'",
		"    + 'try(dev.off(), silent=True)\\n'",
		")",
		"open(_r_script, 'w', encoding='utf-8').write(_wrapper)",
		"_res = _sp.run(['Rscript', _r_script], capture_output=True, text=True)",
		"if _res.stdout: print(_res.stdout, end='')",
		"if _res.returncode != 0: raise RuntimeError(_res.stderr or f'Rscript exited {_res.returncode}')",
		"if _res.stderr: print(_res.stderr, end='')",
		"for _p in sorted(_glob.glob(_os.path.join(_r_dir, 'plot_*.png'))):",
		"    if _os.path.getsize(_p) > 0:",
		"        print('__PI_MEDIA__image/png__' + _b64.b64encode(open(_p, 'rb').read()).decode('ascii') + '__END__')",
	].join("\n");
}

function wrapPythonForMedia(source: string): string {
	const epilogue = [
		"",
		"try:",
		"    import io as _pi_io, base64 as _pi_b64, matplotlib.pyplot as _pi_plt",
		"    for _pi_num in _pi_plt.get_fignums():",
		"        _pi_buf = _pi_io.BytesIO()",
		"        _pi_plt.figure(_pi_num).savefig(_pi_buf, format='png', bbox_inches='tight', dpi=120)",
		"        print('__PI_MEDIA__image/png__' + _pi_b64.b64encode(_pi_buf.getvalue()).decode('ascii') + '__END__')",
		"    _pi_plt.close('all')",
		"except Exception:",
		"    pass",
	].join("\n");
	return `${source}\n${epilogue}`;
}

function extractInlineMedia(rawStdout: string): { text: string; media: CellMedia[] } {
	const media: CellMedia[] = [];
	const text = rawStdout
		.replace(MEDIA_MARKER_RE, (_m, mime: string, b64: string) => {
			media.push({ mimeType: String(mime).toLowerCase(), data: String(b64) });
			return "";
		})
		.trim();
	return { text, media };
}

function parseUsage(text: string) {
	return {
		balance: /Current balance:\s*([^\n]+)/i.exec(text)?.[1]?.trim() ?? null,
		rate: /Usage rate:\s*([^\n]+)/i.exec(text)?.[1]?.trim() ?? null,
		assignments: /Active assignments:\s*([^\n]+)/i.exec(text)?.[1]?.trim() ?? null,
		raw: text,
	};
}

function parseEmail(whoamiText: string): string | null {
	const m =
		/(?:email|account|user)[:\s]+([^\s,\n]+@[^\s,\n]+)/i.exec(whoamiText) ??
		/([^\s,\n]+@[^\s,\n]+)/.exec(whoamiText);
	return m?.[1]?.trim() ?? null;
}

interface ParsedSession {
	name: string;
	detail: string;
}

function parseSessions(text: string): ParsedSession[] {
	const lines = text
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l && !/^no active sessions/i.test(l) && !/^[─╭╰│┌└├┬┴┼=-]+$/.test(l));
	const results: ParsedSession[] = [];
	for (const line of lines) {
		if (/^session\b/i.test(line) && /status|runtime|endpoint|gpu/i.test(line)) continue;
		const clean = line.replace(/^│\s*|\s*│$/g, "").trim();
		if (!clean || /^session\b/i.test(clean) || /no active sessions/i.test(clean)) continue;
		const bracket = /^\[([^\]]+)\]\s*(.*)$/.exec(clean);
		if (bracket) {
			results.push({ name: bracket[1]!.trim(), detail: bracket[2]!.trim() || clean });
			continue;
		}
		const parts = clean.split(/\s{2,}|\s*│\s*/).map((p) => p.trim()).filter(Boolean);
		if (parts.length) results.push({ name: parts[0]!, detail: parts.slice(1).join(" · ") || clean });
	}
	return results;
}

async function startOAuthFlow(): Promise<{ authUrl: string; stateId: string }> {
	const script = `
import json
from importlib import resources
from google_auth_oauthlib.flow import InstalledAppFlow
from colab_cli.auth import PUBLIC_SCOPES, REMOTE_REDIRECT_URI

cfg = json.loads(resources.files("colab_cli").joinpath("oauth_config.json").read_text())
flow = InstalledAppFlow.from_client_config(cfg, PUBLIC_SCOPES)
flow.redirect_uri = REMOTE_REDIRECT_URI
auth_url, _ = flow.authorization_url(prompt="consent", token_usage="remote")
print(json.dumps({"auth_url": auth_url, "code_verifier": flow.code_verifier or ""}))
`;
	const res = await execProcess(COLAB_PYTHON, ["-c", script], { timeoutMs: 15_000 });
	if (res.code !== 0) throw new Error(res.stderr || res.stdout || "Failed to start Colab OAuth flow");
	const data = JSON.parse(res.stdout) as { auth_url: string; code_verifier: string };
	const stateId = randomUUID();
	pendingLogins.set(stateId, { codeVerifier: data.code_verifier, createdAt: Date.now() });
	return { authUrl: data.auth_url, stateId };
}

async function finishOAuthFlow(stateId: string, code: string): Promise<{ email: string }> {
	const entry = pendingLogins.get(stateId);
	if (!entry) throw new Error("Sign-in session expired. Click 'Start Google Sign-In' again.");
	const trimmedCode = code.trim();
	if (!trimmedCode) throw new Error("Authorization code cannot be empty.");
	const script = `
import json, sys
from importlib import resources
from google_auth_oauthlib.flow import InstalledAppFlow
from colab_cli.auth import PUBLIC_SCOPES, REMOTE_REDIRECT_URI

payload = json.loads(sys.stdin.read())
cfg = json.loads(resources.files("colab_cli").joinpath("oauth_config.json").read_text())
flow = InstalledAppFlow.from_client_config(cfg, PUBLIC_SCOPES)
flow.redirect_uri = REMOTE_REDIRECT_URI
if payload.get("code_verifier"):
    flow.code_verifier = payload["code_verifier"]
flow.oauth2session.scope = None
token = flow.fetch_token(code=payload["code"])
flow.oauth2session.scope = token.get("scope")
creds = flow.credentials
adc = {
    "type": "authorized_user",
    "client_id": creds.client_id,
    "client_secret": creds.client_secret,
    "refresh_token": creds.refresh_token,
    "quota_project_id": "colab-cli",
}
print(json.dumps({"adc": adc, "token_json": creds.to_json()}))
`;
	const res = await execProcess(COLAB_PYTHON, ["-c", script], {
		timeoutMs: 30_000,
		stdin: JSON.stringify({ code: trimmedCode, code_verifier: entry.codeVerifier }),
	});
	if (res.code !== 0) throw new Error(res.stderr || res.stdout || "Failed to exchange Google code");
	const out = JSON.parse(res.stdout) as { adc: Record<string, unknown>; token_json: string };
	pendingLogins.delete(stateId);

	await mkdir(dirname(ADC_PATH), { recursive: true, mode: 0o700 });
	await writeFile(ADC_PATH, `${JSON.stringify(out.adc, null, 2)}\n`, { mode: 0o600 });
	await chmod(ADC_PATH, 0o600);

	await mkdir(dirname(LEGACY_TOKEN_PATH), { recursive: true, mode: 0o700 });
	await writeFile(LEGACY_TOKEN_PATH, out.token_json, { mode: 0o600 });
	await chmod(LEGACY_TOKEN_PATH, 0o600);

	let email = "Signed in";
	try {
		email = parseEmail(await runColab(["whoami"], 15_000)) ?? email;
	} catch {
		// ignore
	}
	return { email };
}

async function getColabOverview() {
	return fetchColabOverviewDirect();
}

// ---------------------------------------------------------------------------
// Quarto (.qmd) Import / Export
// ---------------------------------------------------------------------------
function parseQmd(content: string): Array<{ kind: "r" | "python" | "sql" | "ggsql" | "markdown"; source: string }> {
	// Strip leading YAML frontmatter so it doesn't render as a setext heading in cell 1
	const stripped = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
	const lines = stripped.split(/\r?\n/);
	const parsed: Array<{ kind: "r" | "python" | "sql" | "ggsql" | "markdown"; source: string }> = [];
	let mdBuf: string[] = [];
	let inCode: "r" | "python" | "sql" | "ggsql" | null = null;
	let codeBuf: string[] = [];

	const flushMd = () => {
		const text = mdBuf.join("\n").trim();
		if (text) parsed.push({ kind: "markdown", source: text });
		mdBuf = [];
	};

	for (const line of lines) {
		if (!inCode) {
			const open = /^```\{(r|python|sql|ggsql)\b[^}]*\}\s*$/i.exec(line);
			if (open) {
				flushMd();
				const tag = open[1]!.toLowerCase();
				inCode =
					tag === "python" ? "python" : tag === "sql" ? "sql" : tag === "ggsql" ? "ggsql" : "r";
				codeBuf = [];
				continue;
			}
			mdBuf.push(line);
		} else {
			if (/^```\s*$/.test(line)) {
				parsed.push({ kind: inCode, source: codeBuf.join("\n") });
				inCode = null;
				codeBuf = [];
			} else {
				codeBuf.push(line);
			}
		}
	}
	if (inCode) parsed.push({ kind: inCode, source: codeBuf.join("\n") });
	flushMd();
	return parsed;
}

function renderQmd(notebook: string, list: CellRow[]): string {
	const hasFrontmatter = list[0]?.kind === "markdown" && list[0].source.trimStart().startsWith("---");
	const hasSql = list.some((c) => c.kind === "sql");
	const parts: string[] = [];
	if (!hasFrontmatter) {
		parts.push(`---\ntitle: "${notebook}"\nformat: html\n---`);
	}
	if (hasSql) {
		parts.push(`\`\`\`{r}\n#| include: false\ncon <- DBI::dbConnect(duckdb::duckdb())\n\`\`\``);
	}
	for (const cell of list) {
		if (cell.kind === "markdown") {
			parts.push(cell.source.trim());
		} else if (cell.kind === "sql") {
			parts.push(`\`\`\`{sql}\n--| connection: con\n${cell.source}\n\`\`\``);
		} else if (cell.kind === "ggsql") {
			parts.push(`\`\`\`{ggsql}\n--| eval: false\n${cell.source}\n\`\`\``);
		} else {
			const lang = cell.kind === "python" ? "python" : "r";
			parts.push(`\`\`\`{${lang}}\n${cell.source}\n\`\`\``);
		}
	}
	return `${parts.filter(Boolean).join("\n\n")}\n`;
}

function serializeCell(row: CellRow) {
	let parsedMedia: CellMedia[] = [];
	try {
		parsedMedia = row.images ? (JSON.parse(row.images) as CellMedia[]) : [];
	} catch {
		parsedMedia = [];
	}
	return {
		id: row.id,
		notebook: row.notebook,
		seq: row.seq,
		kind: row.kind,
		backend: row.backend,
		source: row.source,
		output: row.output,
		error: row.error,
		media: parsedMedia,
		status: row.status,
		runCount: row.runCount,
		updatedAt: row.updatedAt,
		comment: row.comment ?? "",
		prevSource: row.prevSource ?? "",
		lastRunSource: row.lastRunSource ?? "",
		aiMode: row.aiMode ?? "visible",
	};
}

// ---------------------------------------------------------------------------
// Chord Durable Store (local type with empty params)
// ---------------------------------------------------------------------------
const WorkbenchStore = workbenchPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		changes: queries(obj({ id: str(), updatedAt: EpochMs }), { all: obj({}) }),
		listNotebooks: method(obj({}), arr(str())),
		list: method(obj({ notebook: str() }), arr(StoredCell)),
		get: method(obj({ id: str() }), nullable(StoredCell)),
		put: method(StoredCell, bool()),
		putMany: method(obj({ rows: arr(StoredCell) }), bool()),
		replaceNotebook: method(obj({ notebook: str(), rows: arr(StoredCell) }), bool()),
		remove: method(obj({ id: str() }), bool()),
	},
});

const switches = workbenchPlugin.thingValue(
	WorkbenchToolsKind,
	"switches-v3",
	switchesValue(WORKBENCH_SWITCHES),
);

export default defineFacet((host) => {
	serveToolSwitches(host, WorkbenchToolsKind, WORKBENCH_SWITCHES, switches);
	host.serve(QuartoEngines, {
		compose: (table: readonly TableItem<QuartoEngineContribution>[]) => {
			const map = new Map<string, QuartoEngineContribution>();
			for (const { value } of table) {
				if (!map.has(value.id)) map.set(value.id, value);
			}
			return map;
		},
	});

	host.serve(WorkbenchStore, (_params, self) => {
		const cells = self.table(Cells);
		return {
			changes: self.queries(
				cells,
				{
					reads: ["id", "updatedAt"],
					map: ({ id, updatedAt }) => ({ id, updatedAt }),
				},
				{ all: () => query(Cells) },
			),
			listNotebooks: (_args, ctx) =>
				self.tx(async (tx) => {
					const names = new Set<string>(["main"]);
					for await (const row of tx.rows(cells, query(Cells))) {
						names.add(row.notebook);
					}
					return [...names].sort();
				}, ctx),
			list: ({ notebook }, ctx) =>
				self.tx(async (tx) => {
					const list: CellRow[] = [];
					for await (const row of tx.rows(cells, query(Cells))) {
						if (row.notebook === notebook) list.push(row as CellRow);
					}
					return list.sort((a, b) => a.seq - b.seq);
				}, ctx),
			get: ({ id }, ctx) =>
				self.tx(async (tx) => ((await tx.get(cells, { id })) as CellRow | undefined) ?? null, ctx),
			put: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(cells, row);
					return true;
				}, ctx),
			putMany: ({ rows }, ctx) =>
				self.tx(async (tx) => {
					for (const row of rows) tx.put(cells, row);
					return true;
				}, ctx),
			replaceNotebook: ({ notebook, rows }, ctx) =>
				self.tx(async (tx) => {
					for await (const row of tx.rows(cells, query(Cells))) {
						if (row.notebook === notebook) tx.delete(cells, { id: row.id });
					}
					for (const row of rows) tx.put(cells, row);
					return true;
				}, ctx),
			remove: ({ id }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(cells, { id });
					return true;
				}, ctx),
		};
	});

	host.serve(
		Workbench,
		(_params, _principal, _admitted, self) => {
			const store = self.get(WorkbenchStore, {});
			const changeRows = self.liveQuery(store.changes.all, {}, { first: 500 });
			const extraEngines = self.registry(QuartoEngines);

			const defaultBackendFor = (kind: string) =>
				kind === "ggsql"
					? "local-ggsql"
					: kind === "sql"
						? "local-duckdb"
						: kind === "python"
							? "local-py"
							: "local-r";

			async function executeCellById(id: string, ctx: Parameters<typeof store.get>[1]) {
				const cell = (await store.get({ id }, ctx)) as CellRow | null;
				if (!cell) throw new Error(`Cell '${id}' not found`);
				if (cell.kind === "markdown") return { cell, env: getRKernel(cell.notebook).getCachedEnv() };

				await store.put({ ...cell, status: "running", error: "", updatedAt: epochNow() }, ctx);

				try {
					const pluginEngine = extraEngines.value.get(cell.backend);
					if (pluginEngine) {
						const res = await pluginEngine.execute({
							notebook: cell.notebook,
							cellId: cell.id,
							kind: cell.kind,
							source: cell.source,
						});
						const updated: CellRow = {
							...cell,
							output: res.output ?? "",
							error: res.error ?? "",
							images: JSON.stringify(res.media ?? []),
							status: res.error ? "error" : "ok",
							runCount: cell.runCount + 1,
							lastRunSource: res.error ? cell.lastRunSource : cell.source,
							updatedAt: epochNow(),
						};
						await store.put(updated, ctx);
						return { cell: updated, env: getRKernel(cell.notebook).getCachedEnv() };
					}

					if (cell.backend.startsWith("colab:")) {
						const sess = cell.backend.slice("colab:".length).trim() || "gpu-1";
						const wrapped = cell.kind === "r" ? wrapRForColab(cell.source) : wrapPythonForMedia(cell.source);
						const rawOut = await runColab(["exec", "-s", sess, wrapped], 180_000);
						const { text, media } = extractInlineMedia(rawOut);
						const updated: CellRow = {
							...cell,
							output: text,
							error: "",
							images: JSON.stringify(media),
							status: "ok",
							runCount: cell.runCount + 1,
							lastRunSource: cell.source,
							updatedAt: epochNow(),
						};
						await store.put(updated, ctx);
						return { cell: updated, env: getRKernel(cell.notebook).getCachedEnv() };
					}

					if (cell.backend === "local-ggsql" || (cell.kind === "ggsql" && !cell.backend.startsWith("colab:"))) {
						const { output, media } = await runGgsqlWasm(cell.notebook, cell.source);
						const updated: CellRow = {
							...cell,
							output,
							error: "",
							images: JSON.stringify(media),
							status: "ok",
							runCount: cell.runCount + 1,
							lastRunSource: cell.source,
							updatedAt: epochNow(),
						};
						await store.put(updated, ctx);
						return { cell: updated, env: getRKernel(cell.notebook).getCachedEnv() };
					}

					if (cell.backend === "local-duckdb" || (cell.kind === "sql" && !cell.backend.startsWith("colab:"))) {
						const { output } = await runDuckDBSql(cell.notebook, cell.source);
						const updated: CellRow = {
							...cell,
							output,
							error: "",
							images: "[]",
							status: "ok",
							runCount: cell.runCount + 1,
							lastRunSource: cell.source,
							updatedAt: epochNow(),
						};
						await store.put(updated, ctx);
						return { cell: updated, env: getRKernel(cell.notebook).getCachedEnv() };
					}

					if (cell.backend === "local-py") {
						const pyBin = process.env.WORKBENCH_PYTHON || "python3";
						const res = await execProcess(pyBin, ["-c", wrapPythonForMedia(cell.source)], { timeoutMs: 180_000 });
						const { text, media } = extractInlineMedia(res.stdout);
						const updated: CellRow = {
							...cell,
							output: text,
							error: res.code !== 0 ? res.stderr || `python3 exited ${res.code}` : res.stderr,
							images: JSON.stringify(media),
							status: res.code === 0 ? "ok" : "error",
							runCount: cell.runCount + 1,
							lastRunSource: res.code === 0 ? cell.source : cell.lastRunSource,
							updatedAt: epochNow(),
						};
						await store.put(updated, ctx);
						return { cell: updated, env: getRKernel(cell.notebook).getCachedEnv() };
					}

					// Local persistent R 4.6.2 kernel
					const kernel = getRKernel(cell.notebook);
					const res = await kernel.request("eval", cell.source);
					const updated: CellRow = {
						...cell,
						output: res.output ?? "",
						error: res.error ?? "",
						images: JSON.stringify(res.images ?? []),
						status: res.ok ? "ok" : "error",
						runCount: cell.runCount + 1,
						lastRunSource: res.ok ? cell.source : cell.lastRunSource,
						updatedAt: epochNow(),
					};
					await store.put(updated, ctx);
					return { cell: updated, env: res.env ?? kernel.getCachedEnv() };
				} catch (err) {
					const errMsg = err instanceof Error ? err.message : String(err);
					const updated: CellRow = {
						...cell,
						error: errMsg,
						status: "error",
						runCount: cell.runCount + 1,
						updatedAt: epochNow(),
					};
					await store.put(updated, ctx);
					return { cell: updated, env: getRKernel(cell.notebook).getCachedEnv() };
				}
			}

			async function addCellInternal(
				notebook: string,
				kind: string,
				backend: string | undefined,
				source: string,
				afterId: string | undefined,
				run: boolean,
				ctx: Parameters<typeof store.list>[1],
			) {
				const nb = notebook.trim() || "main";
				const normKind =
					kind === "python" || kind === "sql" || kind === "ggsql" || kind === "markdown" ? kind : "r";
				const normBackend = backend?.trim() || defaultBackendFor(normKind);
				const existing = (await store.list({ notebook: nb }, ctx)) as CellRow[];
				const id = uuidv7();
				let insertIdx = existing.length;
				if (afterId) {
					const idx = existing.findIndex((c) => c.id === afterId);
					if (idx >= 0) insertIdx = idx + 1;
				}
				const newRow: CellRow = {
					id,
					notebook: nb,
					seq: insertIdx,
					kind: normKind,
					backend: normBackend,
					source,
					output: "",
					error: "",
					images: "[]",
					status: "idle",
					runCount: 0,
					updatedAt: epochNow(),
					comment: "",
					prevSource: "",
					lastRunSource: "",
					aiMode: "visible",
				};
				const ordered = [...existing.slice(0, insertIdx), newRow, ...existing.slice(insertIdx)].map((item, i) => ({
					...item,
					seq: i,
				}));
				await store.putMany({ rows: ordered }, ctx);
				if (run && normKind !== "markdown") return executeCellById(id, ctx);
				return { cell: { ...newRow, seq: insertIdx }, env: getRKernel(nb).getCachedEnv() };
			}

			async function editCellInternal(
				id: string,
				source: string | undefined,
				kind: string | undefined,
				backend: string | undefined,
				comment: string | undefined,
				aiMode: string | undefined,
				run: boolean,
				ctx: Parameters<typeof store.get>[1],
			) {
				const existing = (await store.get({ id }, ctx)) as CellRow | null;
				if (!existing) throw new Error(`Cell '${id}' not found`);
				const normKind =
					kind === "r" || kind === "python" || kind === "sql" || kind === "ggsql" || kind === "markdown"
						? kind
						: existing.kind;
				const normBackend = backend?.trim() || existing.backend;
				const normAiMode =
					aiMode === "visible" || aiMode === "pinned" || aiMode === "hidden"
						? aiMode
						: existing.aiMode || "visible";
				const nextSource = source !== undefined ? source : existing.source;
				const changedSource = nextSource !== existing.source;
				const updated: CellRow = {
					...existing,
					kind: normKind,
					backend: normBackend,
					source: nextSource,
					prevSource: changedSource ? existing.source : (existing.prevSource ?? ""),
					comment: comment !== undefined ? comment : (existing.comment ?? ""),
					aiMode: normAiMode,
					updatedAt: epochNow(),
				};
				await store.put(updated, ctx);
				if (run && normKind !== "markdown") return executeCellById(id, ctx);
				return { cell: updated, env: getRKernel(existing.notebook).getCachedEnv() };
			}

			async function openQmdInternal(filePath: string, notebookName: string | undefined, ctx: Parameters<typeof store.replaceNotebook>[1]) {
				const abs = resolve(filePath.trim());
				const content = await readFile(abs, "utf8");
				const parsed = parseQmd(content);
				const nb = notebookName?.trim() || basename(abs).replace(/\.qmd$/i, "") || "main";
				const now = epochNow();
				const rows: CellRow[] = parsed.map((c, idx) => ({
					id: uuidv7(),
					notebook: nb,
					seq: idx,
					kind: c.kind,
					backend: defaultBackendFor(c.kind),
					source: c.source,
					output: "",
					error: "",
					images: "[]",
					status: "idle",
					runCount: 0,
					updatedAt: now,
					comment: "",
					prevSource: "",
					lastRunSource: "",
					aiMode: "visible",
				}));
				await store.replaceNotebook({ notebook: nb, rows }, ctx);
				return { notebook: nb, path: abs, count: rows.length, cells: rows.map(serializeCell) };
			}

			async function saveQmdInternal(notebook: string, filePath: string, ctx: Parameters<typeof store.list>[1]) {
				const nb = notebook.trim() || "main";
				const abs = resolve(filePath.trim());
				const list = (await store.list({ notebook: nb }, ctx)) as CellRow[];
				const qmd = renderQmd(nb, list);
				await mkdir(dirname(abs), { recursive: true });
				await writeFile(abs, qmd, "utf8");
				const annotated = list.filter((c) => c.comment || (c.prevSource && c.prevSource !== c.source));
				let dialogPath: string | null = null;
				if (annotated.length > 0) {
					dialogPath = `${abs.replace(/\.qmd$/i, "")}.dialog.md`;
					const lines = [`# ${nb} — Workbench Dialog & Diff Log`, ""];
					for (const c of annotated) {
						lines.push(`## Cell #${c.seq + 1} (${c.kind} · ${c.backend})`);
						if (c.comment) lines.push(`- **Comment:** ${c.comment}`);
						if (c.prevSource && c.prevSource !== c.source) {
							lines.push("", "```diff");
							for (const l of c.prevSource.split("\n")) lines.push(`- ${l}`);
							for (const l of c.source.split("\n")) lines.push(`+ ${l}`);
							lines.push("```");
						}
						lines.push("");
					}
					await writeFile(dialogPath, lines.join("\n"), "utf8");
				}
				return { notebook: nb, path: abs, dialogPath, cells: list.length, bytes: Buffer.byteLength(qmd, "utf8") };
			}

			async function renderQmdInternal(
				notebookName: string,
				filePath: string,
				format: string | undefined,
				ctx: Parameters<typeof store.list>[1],
			) {
				const saved = await saveQmdInternal(notebookName, filePath, ctx);
				const fmt = format?.trim() || "html";
				const res = await execProcess("quarto", ["render", saved.path, "--to", fmt], { timeoutMs: 180_000 });
				if (res.code !== 0) {
					throw new Error(res.stderr.trim() || res.stdout.trim() || `quarto render exited ${res.code}`);
				}
				return { ...saved, format: fmt, output: `${res.stdout}\n${res.stderr}`.trim() };
			}

			return {
				rev: self.derive([changeRows], ([{ rows }]) =>
					`${rows.length}:${rows.reduce((m, r) => Math.max(m, r.updatedAt), 0)}`,
				),
				listNotebooks: async (_args, ctx) => ({
					reply: JSON.stringify({ notebooks: await store.listNotebooks({}, ctx) }),
				}),
				listEngines: async () => ({
					reply: JSON.stringify({
						engines: Array.from(extraEngines.value.values()).map((e) => ({
							id: e.id,
							label: e.label,
							kinds: [...e.kinds],
						})),
					}),
				}),
				listCells: async ({ notebook, since }, ctx) => {
					const nb = notebook.trim() || "main";
					const list = (await store.list({ notebook: nb }, ctx)) as CellRow[];
					const env = getRKernel(nb).getCachedEnv();
					const sig = `${list.length}:${list.reduce((m, c) => Math.max(m, c.updatedAt), 0)}:${env.length}`;
					if (since && since === sig) {
						return { reply: JSON.stringify({ unchanged: true, sig }) };
					}
					return {
						reply: JSON.stringify({
							notebook: nb,
							sig,
							cells: list.map(serializeCell),
							env,
						}),
					};
				},
				addCell: async ({ notebook, kind, backend, source, afterId, run }, ctx) => {
					const res = await addCellInternal(notebook, kind, backend, source, afterId, run === true, ctx);
					return { reply: JSON.stringify({ cell: serializeCell(res.cell), env: res.env }) };
				},
				editCell: async ({ id, source, kind, backend, comment, aiMode, run }, ctx) => {
					const res = await editCellInternal(id, source, kind, backend, comment, aiMode, run === true, ctx);
					return { reply: JSON.stringify({ cell: serializeCell(res.cell), env: res.env }) };
				},
				runCell: async ({ id }, ctx) => {
					const res = await executeCellById(id, ctx);
					return { reply: JSON.stringify({ cell: serializeCell(res.cell), env: res.env }) };
				},
				moveCell: async ({ id, direction }, ctx) => {
					const existing = (await store.get({ id }, ctx)) as CellRow | null;
					if (!existing) throw new Error(`Cell '${id}' not found`);
					const list = (await store.list({ notebook: existing.notebook }, ctx)) as CellRow[];
					const idx = list.findIndex((c) => c.id === id);
					const target = direction === "up" ? idx - 1 : idx + 1;
					if (idx >= 0 && target >= 0 && target < list.length) {
						const swapped = [...list];
						const tmp = swapped[idx]!;
						swapped[idx] = swapped[target]!;
						swapped[target] = tmp;
						await store.putMany({ rows: swapped.map((r, i) => ({ ...r, seq: i })) }, ctx);
					}
					const after = (await store.list({ notebook: existing.notebook }, ctx)) as CellRow[];
					return { reply: JSON.stringify({ cells: after.map(serializeCell) }) };
				},
				deleteCell: async ({ id }, ctx) => {
					await store.remove({ id }, ctx);
					return { ok: true };
				},
				runAllCells: async ({ notebook }, ctx) => {
					const nb = notebook.trim() || "main";
					const list = (await store.list({ notebook: nb }, ctx)) as CellRow[];
					const out = [];
					let env = getRKernel(nb).getCachedEnv();
					for (const item of list) {
						if (item.kind !== "markdown") {
							const res = await executeCellById(item.id, ctx);
							out.push(serializeCell(res.cell));
							env = res.env;
							if (res.cell.status === "error") break;
						} else {
							out.push(serializeCell(item));
						}
					}
					return { reply: JSON.stringify({ cells: out, env }) };
				},
				rEnv: async ({ notebook }) => {
					const nb = notebook.trim() || "main";
					const res = await getRKernel(nb).request("env");
					return { reply: JSON.stringify({ notebook: nb, env: res.env ?? [] }) };
				},
				resetR: async ({ notebook }) => {
					const nb = notebook.trim() || "main";
					const res = await getRKernel(nb).request("reset");
					return { reply: JSON.stringify({ notebook: nb, env: res.env ?? [] }) };
				},
				openQmd: async ({ path, notebook }, ctx) => ({
					reply: JSON.stringify(await openQmdInternal(path, notebook, ctx)),
				}),
				saveQmd: async ({ notebook, path }, ctx) => ({
					reply: JSON.stringify(await saveQmdInternal(notebook, path, ctx)),
				}),
				renderQmd: async ({ notebook, path, format }, ctx) => ({
					reply: JSON.stringify(await renderQmdInternal(notebook, path, format, ctx)),
				}),
				colabOverview: async () => ({ reply: JSON.stringify(await getColabOverview()) }),
				colabStartLogin: async () => startOAuthFlow(),
				colabFinishLogin: async ({ stateId, code }) => finishOAuthFlow(stateId, code),
				colabLogout: async () => {
					clearColabTokenCache();
					for (const p of [ADC_PATH, LEGACY_TOKEN_PATH]) {
						try {
							await unlink(p);
						} catch {
							// ignore
						}
					}
					return { ok: true };
				},
				colabCreateSession: async ({ name, accelerator, highMem }) => {
					const args = ["new"];
					if (name.trim()) args.push("-s", name.trim());
					const acc = accelerator.trim().toUpperCase();
					if (["T4", "L4", "G4", "A100", "H100"].includes(acc)) args.push("--gpu", acc);
					else if (["V5E1", "V6E1"].includes(acc)) args.push("--tpu", acc);
					if (highMem) args.push("--high-mem");
					return { reply: (await runColab(args, 120_000)) || "Session created." };
				},
				colabStopSession: async ({ name, all }) => {
					const args = ["stop"];
					if (all) args.push("--all");
					else if (name?.trim()) args.push("-s", name.trim());
					else throw new Error("Provide a session name or all=true");
					return { reply: (await runColab(args, 30_000)) || "Stopped." };
				},
				colabSessionUrl: async ({ name }) => {
					const out = await runColab(["url", "-s", name.trim()], 20_000);
					return { url: /https?:\/\/\S+/.exec(out)?.[0] ?? out };
				},
				toolCall: async ({ action, args: rawArgs }, ctx) => {
					const a = JSON.parse(rawArgs) as Record<string, unknown>;
					const nb = typeof a.notebook === "string" && a.notebook.trim() ? a.notebook.trim() : "main";
					if (action === "cells") {
						const list = (await store.list({ notebook: nb }, ctx)) as CellRow[];
						const visible = list.filter((row) => (row.aiMode || "visible") !== "hidden");
						const hiddenCount = list.length - visible.length;
						return {
							reply: JSON.stringify({
								notebook: nb,
								hiddenCount,
								cells: visible.map((row) => {
									const s = serializeCell(row);
									return {
										...s,
										media: s.media.map((m) => ({
											mimeType: m.mimeType,
											bytes: Math.round((m.data.length * 3) / 4),
										})),
									};
								}),
							}),
						};
					}
					if (action === "view_cell") {
						const id = typeof a.id === "string" ? a.id.trim() : "";
						if (!id) throw new Error("view_cell requires id");
						const found = (await store.get({ id }, ctx)) as CellRow | null;
						if (!found) throw new Error(`Cell '${id}' not found`);
						return { reply: JSON.stringify(serializeCell(found)) };
					}
					if (action === "add_cell") {
						const res = await addCellInternal(
							nb,
							typeof a.kind === "string" ? a.kind : "r",
							typeof a.backend === "string" ? a.backend : undefined,
							typeof a.source === "string" ? a.source : "",
							typeof a.afterId === "string" ? a.afterId : undefined,
							a.run === true,
							ctx,
						);
						return { reply: JSON.stringify({ ...serializeCell(res.cell), envCount: res.env.length }) };
					}
					if (action === "edit_cell") {
						const id = typeof a.id === "string" ? a.id.trim() : "";
						if (!id) throw new Error("edit_cell requires id");
						const res = await editCellInternal(
							id,
							typeof a.source === "string" ? a.source : undefined,
							typeof a.kind === "string" ? a.kind : undefined,
							typeof a.backend === "string" ? a.backend : undefined,
							typeof a.comment === "string" ? a.comment : undefined,
							typeof a.aiMode === "string" ? a.aiMode : undefined,
							a.run === true,
							ctx,
						);
						return { reply: JSON.stringify({ ...serializeCell(res.cell), envCount: res.env.length }) };
					}
					if (action === "run_cell") {
						const id = typeof a.id === "string" ? a.id.trim() : "";
						if (!id) throw new Error("run_cell requires id");
						const res = await executeCellById(id, ctx);
						return { reply: JSON.stringify({ ...serializeCell(res.cell), envCount: res.env.length }) };
					}
					if (action === "delete_cell") {
						const id = typeof a.id === "string" ? a.id.trim() : "";
						if (!id) throw new Error("delete_cell requires id");
						await store.remove({ id }, ctx);
						return { reply: JSON.stringify({ ok: true, id }) };
					}
					if (action === "env") {
						const res = await getRKernel(nb).request("env");
						return { reply: JSON.stringify({ notebook: nb, env: res.env ?? [] }) };
					}
					if (action === "reset_r") {
						const res = await getRKernel(nb).request("reset");
						return { reply: JSON.stringify({ notebook: nb, ok: true, env: res.env ?? [] }) };
					}
					if (action === "open_qmd") {
						const p = typeof a.path === "string" ? a.path.trim() : "";
						if (!p) throw new Error("open_qmd requires path");
						return { reply: JSON.stringify(await openQmdInternal(p, typeof a.notebook === "string" ? a.notebook : undefined, ctx)) };
					}
					if (action === "save_qmd") {
						const p = typeof a.path === "string" ? a.path.trim() : "";
						if (!p) throw new Error("save_qmd requires path");
						return { reply: JSON.stringify(await saveQmdInternal(nb, p, ctx)) };
					}
					if (action === "render_qmd") {
						const p = typeof a.path === "string" ? a.path.trim() : "";
						if (!p) throw new Error("render_qmd requires path");
						return {
							reply: JSON.stringify(
								await renderQmdInternal(nb, p, typeof a.format === "string" ? a.format : undefined, ctx),
							),
						};
					}
					if (action === "colab_usage") {
						return { reply: JSON.stringify(parseUsage(await runColab(["usage"], 20_000))) };
					}
					if (action === "colab_sessions") {
						const raw = await runColab(["sessions"], 20_000);
						return { reply: JSON.stringify({ sessions: parseSessions(raw), raw }) };
					}
					if (action === "colab_new") {
						const cliArgs = ["new"];
						if (typeof a.session === "string" && a.session.trim()) cliArgs.push("-s", a.session.trim());
						if (typeof a.gpu === "string" && a.gpu.trim()) cliArgs.push("--gpu", a.gpu.trim().toUpperCase());
						if (typeof a.tpu === "string" && a.tpu.trim()) cliArgs.push("--tpu", a.tpu.trim().toUpperCase());
						if (a.highMem === true) cliArgs.push("--high-mem");
						return { reply: JSON.stringify({ output: await runColab(cliArgs, 120_000) }) };
					}
					if (action === "colab_stop") {
						const cliArgs = ["stop"];
						if (a.all === true) cliArgs.push("--all");
						else if (typeof a.session === "string" && a.session.trim()) cliArgs.push("-s", a.session.trim());
						else throw new Error("colab_stop requires session or all=true");
						return { reply: JSON.stringify({ output: await runColab(cliArgs, 30_000) }) };
					}
					throw new Error(`Unknown workbench action: ${action}`);
				},
			};
		},
		{
			admit: (_params, _principal, self) => self.derive([], () => allow({})),
		},
	);
});
