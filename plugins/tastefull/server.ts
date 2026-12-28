import {
	allow,
	arr,
	bool,
	contribute,
	defineFacet,
	EpochMs,
	epochNow,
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
import { Http, type HttpRequest, type HttpResponse, type WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import {
	TASTEFULL_SWITCHES,
	Tastefull,
	type TastefullFeedbackHookContribution,
	TastefullFeedbackHooks,
	TastefullToolsKind,
} from "./contract.ts";
import { tastefullPlugin } from "./plugin.ts";

const SKETCH_CSP =
	"default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const PORT_CSP =
	"default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob: https:; font-src 'self' data: blob: https:; connect-src 'self' ws: wss: data: blob:";

function sketchHeaders(request: HttpRequest): Readonly<Record<string, string>> {
	if (request.framer === undefined) {
		return {
			"Content-Security-Policy": `${SKETCH_CSP}; frame-ancestors 'self'`,
			"X-Frame-Options": "SAMEORIGIN",
		};
	}
	return { "Content-Security-Policy": `${SKETCH_CSP}; frame-ancestors 'self' ${request.framer}` };
}

const PORT_TOKEN = uuidv7().replace(/-/g, "");
const PORT_COOKIE_NAME = "tastefull_pt";

function isPortAuthorized(request: HttpRequest): boolean {
	if (request.query.get("_t") === PORT_TOKEN) return true;
	const cookie = request.headers.get("cookie") || "";
	for (const part of cookie.split(";")) {
		const [k, ...rest] = part.trim().split("=");
		if (k === PORT_COOKIE_NAME && rest.join("=") === PORT_TOKEN) return true;
	}
	return false;
}

function portHeaders(request: HttpRequest, setCookie = false): Readonly<Record<string, string>> {
	const base: Record<string, string> =
		request.framer === undefined
			? { "Content-Security-Policy": `${PORT_CSP}; frame-ancestors 'self'`, "X-Frame-Options": "SAMEORIGIN" }
			: { "Content-Security-Policy": `${PORT_CSP}; frame-ancestors 'self' ${request.framer}` };
	if (setCookie) {
		base["Set-Cookie"] =
			`${PORT_COOKIE_NAME}=${PORT_TOKEN}; Path=/x/${tastefullPlugin.name}/port/; HttpOnly; SameSite=Strict`;
	}
	return base;
}

function parseProxyPort(raw: string | undefined): number | null {
	if (!raw || !/^\d{4,5}$/.test(raw)) return null;
	const n = Number(raw);
	if (!Number.isInteger(n) || n < 1024 || n > 65535 || n === 8799) return null;
	return n;
}

function rewriteProxiedHtml(html: string, prefix: string): string {
	const safePrefix = prefix.endsWith("/") ? prefix : `${prefix}/`;
	// Rewrite root-absolute src="/...", href="/...", action="/..." (skip protocol-relative "//" and already prefixed)
	let out = html.replace(
		/(\b(?:src|href|action)=["'])\/(?!\/|x\/sounkou-bioinfo\.tastefull\/port\/)/gi,
		`$1${safePrefix}`,
	);
	if (!/<base\b/i.test(out)) {
		if (/<head\b[^>]*>/i.test(out)) {
			out = out.replace(/<head\b[^>]*>/i, (m) => `${m}<base href="${safePrefix}">`);
		} else {
			out = `<base href="${safePrefix}">${out}`;
		}
	}
	return out;
}

async function proxyPortHttp(request: HttpRequest): Promise<HttpResponse> {
	if (!isPortAuthorized(request)) return { kind: "error", status: 401, message: "Unauthorized" };
	const port = parseProxyPort(request.params.port);
	if (!port) return { kind: "error", status: 400, message: "Invalid port (must be 1024-65535, excluding 8799)" };
	const setCookie = request.query.get("_t") === PORT_TOKEN;
	const subpath = request.params["*"] ?? "";
	const cleanQuery = new URLSearchParams(request.query);
	cleanQuery.delete("_t");
	cleanQuery.delete("_r");
	const qs = cleanQuery.toString();
	const prefix = `/x/${tastefullPlugin.name}/port/${port}/`;
	const upstreamUrl = `http://127.0.0.1:${port}/${subpath}${qs ? `?${qs}` : ""}`;

	const fwdHeaders = new Headers();
	for (const [k, v] of request.headers.entries()) {
		const low = k.toLowerCase();
		if (
			low === "host" ||
			low === "cookie" ||
			low === "connection" ||
			low === "accept-encoding" ||
			low === "content-length"
		) {
			continue;
		}
		fwdHeaders.set(k, v);
	}

	let bodyBuf: Uint8Array | undefined;
	if (request.method !== "GET" && request.method !== "HEAD") {
		const chunks: Uint8Array[] = [];
		let total = 0;
		for await (const chunk of request.body(8 * 1024 * 1024)) {
			chunks.push(chunk);
			total += chunk.byteLength;
		}
		if (total > 0) {
			bodyBuf = new Uint8Array(total);
			let off = 0;
			for (const c of chunks) {
				bodyBuf.set(c, off);
				off += c.byteLength;
			}
		}
	}

	let res: Response;
	try {
		res = await fetch(upstreamUrl, {
			method: request.method,
			headers: fwdHeaders,
			body: bodyBuf as unknown as BodyInit | undefined,
			redirect: "manual",
		});
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		return {
			kind: "html",
			status: 200,
			body: `<!doctype html><html><body style="margin:0;padding:24px;font-family:system-ui;background:#0f1117;color:#e5e7eb"><div style="border:1px solid #262b36;border-radius:10px;padding:16px;background:#161922"><strong style="color:#f59e0b">Live port :${port} is not listening right now</strong><p style="font-size:13px;opacity:.8;margin:8px 0 0">Start your dev server or Shiny app on <code>127.0.0.1:${port}</code> and click <strong>↻</strong> to reload.</p><p style="font-size:11px;opacity:.55;margin:8px 0 0;font-family:monospace">${msg}</p></div></body></html>`,
			headers: { ...portHeaders(request), "x-tastefull-port-offline": "1" },
		};
	}

	const loc = res.headers.get("location");
	if (res.status >= 300 && res.status < 400 && loc) {
		const rewritten = loc.startsWith("/") ? `${prefix}${loc.replace(/^\/+/, "")}` : loc;
		const redirectStatus = res.status === 303 || res.status === 307 ? res.status : 302;
		return { kind: "redirect", to: rewritten, status: redirectStatus };
	}

	const ct = res.headers.get("content-type") || "application/octet-stream";
	if (ct.toLowerCase().includes("text/html")) {
		const html = rewriteProxiedHtml(await res.text(), prefix);
		return { kind: "html", status: res.status, body: html, headers: portHeaders(request, setCookie) };
	}

	const buf = new Uint8Array(await res.arrayBuffer());
	const mime = ct.split(";")[0]?.trim() || "application/octet-stream";
	return {
		kind: "bytes",
		mime,
		size: buf.byteLength,
		inline: true,
		read: async (offset, length) => buf.subarray(offset, offset + length),
		headers: portHeaders(request, setCookie),
	};
}

function proxyPortSocket(socket: WebSocketHandle, request: HttpRequest): void {
	if (!isPortAuthorized(request)) {
		socket.close(1008, "unauthorized");
		return;
	}
	const port = parseProxyPort(request.params.port);
	if (!port) {
		socket.close(1008, "invalid port");
		return;
	}
	const subpath = request.params["*"] ?? "";
	const qs = request.query.toString();
	const wsUrl = `ws://127.0.0.1:${port}/${subpath}${qs ? `?${qs}` : ""}`;
	const proto = request.headers.get("sec-websocket-protocol");
	const protocols = proto
		? proto
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean)
		: undefined;
	const upstream = protocols && protocols.length > 0 ? new WebSocket(wsUrl, protocols) : new WebSocket(wsUrl);
	upstream.binaryType = "arraybuffer";

	const queued: Array<string | ArrayBuffer | Uint8Array> = [];

	socket.on("message", (data: unknown, isBinary?: boolean) => {
		const payload: string | Uint8Array = isBinary
			? data instanceof Uint8Array
				? data
				: new Uint8Array(data as ArrayBuffer)
			: typeof data === "string"
				? data
				: Buffer.isBuffer(data)
					? data.toString("utf8")
					: String(data);
		if (upstream.readyState === WebSocket.OPEN) {
			upstream.send(payload);
		} else if (upstream.readyState === WebSocket.CONNECTING) {
			queued.push(payload);
		}
	});

	upstream.addEventListener("open", () => {
		for (const item of queued.splice(0)) upstream.send(item);
	});

	upstream.addEventListener("message", (ev) => {
		if (socket.readyState !== 1) return;
		if (typeof ev.data === "string") {
			socket.send(ev.data);
		} else if (ev.data instanceof ArrayBuffer) {
			socket.send(new Uint8Array(ev.data));
		}
	});

	const closeBoth = (code = 1000) => {
		try {
			if (socket.readyState === 1 || socket.readyState === 0) socket.close(code);
		} catch {
			// ignore
		}
		try {
			if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) upstream.close();
		} catch {
			// ignore
		}
	};

	socket.on("close", () => closeBoth());
	socket.on("error", () => closeBoth(1011));
	upstream.addEventListener("close", (ev) => closeBoth(ev.code >= 1000 && ev.code < 5000 ? ev.code : 1000));
	upstream.addEventListener("error", () => closeBoth(1011));
}

const Batches = tastefullPlugin.table("batches", {
	version: 1,
	columns: {
		id: str(),
		title: str(),
		prompt: str(),
		itemsJson: str(), // JSON array of sketch / copy / question items
		responseJson: str(), // JSON of picks, editedCopy, pins, answers, note
		decision: str(), // "reviewing" | "iterate" | "build"
		createdAt: EpochMs,
		updatedAt: EpochMs,
	},
	key: ["id"],
});

const BatchObj = obj({
	id: str(),
	title: str(),
	prompt: str(),
	itemsJson: str(),
	responseJson: str(),
	decision: str(),
	createdAt: EpochMs,
	updatedAt: EpochMs,
});

const TastefullStore = tastefullPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		changes: queries(obj({ id: str(), updatedAt: EpochMs }), { all: obj({}) }),
		list: method(obj({}), arr(BatchObj)),
		get: method(obj({ id: str() }), nullable(BatchObj)),
		put: method(BatchObj, bool()),
		remove: method(obj({ id: str() }), bool()),
	},
});

const switches = tastefullPlugin.thingValue(
	TastefullToolsKind,
	"switches",
	switchesValue(TASTEFULL_SWITCHES),
);

function serializeBatch(row: {
	id: string;
	title: string;
	prompt: string;
	itemsJson: string;
	responseJson: string;
	decision: string;
	createdAt: number;
	updatedAt: number;
}) {
	let items: unknown[] = [];
	let response: Record<string, unknown> = {};
	try {
		items = JSON.parse(row.itemsJson || "[]");
	} catch {
		items = [];
	}
	try {
		response = JSON.parse(row.responseJson || "{}");
	} catch {
		response = {};
	}
	return {
		id: row.id,
		title: row.title,
		prompt: row.prompt,
		items,
		response,
		decision: row.decision,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

export default defineFacet((host) => {
	serveToolSwitches(host, TastefullToolsKind, TASTEFULL_SWITCHES, switches);

	host.serve(TastefullStore, (_params, self) => {
		const batches = self.table(Batches);
		return {
			changes: self.queries(
				batches,
				{ reads: ["id", "updatedAt"], map: ({ id, updatedAt }) => ({ id, updatedAt }) },
				{ all: () => query(Batches) },
			),
			list: (_args, ctx) =>
				self.tx(async (tx) => {
					const out = [];
					for await (const row of tx.rows(batches, query(Batches))) out.push(row);
					return out.sort((a, b) => b.updatedAt - a.updatedAt);
				}, ctx),
			get: ({ id }, ctx) => self.tx(async (tx) => (await tx.get(batches, { id })) ?? null, ctx),
			put: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(batches, row);
					return true;
				}, ctx),
			remove: ({ id }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(batches, { id });
					return true;
				}, ctx),
		};
	});

	host.serve(TastefullFeedbackHooks, {
		compose: (table: readonly TableItem<TastefullFeedbackHookContribution>[]) => table.map(({ value }) => value),
	});

	host.serve(
		Tastefull,
		(_params, _principal, _admitted, self) => {
			const store = self.get(TastefullStore, {});
			const changeRows = self.liveQuery(store.changes.all, {}, { first: 200 });
			const feedbackHooks = self.registry(TastefullFeedbackHooks);

			async function createBatchInternal(raw: Record<string, unknown>, ctx: Parameters<typeof store.put>[1]) {
				const now = epochNow();
				const id = uuidv7();
				const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : "UI Taste Batch";
				const prompt = typeof raw.prompt === "string" ? raw.prompt : "";
				const items = Array.isArray(raw.items) ? raw.items : [];
				const row = {
					id,
					title,
					prompt,
					itemsJson: JSON.stringify(items),
					responseJson: JSON.stringify({ picks: {}, editedCopy: {}, pins: {}, answers: {}, note: "" }),
					decision: "reviewing",
					createdAt: now,
					updatedAt: now,
				};
				await store.put(row, ctx);
				return serializeBatch(row);
			}

			return {
				rev: self.derive([changeRows], ([{ rows }]) =>
					`${rows.length}:${rows.reduce((m, r) => Math.max(m, r.updatedAt), 0)}`,
				),
				listBatches: async (_args, ctx) => {
					const list = await store.list({}, ctx);
					return {
						reply: JSON.stringify({
							portToken: PORT_TOKEN,
							batches: list.map((b) => ({
								id: b.id,
								title: b.title,
								decision: b.decision,
								updatedAt: b.updatedAt,
							})),
						}),
					};
				},
				getBatch: async ({ id }, ctx) => {
					const list = await store.list({}, ctx);
					const found = id ? list.find((b) => b.id === id) ?? null : list[0] ?? null;
					return { reply: JSON.stringify({ batch: found ? serializeBatch(found) : null }) };
				},
				createBatch: async ({ payload }, ctx) => {
					const parsed = JSON.parse(payload) as Record<string, unknown>;
					return { reply: JSON.stringify({ batch: await createBatchInternal(parsed, ctx) }) };
				},
				saveResponse: async ({ id, response, decision }, ctx) => {
					const existing = await store.get({ id }, ctx);
					if (!existing) throw new Error(`Batch '${id}' not found`);
					const updated = {
						...existing,
						responseJson: response,
						decision: decision || existing.decision,
						updatedAt: epochNow(),
					};
					await store.put(updated, ctx);
					const serialized = serializeBatch(updated);
					for (const hook of feedbackHooks.value ?? []) {
						try {
							await hook.onDecision({
								batchId: updated.id,
								title: updated.title,
								decision: updated.decision,
								response: serialized.response,
							});
						} catch {
							// isolate third-party hook failures
						}
					}
					return { reply: JSON.stringify({ batch: serialized }) };
				},
				deleteBatch: async ({ id }, ctx) => ({ ok: await store.remove({ id }, ctx) }),
				toolCall: async ({ action, args }, ctx) => {
					const a = args ? (JSON.parse(args) as Record<string, unknown>) : {};
					if (action === "present_batch") {
						const batch = await createBatchInternal(a, ctx);
						return {
							reply: JSON.stringify({
								batchId: batch.id,
								title: batch.title,
								itemCount: Array.isArray(batch.items) ? batch.items.length : 0,
								status: "presented_in_side_pane",
							}),
						};
					}
					if (action === "get_feedback") {
						const id = typeof a.batchId === "string" && a.batchId.trim() ? a.batchId.trim() : undefined;
						const list = await store.list({}, ctx);
						const found = id ? list.find((b) => b.id === id) ?? null : list[0] ?? null;
						if (!found) return { reply: JSON.stringify({ batch: null }) };
						return { reply: JSON.stringify({ batch: serializeBatch(found) }) };
					}
					if (action === "list_batches") {
						const list = await store.list({}, ctx);
						return {
							reply: JSON.stringify({
								batches: list.map((b) => ({
									id: b.id,
									title: b.title,
									decision: b.decision,
									updatedAt: b.updatedAt,
								})),
							}),
						};
					}
					throw new Error(`Unknown tastefull action: ${action}`);
				},
			};
		},
		{ admit: (_params, _principal, self) => self.derive([], () => allow({})) },
	);

	contribute(host, tastefullPlugin.id("sketch-http"), (self) => {
		const store = self.get(TastefullStore, {});
		self.contribute(Http, {
			routes: {
				[`GET /x/${tastefullPlugin.name}/sketch/:batchId/:itemId/:optId`]: {
					public: true,
					handler: async (request, ctx) => {
						const { batchId, itemId, optId } = request.params;
						if (!batchId || !itemId || !optId) return { kind: "error", status: 400 };
						const row = await store.get({ id: batchId }, ctx);
						if (!row) return { kind: "error", status: 404 };
						let items: Array<{ id?: string; options?: Array<{ id?: string; html?: string }> }> = [];
						try {
							items = JSON.parse(row.itemsJson || "[]");
						} catch {
							return { kind: "error", status: 500 };
						}
						const item = items.find((i) => i.id === itemId);
						const opt = item?.options?.find((o) => o.id === optId);
						if (!opt || typeof opt.html !== "string") return { kind: "error", status: 404 };
						return {
							kind: "html",
							body: opt.html,
							headers: sketchHeaders(request),
						};
					},
				},
				[`GET /x/${tastefullPlugin.name}/port/:port`]: { public: true, handler: (req) => proxyPortHttp(req) },
				[`GET /x/${tastefullPlugin.name}/port/:port/*`]: { public: true, handler: (req) => proxyPortHttp(req) },
				[`POST /x/${tastefullPlugin.name}/port/:port/*`]: { public: true, handler: (req) => proxyPortHttp(req) },
				[`PUT /x/${tastefullPlugin.name}/port/:port/*`]: { public: true, handler: (req) => proxyPortHttp(req) },
				[`PATCH /x/${tastefullPlugin.name}/port/:port/*`]: { public: true, handler: (req) => proxyPortHttp(req) },
				[`DELETE /x/${tastefullPlugin.name}/port/:port/*`]: { public: true, handler: (req) => proxyPortHttp(req) },
			},
			sockets: {
				[`/x/${tastefullPlugin.name}/port/:port`]: { public: true, handler: (socket, req) => proxyPortSocket(socket, req) },
				[`/x/${tastefullPlugin.name}/port/:port/*`]: { public: true, handler: (socket, req) => proxyPortSocket(socket, req) },
			},
		});
	});
});
