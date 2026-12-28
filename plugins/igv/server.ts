import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pluginFile } from "@earendil-works/chord/plugins";
import { allow, contribute, defineFacet, uuidv7 } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { IGV_SWITCHES, IgvService, IgvToolsKind } from "./contract.ts";
import { igvPlugin } from "./plugin.ts";

const IGV_TOKEN = randomBytes(24).toString("hex");
const IGV_COOKIE = "pi_roam_igv_token";

export interface IgvTrackSpec {
	name: string;
	url: string;
	indexURL?: string;
	format?: string;
	type?: string;
	color?: string;
	displayMode?: "COLLAPSED" | "EXPANDED" | "SQUISHED";
}

export interface IgvBrowserState {
	genome: string;
	locus: string;
	tracks: IgvTrackSpec[];
	rev: string;
}

const PRESET_1000G_TRACKS: IgvTrackSpec[] = [
	{
		name: "1000G HG00096 Exome (BAM)",
		type: "alignment",
		format: "bam",
		url: "https://s3.amazonaws.com/1000genomes/phase3/data/HG00096/exome_alignment/HG00096.mapped.ILLUMINA.bwa.GBR.exome.20120522.bam",
		indexURL:
			"https://s3.amazonaws.com/1000genomes/phase3/data/HG00096/exome_alignment/HG00096.mapped.ILLUMINA.bwa.GBR.exome.20120522.bam.bai",
	},
	{
		name: "1000G Phase 3 chr17 (VCF)",
		type: "variant",
		format: "vcf",
		url: "https://s3.amazonaws.com/1000genomes/release/20130502/ALL.chr17.phase3_shapeit2_mvncall_integrated_v5a.20130502.genotypes.vcf.gz",
		indexURL:
			"https://s3.amazonaws.com/1000genomes/release/20130502/ALL.chr17.phase3_shapeit2_mvncall_integrated_v5a.20130502.genotypes.vcf.gz.tbi",
		displayMode: "COLLAPSED",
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

const IGV_VIEW_CSP =
	"default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; font-src 'self' data:; connect-src 'self' https: data: blob:; worker-src 'self' blob:; frame-ancestors 'self'";

function renderIgvHostHtml(initialState: IgvBrowserState): string {
	const safeJson = JSON.stringify(initialState).replace(/</g, "\\u003c");
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Pi Roam · IGV Genome Browser</title>
<style>
  html, body { margin: 0; padding: 0; background: #ffffff; color: #0f172a; font-family: system-ui, -apple-system, sans-serif; }
  #igv-root { padding: 8px; }
  #status { padding: 6px 10px; font-size: 12px; color: #475569; border-bottom: 1px solid #e2e8f0; background: #f8fafc; display: flex; justify-content: space-between; align-items: center; }
</style>
<script src="/x/${igvPlugin.name}/igv.min.js"></script>
</head>
<body>
<div id="status"><span id="status-text">Initializing IGV.js…</span><span id="status-locus" style="font-family:monospace"></span></div>
<div id="igv-root"></div>
<script>
(async function () {
  const root = document.getElementById("igv-root");
  const statusText = document.getElementById("status-text");
  const statusLocus = document.getElementById("status-locus");
  let current = ${safeJson};
  let browser = null;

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

  async function applyState(next) {
    if (!next) return;
    const sameGenome = current && current.genome === next.genome;
    const sameTracks = current && JSON.stringify(current.tracks) === JSON.stringify(next.tracks);
    current = next;
    if (!browser || !sameGenome || !sameTracks) {
      await mount(next);
    } else if (next.locus) {
      statusLocus.textContent = next.locus;
      await browser.search(next.locus);
    }
  }

  window.addEventListener("message", (ev) => {
    const msg = ev.data;
    if (msg && msg.type === "igv:sync" && msg.state) {
      applyState(msg.state).catch((err) => {
        statusText.textContent = "IGV error: " + (err && err.message ? err.message : String(err));
      });
    }
  });

  try {
    await mount(current);
    try { window.parent.postMessage({ type: "igv:ready" }, "*"); } catch {}
  } catch (err) {
    statusText.textContent = "IGV failed: " + (err && err.message ? err.message : String(err));
  }
})();
</script>
</body>
</html>`;
}

const switches = igvPlugin.thingValue(
	IgvToolsKind,
	"switches",
	switchesValue(IGV_SWITCHES),
);

export default defineFacet((host) => {
	serveToolSwitches(host, IgvToolsKind, IGV_SWITCHES, switches);

	let state: IgvBrowserState = {
		genome: "hg19",
		locus: "chr17:7,577,000-7,579,500",
		tracks: [...PRESET_1000G_TRACKS],
		rev: uuidv7(),
	};

	const revListeners = new Set<(rev: string) => void>();
	function bump() {
		state = { ...state, rev: uuidv7() };
		for (const fn of revListeners) fn(state.rev);
	}

	contribute(host, igvPlugin.id("http"), (self) => {
		let cachedJs: Uint8Array | null = null;
		self.contribute(Http, {
			routes: {
				[`GET /x/${igvPlugin.name}/igv.min.js`]: {
					public: true,
					handler: async () => {
						if (!cachedJs) {
							const p = locateIgvMinJs();
							if (!p) return { kind: "error", status: 404, message: "igv.min.js not found" };
							cachedJs = new Uint8Array(readFileSync(p));
						}
						return {
							kind: "bytes",
							body: cachedJs,
							contentType: "application/javascript; charset=utf-8",
							headers: { "cache-control": "public, max-age=86400" },
						};
					},
				},
				[`GET /x/${igvPlugin.name}/view`]: {
					public: true,
					handler: async (req) => {
						const url = new URL(req.url, "http://localhost");
						const qTok = url.searchParams.get("_t") ?? "";
						const cookieHdr = req.headers.get("cookie") ?? "";
						const hasCookie = cookieHdr.includes(`${IGV_COOKIE}=${IGV_TOKEN}`);
						if (qTok !== IGV_TOKEN && !hasCookie) {
							return { kind: "error", status: 401, message: "Unauthorized" };
						}
						const headers: Record<string, string> = {
							"content-security-policy": IGV_VIEW_CSP,
							"cache-control": "no-store",
						};
						if (qTok === IGV_TOKEN && !hasCookie) {
							headers["set-cookie"] = `${IGV_COOKIE}=${IGV_TOKEN}; Path=/x/${igvPlugin.name}/; HttpOnly; SameSite=Strict`;
						}
						return {
							kind: "html",
							status: 200,
							body: renderIgvHostHtml(state),
							headers,
						};
					},
				},
			},
		});
	});

	host.serve(
		IgvService,
		(_params, _principal, _admitted, objSelf) => {
			const rev = objSelf.state("rev", state.rev);
			const listener = (r: string) => rev.set(r);
			revListeners.add(listener);
			objSelf.onDispose?.(() => revListeners.delete(listener));

			return {
				rev,
				getState: async () => ({ reply: JSON.stringify({ ...state, token: IGV_TOKEN }) }),
				updateLocus: async ({ locus }) => {
					const trimmed = locus.trim();
					if (trimmed && trimmed !== state.locus) {
						state = { ...state, locus: trimmed };
					}
					return { reply: JSON.stringify(state) };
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
								locus: "chr17:7,577,000-7,579,500",
								tracks: [...PRESET_1000G_TRACKS],
								rev: state.rev,
							};
						} else if (preset === "1000g-brca1") {
							state = {
								genome: "hg19",
								locus: "chr17:41,243,000-41,246,500",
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
			};
		},
		{ admit: (_params, _principal, s) => s.derive([], () => allow({})) },
	);
});
