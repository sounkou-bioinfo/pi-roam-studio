import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import { allow, contribute, defineFacet, uuidv7 } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { IGV_SWITCHES, IgvService, IgvToolsKind } from "./contract.ts";
import { igvPlugin } from "./plugin.ts";

const IGV_TOKEN = randomBytes(24).toString("hex");
const IGV_COOKIE = "pi_roam_igv_token";
const SNAPSHOT_DIR = join(homedir(), ".local", "share", "pi", "scratch", "igv");

export interface IgvTrackSpec {
	name: string;
	url: string;
	indexURL?: string;
	format?: string;
	type?: string;
	color?: string;
	displayMode?: "COLLAPSED" | "EXPANDED" | "SQUISHED";
	visibilityWindow?: number;
}

export interface IgvBrowserState {
	genome: string;
	locus: string;
	tracks: IgvTrackSpec[];
	rev: string;
	snapshotReqId?: string;
}

// Fast, CORS-enabled public 1000 Genomes HG00096 Exome BAM (~62x-95x coverage over TP53/BRCA1)
const PRESET_1000G_TRACKS: IgvTrackSpec[] = [
	{
		name: "1000G HG00096 Exome (BAM)",
		type: "alignment",
		format: "bam",
		url: "https://s3.amazonaws.com/1000genomes/phase3/data/HG00096/exome_alignment/HG00096.mapped.ILLUMINA.bwa.GBR.exome.20120522.bam",
		indexURL:
			"https://s3.amazonaws.com/1000genomes/phase3/data/HG00096/exome_alignment/HG00096.mapped.ILLUMINA.bwa.GBR.exome.20120522.bam.bai",
	},
];

function locateIgvMinJs(): string | null {
	try {
		const req = createRequire(pluginFile("package.json"));
		return req.resolve("igv/dist/igv.min.js");
	} catch {
		const fallback = "/root/pi-roam-studio/node_modules/igv/dist/igv.min.js";
		return existsSync(fallback) ? fallback : null;
	}
}

function rasterizeSvgToPng(svgText: string): Buffer {
	const req = createRequire(pluginFile("package.json"));
	let Resvg: any;
	try {
		({ Resvg } = req("@resvg/resvg-js"));
	} catch {
		({ Resvg } = req("/root/pi-roam-studio/plugins/quarto/node_modules/@resvg/resvg-js"));
	}
	const resvg = new Resvg(svgText, {
		fitTo: { mode: "width", value: 1200 },
		background: "#ffffff",
		font: { loadSystemFonts: true },
	});
	return Buffer.from(resvg.render().asPng());
}

const IGV_VIEW_CSP =
	"default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; font-src 'self' data:; connect-src 'self' https: data: blob:; worker-src 'self' blob:; frame-ancestors 'self'";

function renderIgvHostHtml(initialState: IgvBrowserState, igvScript: string, token: string): string {
	const safeJson = JSON.stringify(initialState).replace(/</g, "\\u003c");
	const safeScript = igvScript.replace(/<\/script/gi, "<\\/script");
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Pi Roam · IGV Genome Browser</title>
<style>
  html, body { margin: 0; padding: 0; background: #ffffff; color: #0f172a; font-family: system-ui, -apple-system, sans-serif; }
  #igv-root { padding: 6px; }
  #status { padding: 6px 10px; font-size: 12px; color: #475569; border-bottom: 1px solid #e2e8f0; background: #f8fafc; display: flex; justify-content: space-between; align-items: center; }
</style>
<script>${safeScript}</script>
</head>
<body>
<div id="status"><span id="status-text">Initializing IGV.js…</span><span id="status-locus" style="font-family:monospace"></span></div>
<div id="igv-root"></div>
<script>
(function () {
  const root = document.getElementById("igv-root");
  const statusText = document.getElementById("status-text");
  const statusLocus = document.getElementById("status-locus");
  const TOKEN = ${JSON.stringify(token)};
  let current = ${safeJson};
  let browser = null;
  let queue = Promise.resolve();

  async function mount(state) {
    statusText.textContent = "Loading " + state.genome + " @ " + state.locus + " (" + state.tracks.length + " track(s))…";
    statusLocus.textContent = state.locus;
    if (browser) {
      try { igv.removeBrowser(browser); } catch {}
      browser = null;
    }
    root.innerHTML = "";
    browser = await igv.createBrowser(root, {
      genome: state.genome,
      locus: state.locus,
      tracks: state.tracks
    });
    browser.on("locuschange", (frames) => {
      const loc = Array.isArray(frames) && frames[0] ? frames[0].locusSearchString : "";
      if (loc) {
        statusLocus.textContent = loc;
        try { window.parent.postMessage({ type: "igv:locus", locus: loc }, "*"); } catch {}
      }
    });
    statusText.textContent = state.genome + " · " + state.tracks.length + " track(s)";
  }

  function enqueue(fn) {
    queue = queue.then(fn).catch((err) => {
      statusText.textContent = "IGV error: " + (err && err.message ? err.message : String(err));
    });
    return queue;
  }

  function applyState(next) {
    if (!next) return;
    enqueue(async () => {
      const sameGenome = current && current.genome === next.genome;
      const sameTracks = current && JSON.stringify(current.tracks) === JSON.stringify(next.tracks);
      const sameLocus = current && current.locus === next.locus;
      if (browser && sameGenome && sameTracks && sameLocus) return;
      current = next;
      if (!browser || !sameGenome || !sameTracks) {
        await mount(next);
      } else if (next.locus) {
        statusLocus.textContent = next.locus;
        await browser.search(next.locus);
      }
    });
  }

  function sendSnapshot(reqId) {
    enqueue(async () => {
      if (!browser) await mount(current);
      // Give tracks a brief moment to finish painting
      await new Promise((r) => setTimeout(r, 800));
      const svg = browser.toSVG();
      await fetch("/x/${igvPlugin.name}/snapshot?_t=" + encodeURIComponent(TOKEN) + "&reqId=" + encodeURIComponent(reqId), {
        method: "POST",
        headers: { "Content-Type": "image/svg+xml" },
        body: svg
      });
    });
  }

  window.addEventListener("message", (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "igv:sync" && msg.state) {
      applyState(msg.state);
    } else if (msg.type === "igv:snapshot" && msg.reqId) {
      sendSnapshot(msg.reqId);
    }
  });

  enqueue(async () => {
    await mount(current);
    try { window.parent.postMessage({ type: "igv:ready" }, "*"); } catch {}
  });
})();
</script>
</body>
</html>`;
}

const switches = igvPlugin.thingValue(
	IgvToolsKind,
	"switches",
	{ ...switchesValue(IGV_SWITCHES), version: 2 },
);

export default defineFacet((host) => {
	serveToolSwitches(host, IgvToolsKind, IGV_SWITCHES, switches);

	let state: IgvBrowserState = {
		genome: "hg19",
		locus: "chr17:7,578,100-7,578,600",
		tracks: [...PRESET_1000G_TRACKS],
		rev: uuidv7(),
	};

	const pendingSnapshots = new Map<
		string,
		{ resolve: (svg: string) => void; reject: (err: Error) => void }
	>();

	function bump() {
		state = { ...state, rev: uuidv7() };
	}

	contribute(host, igvPlugin.id("http"), (self) => {
		let cachedJsText: string | null = null;
		function getIgvScript(): string {
			if (!cachedJsText) {
				const p = locateIgvMinJs();
				if (!p) throw new Error("igv.min.js not found");
				cachedJsText = readFileSync(p, "utf8");
			}
			return cachedJsText;
		}

		self.contribute(Http, {
			routes: {
				[`GET /x/${igvPlugin.name}/view`]: {
					public: true,
					handler: async (req) => {
						const qTok = req.query.get("_t") ?? "";
						const cookieHdr = req.headers.get("cookie") ?? "";
						const hasCookie = cookieHdr.includes(`${IGV_COOKIE}=${IGV_TOKEN}`);
						if (qTok !== IGV_TOKEN && !hasCookie) {
							return { kind: "error", status: 401, message: "Unauthorized" };
						}
						const csp =
							req.framer === undefined ? IGV_VIEW_CSP : `${IGV_VIEW_CSP} ${req.framer}`;
						const headers: Record<string, string> = {
							"Content-Security-Policy": csp,
							"X-Frame-Options": "SAMEORIGIN",
							"Cache-Control": "no-store",
						};
						if (qTok === IGV_TOKEN && !hasCookie) {
							headers["Set-Cookie"] = `${IGV_COOKIE}=${IGV_TOKEN}; Path=/x/${igvPlugin.name}/; HttpOnly; SameSite=Strict`;
						}
						return {
							kind: "html",
							status: 200,
							body: renderIgvHostHtml(state, getIgvScript(), IGV_TOKEN),
							headers,
						};
					},
				},
				[`POST /x/${igvPlugin.name}/snapshot`]: {
					public: true,
					handler: async (req) => {
						const qTok = req.query.get("_t") ?? "";
						const reqId = req.query.get("reqId") ?? "";
						if (qTok !== IGV_TOKEN || !reqId) {
							return { kind: "error", status: 401, message: "Unauthorized" };
						}
						const chunks: Uint8Array[] = [];
						if (req.body) {
							const reader = req.body.getReader();
							while (true) {
								const { done, value } = await reader.read();
								if (done) break;
								if (value) chunks.push(value);
							}
						}
						const svg = Buffer.concat(chunks).toString("utf8");
						const waiter = pendingSnapshots.get(reqId);
						if (waiter) {
							pendingSnapshots.delete(reqId);
							waiter.resolve(svg);
						}
						return { kind: "json", status: 200, body: { ok: true } };
					},
				},
				[`GET /x/${igvPlugin.name}/image/:file`]: async (req) => {
					const name = basename(req.params.file ?? "");
					if (!name.endsWith(".png")) return { kind: "error", status: 400, message: "Invalid image" };
					const full = join(SNAPSHOT_DIR, name);
					if (!existsSync(full)) return { kind: "error", status: 404, message: "Not found" };
					const data = readFileSync(full);
					return {
						kind: "bytes",
						body: new Uint8Array(data),
						mime: "image/png",
						headers: { "cache-control": "private, max-age=3600" },
					};
				},
			},
		});
	});

	host.serve(
		IgvService,
		() => ({
			getState: async () => ({ reply: JSON.stringify({ ...state, token: IGV_TOKEN }) }),
			updateLocus: async ({ locus }) => {
				const trimmed = locus.trim();
				if (trimmed && trimmed !== state.locus) {
					state = { ...state, locus: trimmed };
				}
				return { reply: JSON.stringify(state) };
			},
			captureSnapshot: async () => {
				const reqId = uuidv7();
				state = { ...state, snapshotReqId: reqId, rev: uuidv7() };
				const svg = await new Promise<string>((resolvePromise, rejectPromise) => {
					const timer = setTimeout(() => {
						pendingSnapshots.delete(reqId);
						rejectPromise(new Error("Timed out waiting for live IGV browser snapshot (is the IGV side pane open?)"));
					}, 20_000);
					pendingSnapshots.set(reqId, {
						resolve: (s) => {
							clearTimeout(timer);
							resolvePromise(s);
						},
						reject: (e) => {
							clearTimeout(timer);
							rejectPromise(e);
						},
					});
				});
				mkdirSync(SNAPSHOT_DIR, { recursive: true });
				const png = rasterizeSvgToPng(svg);
				const file = `igv-${reqId}.png`;
				const fullPath = join(SNAPSHOT_DIR, file);
				writeFileSync(fullPath, png);
				return {
					ok: "true",
					path: fullPath,
					mimeType: "image/png",
					dataBase64: png.toString("base64"),
					genome: state.genome,
					locus: state.locus,
				};
			},
			dispatch: async ({ action, args: rawArgs }) => {
				let a: Record<string, unknown> = {};
				try {
					a = rawArgs ? (JSON.parse(rawArgs) as Record<string, unknown>) : {};
				} catch {
					a = {};
				}

				if (action === "igv_state") {
					return { reply: JSON.stringify(state) };
				}
				if (action === "igv_open") {
					const preset = typeof a.preset === "string" ? a.preset : undefined;
					if (preset === "1000g-tp53") {
						state = {
							genome: "hg19",
							locus: "chr17:7,578,100-7,578,600",
							tracks: [...PRESET_1000G_TRACKS],
							rev: state.rev,
						};
					} else if (preset === "1000g-brca1") {
						state = {
							genome: "hg19",
							locus: "chr17:41,243,800-41,244,400",
							tracks: [...PRESET_1000G_TRACKS],
							rev: state.rev,
						};
					} else {
						const genome = typeof a.genome === "string" && a.genome.trim() ? a.genome.trim() : state.genome;
						const locus = typeof a.locus === "string" && a.locus.trim() ? a.locus.trim() : state.locus;
						state = { ...state, genome, locus };
					}
					bump();
					return { reply: JSON.stringify(state) };
				}
				if (action === "igv_goto") {
					const locus = typeof a.locus === "string" ? a.locus.trim() : "";
					if (!locus) throw new Error("igv_goto requires locus");
					state = { ...state, locus };
					bump();
					return { reply: JSON.stringify(state) };
				}
				if (action === "igv_load_track") {
					const name = typeof a.name === "string" ? a.name.trim() : "";
					const url = typeof a.url === "string" ? a.url.trim() : "";
					if (!name || !url) throw new Error("igv_load_track requires name and url");
					const spec: IgvTrackSpec = {
						name,
						url,
						...(typeof a.indexURL === "string" && a.indexURL.trim() ? { indexURL: a.indexURL.trim() } : {}),
						...(typeof a.format === "string" && a.format.trim() ? { format: a.format.trim() } : {}),
						...(typeof a.type === "string" && a.type.trim() ? { type: a.type.trim() } : {}),
						...(typeof a.color === "string" && a.color.trim() ? { color: a.color.trim() } : {}),
						...(a.displayMode === "COLLAPSED" || a.displayMode === "EXPANDED" || a.displayMode === "SQUISHED"
							? { displayMode: a.displayMode }
							: {}),
					};
					const nextTracks = [...state.tracks.filter((t) => t.name !== name), spec];
					state = { ...state, tracks: nextTracks };
					bump();
					return { reply: JSON.stringify(state) };
				}
				if (action === "igv_remove_track") {
					const name = typeof a.name === "string" ? a.name.trim() : "";
					state = { ...state, tracks: state.tracks.filter((t) => t.name !== name) };
					bump();
					return { reply: JSON.stringify(state) };
				}
				if (action === "igv_clear_tracks") {
					state = { ...state, tracks: [] };
					bump();
					return { reply: JSON.stringify(state) };
				}
				throw new Error(`Unknown IGV action: ${action}`);
			},
		}),
		{ admit: (_params, _principal, s) => s.derive([], () => allow({})) },
	);
});
