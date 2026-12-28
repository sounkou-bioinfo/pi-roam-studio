import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const req = createRequire(join(HERE, "package.json"));
const DATA_DIR = process.env.PI_BIO_DATA_DIR || join(homedir(), ".pi", "bio");
const DB_PATH = join(DATA_DIR, "science.duckdb");

let dbConn = null;
let duckhtsLoaded = false;
let duckdbVersion = "";
let loadedExtensions = [];

async function getConn() {
	if (dbConn) return dbConn;
	await mkdir(DATA_DIR, { recursive: true });
	const { DuckDBInstance } = req("@duckdb/node-api");
	const extPath =
		process.env.DUCKHTS_EXTENSION_PATH ||
		(existsSync("/root/ducksassy/.deps/duckhts.duckdb_extension")
			? "/root/ducksassy/.deps/duckhts.duckdb_extension"
			: undefined);
	const opts = extPath ? { allow_unsigned_extensions: "true" } : undefined;
	const instance = await DuckDBInstance.create(DB_PATH, opts);
	dbConn = await instance.connect();
	try {
		const vr = await dbConn.runAndReadAll("SELECT version()");
		duckdbVersion = String(vr.getRows()[0]?.[0] ?? "");
	} catch {
		// ignore
	}
	if (extPath && existsSync(extPath)) {
		try {
			await dbConn.run(`LOAD '${extPath.replace(/'/g, "''")}'`);
			duckhtsLoaded = true;
		} catch {
			// optional
		}
	}
	try {
		const er = await dbConn.runAndReadAll(
			"SELECT extension_name, extension_version, install_mode FROM duckdb_extensions() WHERE loaded = true ORDER BY extension_name",
		);
		loadedExtensions = er.getRows().map((r) => ({
			name: String(r[0] ?? ""),
			version: String(r[1] ?? ""),
			source: String(r[2] ?? ""),
		}));
	} catch {
		loadedExtensions = duckhtsLoaded ? [{ name: "duckhts", source: extPath || "local" }] : [];
	}
	return dbConn;
}

function cellStr(val) {
	if (val === null || val === undefined) return "NULL";
	if (typeof val === "bigint") return val.toString();
	if (typeof val === "object") {
		if (Array.isArray(val.items)) {
			return val.items.map(cellStr).join(",");
		}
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
	const sliced = rows.slice(0, 100);
	const strRows = sliced.map((r) => r.map(cellStr));
	const widths = cols.map((c, i) => Math.max(c.length, ...strRows.map((r) => (r[i] ?? "").length)));
	const hline = (l, m, r) => `${l}${widths.map((w) => "─".repeat(w + 2)).join(m)}${r}`;
	const fmtRow = (cells) => `│ ${cells.map((c, i) => c.padEnd(widths[i])).join(" │ ")} │`;
	const table = [
		hline("┌", "┬", "┐"),
		fmtRow(cols),
		hline("├", "┼", "┤"),
		...strRows.map(fmtRow),
		hline("└", "┴", "┘"),
	].join("\n");
	return rows.length > 100 ? `${table}\n… (${rows.length - 100} more rows truncated)` : table;
}

async function handle(msg) {
	const conn = await getConn();
	if (msg.op === "env") {
		return { dbPath: DB_PATH, duckdbVersion, duckhtsLoaded, extensions: loadedExtensions };
	}
	if (msg.op === "tables") {
		const r = await conn.runAndReadAll("SHOW TABLES");
		const names = r.getRows().map((row) => String(row[0]));
		const tables = [];
		for (const name of names) {
			try {
				const cnt = await conn.runAndReadAll(`SELECT COUNT(*) FROM "${name}"`);
				const desc = await conn.runAndReadAll(`DESCRIBE "${name}"`);
				tables.push({
					name,
					rows: Number(cnt.getRows()[0]?.[0] ?? 0),
					columns: desc.getRows().map((d) => ({ name: String(d[0]), type: String(d[1]) })),
				});
			} catch {
				tables.push({ name, rows: 0, columns: [] });
			}
		}
		return { dbPath: DB_PATH, duckdbVersion, duckhtsLoaded, extensions: loadedExtensions, tables };
	}
	if (msg.op === "sql") {
		const reader = await conn.runAndReadAll(String(msg.sql || ""));
		const cols = reader.columnNames();
		const rows = reader.getRows();
		const records = rows.slice(0, 500).map((r) => {
			const obj = {};
			for (let i = 0; i < cols.length; i++) obj[cols[i]] = cellStr(r[i]);
			return obj;
		});
		return {
			columns: cols,
			rowCount: rows.length,
			table: formatBoxTable(cols, rows),
			preview: rows.slice(0, 25).map((r) => r.map(cellStr)),
			records,
			duckdbVersion,
			extensions: loadedExtensions,
		};
	}
	throw new Error(`Unknown bio worker op: ${msg.op}`);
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
		const res = await handle(reqMsg);
		process.stdout.write(`${JSON.stringify({ id: reqMsg.id, ok: true, data: res })}\n`);
	} catch (err) {
		process.stdout.write(
			`${JSON.stringify({ id: reqMsg.id, ok: false, error: err instanceof Error ? err.message : String(err) })}\n`,
		);
	}
});
rl.on("close", () => process.exit(0));
