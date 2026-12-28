import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const req = createRequire(join(HERE, "package.json"));
const WORKBENCH_DATA_DIR = join(homedir(), ".local", "share", "pi", "workbench");

const duckPool = new Map();

async function getDuck(notebook) {
	const safeNb = String(notebook || "main").replace(/[^A-Za-z0-9_.-]/g, "_") || "main";
	const existing = duckPool.get(safeNb);
	if (existing) return existing;
	await mkdir(WORKBENCH_DATA_DIR, { recursive: true });
	const dbPath = join(WORKBENCH_DATA_DIR, `${safeNb}.duckdb`);
	const { DuckDBInstance } = req("@duckdb/node-api");
	const instance = await DuckDBInstance.create(dbPath);
	const conn = await instance.connect();
	const entry = { instance, conn };
	duckPool.set(safeNb, entry);
	return entry;
}

function cellStr(val) {
	if (val === null || val === undefined) return "NULL";
	if (typeof val === "bigint") return val.toString();
	if (typeof val === "object") {
		if (typeof val.value === "bigint" && typeof val.scale === "number") {
			return (Number(val.value) / 10 ** val.scale).toString();
		}
		if (typeof val.toString === "function" && val.toString !== Object.prototype.toString) {
			return val.toString();
		}
		return JSON.stringify(val, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
	}
	return String(val);
}

function formatBoxTable(cols, rows) {
	if (cols.length === 0) return "";
	const strRows = rows.map((r) => r.map(cellStr));
	const widths = cols.map((c, i) => Math.max(c.length, ...strRows.map((r) => (r[i] ?? "").length)));
	const hline = (l, m, r) => `${l}${widths.map((w) => "─".repeat(w + 2)).join(m)}${r}`;
	const fmtRow = (cells) => `│ ${cells.map((c, i) => c.padEnd(widths[i])).join(" │ ")} │`;
	return [
		hline("┌", "┬", "┐"),
		fmtRow(cols),
		hline("├", "┼", "┤"),
		...strRows.map(fmtRow),
		hline("└", "┴", "┘"),
	].join("\n");
}

function csvEscape(val) {
	const s = cellStr(val);
	if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
	return s;
}

let ggsqlMod = null;
let fontFiles = [];

function ensureGgsqlInit() {
	if (ggsqlMod) return ggsqlMod;
	const mod = req("ggsql-wasm");
	const wasmPath = join(HERE, "node_modules/ggsql-wasm/dist/ggsql_wasm_bg.wasm");
	mod.initSync({ module: readFileSync(wasmPath) });
	const names = ["roboto-regular.ttf", "roboto-bold.ttf", "roboto-italic.ttf", "roboto-bolditalic.ttf"];
	fontFiles = names.map((n) => join(HERE, "node_modules/ggsql-wasm/dist/fonts", n));
	for (const fp of fontFiles) {
		mod.registerFont(readFileSync(fp));
	}
	mod.setGenericFamily("sans-serif", "Roboto");
	ggsqlMod = mod;
	return mod;
}

async function handleRequest(msg) {
	if (msg.op === "duckdb") {
		const { conn } = await getDuck(msg.notebook);
		const reader = await conn.runAndReadAll(String(msg.query || ""));
		return { output: formatBoxTable(reader.columnNames(), reader.getRows()), media: [] };
	}
	if (msg.op === "ggsql") {
		const mod = ensureGgsqlInit();
		const ctx = new mod.GgsqlContext();
		try {
			const { conn } = await getDuck(msg.notebook);
			const tblReader = await conn.runAndReadAll("SHOW TABLES");
			for (const row of tblReader.getRows()) {
				const name = String(row[0]);
				if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
				const dataReader = await conn.runAndReadAll(`SELECT * FROM "${name}"`);
				const cols = dataReader.columnNames();
				const rows = dataReader.getRows();
				const csv = [cols.map(csvEscape).join(","), ...rows.map((r) => r.map(csvEscape).join(","))].join("\n");
				ctx.register_csv(name, new TextEncoder().encode(csv));
			}

			const normalized = String(msg.query || "").replace(/\bLABEL\s+title\s*=>/gi, "TITLE main =>");
			const result = ctx.execute(normalized);
			const media = [];
			let output = "";

			if (result && typeof result.toSvg === "function") {
				const rendered = result.toSvg(760, 460, "gg");
				const svg = typeof rendered === "string" ? rendered : rendered.svg;
				const { Resvg } = req("@resvg/resvg-js");
				const pngBuf = new Resvg(svg, {
					background: "#ffffff",
					font: { fontFiles, loadSystemFonts: false, defaultFontFamily: "Roboto" },
				})
					.render()
					.asPng();
				media.push({ mimeType: "image/png", data: Buffer.from(pngBuf).toString("base64") });
				if (typeof result.free === "function") result.free();
			} else if (result && typeof result.toHtml === "function") {
				media.push({ mimeType: "text/html", data: Buffer.from(String(result.toHtml()), "utf8").toString("base64") });
				if (typeof result.free === "function") result.free();
			} else if (typeof result === "string") {
				output = result;
			}
			return { output, media };
		} finally {
			ctx.free();
		}
	}
	throw new Error(`Unknown engine op: ${msg.op}`);
}

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
	const trimmed = line.trim();
	if (!trimmed) return;
	let reqMsg;
	try {
		reqMsg = JSON.parse(trimmed);
	} catch {
		return;
	}
	try {
		const res = await handleRequest(reqMsg);
		process.stdout.write(`${JSON.stringify({ id: reqMsg.id, ok: true, ...res })}\n`);
	} catch (err) {
		process.stdout.write(
			`${JSON.stringify({ id: reqMsg.id, ok: false, error: err instanceof Error ? err.message : String(err) })}\n`,
		);
	}
});
rl.on("close", () => process.exit(0));
