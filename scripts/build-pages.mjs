import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const REPO_URL = "https://github.com/sounkou-bioinfo/pi-roam-studio";
const PLUGINS = [
	{
		dir: "plugins/cas",
		category: "Provenance & Storage",
		preview: "plugins/cas/docs/cas-literate-demo-1.png",
		highlights: ["Immutable sha256 CAS-of-bytes", "Chord receipt & ETag tables", "HTTP 206 Range serving", "Receipt-rooted GC"],
	},
	{
		dir: "plugins/quarto",
		category: "Notebooks & Science",
		preview: "plugins/quarto/docs/demo-poster.png",
		highlights: ["Local R 4.6 + ragg plots", "Crash-isolated DuckDB + ggsql-wasm", "Colab GPU REST", "QuartoEngines / MediaRenderers"],
	},
	{
		dir: "plugins/tastefull",
		category: "Visual Critique & Live Apps",
		preview: "plugins/tastefull/docs/tastefull-live-shiny.png",
		highlights: ["Sandboxed HTML A/B sketches", "HTTP+WebSocket live port proxy (Shiny/Vite)", "📍 Visual pins steering Chat", "TastefullCardRenderers"],
	},
	{
		dir: "plugins/bio",
		category: "Bioinformatics",
		preview: "plugins/bio/docs/bio-vcf-visualizer.png",
		highlights: ["DuckHTS read_bcf() SQL", "Schema-driven per-contig VCF inspector", "GeneBe ACMG / Open Targets / GWAS", "Extends Quarto & Tastefull"],
	},
];

mkdirSync(join(ROOT, "data"), { recursive: true });
mkdirSync(join(ROOT, "docs", "assets"), { recursive: true });

const catalog = PLUGINS.map((meta) => {
	const pj = JSON.parse(readFileSync(join(ROOT, meta.dir, "plugin.json"), "utf8"));
	let assetName = "";
	if (meta.preview && existsSync(join(ROOT, meta.preview))) {
		assetName = `${meta.dir.split("/").pop()}.png`;
		copyFileSync(join(ROOT, meta.preview), join(ROOT, "docs", "assets", assetName));
	}
	return {
		name: pj.name,
		title: pj.title,
		version: pj.version,
		description: pj.description,
		requires: pj.requires || [],
		category: meta.category,
		path: meta.dir,
		repoUrl: `${REPO_URL}/tree/main/${meta.dir}`,
		installAll: "pi-roam plugin install git:github.com/sounkou-bioinfo/pi-roam-studio --yes",
		installSingle: `git clone ${REPO_URL}.git && pi-roam plugin install ./pi-roam-studio/${meta.dir} --yes`,
		toggleCmd: `pi-roam plugin on ${pj.name}`,
		highlights: meta.highlights,
		preview: assetName ? `assets/${assetName}` : null,
	};
});

writeFileSync(join(ROOT, "data", "plugins.json"), `${JSON.stringify({ repository: REPO_URL, plugins: catalog }, null, 2)}\n`);

const cardsHtml = catalog
	.map(
		(p) => `
    <article class="card" data-plugin="${p.name}" data-text="${(p.name + " " + p.title + " " + p.description + " " + p.category).toLowerCase().replace(/"/g, "")}">
      <div class="card-head">
        <div>
          <span class="cat">${p.category}</span>
          <h2><a href="${p.repoUrl}" target="_blank" rel="noopener">${p.title}</a></h2>
          <code class="pkg">${p.name} · v${p.version}</code>
        </div>
        <label class="pick"><input type="checkbox" class="sel" value="${p.name}" checked /> Select</label>
      </div>
      <p class="desc">${p.description}</p>
      ${p.preview ? `<img src="${p.preview}" alt="${p.title} preview" loading="lazy" />` : ""}
      <ul class="tags">${p.highlights.map((h) => `<li>${h}</li>`).join("")}</ul>
      <div class="reqs">Requires: ${(p.requires.length ? p.requires : ["none"]).map((r) => `<code>${r}</code>`).join(" ")}</div>
      <div class="cmd-row">
        <code>pi-roam plugin install ./pi-roam-studio/${p.path} --yes</code>
        <button type="button" onclick="copyText('git clone ${REPO_URL}.git && pi-roam plugin install ./pi-roam-studio/${p.path} --yes', this)">Copy</button>
      </div>
    </article>`,
	)
	.join("\n");

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Pi Roam Studio — Plugin Catalog</title>
  <style>
    :root { color-scheme: dark; --bg:#0b0e14; --card:#131823; --border:#252d3d; --text:#e5e7eb; --muted:#94a3b8; --accent:#3b82f6; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
    header { max-width: 1120px; margin: 0 auto; padding: 36px 20px 20px; }
    h1 { margin: 0 0 8px; font-size: 32px; letter-spacing: -0.02em; }
    .sub { color: var(--muted); max-width: 760px; margin: 0 0 20px; }
    .builder { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 16px; margin-bottom: 18px; }
    .builder-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }
    .cmd { display: block; background: #090c12; border: 1px solid #1e2636; border-radius: 8px; padding: 10px 12px; font-family: ui-monospace, monospace; font-size: 12px; overflow-x: auto; white-space: pre-wrap; color: #93c5fd; }
    .toolbar { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 12px; }
    input[type="search"] { flex: 1; min-width: 220px; background: var(--card); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 8px 12px; font-size: 14px; }
    button { background: var(--accent); color: #fff; border: 0; border-radius: 7px; padding: 7px 13px; font-weight: 600; cursor: pointer; font-size: 12px; }
    button.ghost { background: #1e2636; color: var(--text); }
    main { max-width: 1120px; margin: 0 auto; padding: 0 20px 48px; display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 18px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 18px; display: flex; flex-direction: column; gap: 10px; }
    .card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
    .card h2 { margin: 4px 0 2px; font-size: 19px; }
    .card h2 a { color: #f8fafc; text-decoration: none; }
    .card h2 a:hover { text-decoration: underline; }
    .cat { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #60a5fa; font-weight: 700; }
    .pkg { font-size: 12px; color: var(--muted); }
    .pick { font-size: 12px; color: var(--muted); display: flex; align-items: center; gap: 5px; cursor: pointer; }
    .desc { margin: 0; font-size: 14px; color: #cbd5e1; }
    .card img { width: 100%; border-radius: 8px; border: 1px solid #1f2735; }
    .tags { display: flex; flex-wrap: wrap; gap: 6px; list-style: none; padding: 0; margin: 0; }
    .tags li { font-size: 11px; background: #0f141e; border: 1px solid #242d3e; border-radius: 999px; padding: 3px 9px; color: #cbd5e1; }
    .reqs { font-size: 12px; color: var(--muted); }
    .reqs code { background: #0f141e; padding: 1px 5px; border-radius: 4px; }
    .cmd-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; background: #090c12; border: 1px solid #1e2636; border-radius: 8px; padding: 7px 10px; }
    .cmd-row code { font-size: 11px; color: #cbd5e1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    footer { max-width: 1120px; margin: 0 auto; padding: 0 20px 36px; color: var(--muted); font-size: 13px; }
    footer a { color: #93c5fd; }
  </style>
</head>
<body>
  <header>
    <h1>Pi Roam Studio</h1>
    <p class="sub">Composable scientific computing, provenance CAS, polyglot Quarto notebooks, live Shiny/web previews, and bioinformatics plugins for <strong>Pi Roam</strong>. Install the whole monorepo or cherry-pick individual plugins.</p>
    <div class="builder">
      <div class="builder-head">
        <strong>Install Command Builder</strong>
        <button type="button" onclick="copyText(document.getElementById('builtCmd').textContent, this)">Copy Command</button>
      </div>
      <code id="builtCmd" class="cmd">pi-roam plugin install git:github.com/sounkou-bioinfo/pi-roam-studio --yes</code>
    </div>
    <div class="toolbar">
      <input id="q" type="search" placeholder="Filter plugins by name, category, or capability…" oninput="filterCards()" />
      <a href="${REPO_URL}" target="_blank" rel="noopener"><button type="button" class="ghost">GitHub Repo</button></a>
      <a href="${REPO_URL}/blob/main/DESIGN-DECISIONS.md" target="_blank" rel="noopener"><button type="button" class="ghost">Design Decisions</button></a>
    </div>
  </header>
  <main id="grid">${cardsHtml}</main>
  <footer>
    Catalog data: <a href="${REPO_URL}/blob/main/data/plugins.json"><code>data/plugins.json</code></a> · Compatible with <a href="https://github.com/exomoon0/pi-roam-directory">Pi Roam Directory</a> conventions · MIT License.
  </footer>
  <script>
    const ALL = ${JSON.stringify(catalog.map((p) => p.name))};
    function updateCmd() {
      const picked = Array.from(document.querySelectorAll('.sel:checked')).map(el => el.value);
      const off = ALL.filter(n => !picked.includes(n));
      let cmd = 'pi-roam plugin install git:github.com/sounkou-bioinfo/pi-roam-studio --yes';
      if (off.length > 0 && picked.length > 0) {
        cmd += ' && pi-roam plugin off ' + off.join(' ');
      }
      document.getElementById('builtCmd').textContent = picked.length === 0 ? '# Select at least one plugin below' : cmd;
    }
    document.querySelectorAll('.sel').forEach(el => el.addEventListener('change', updateCmd));
    function filterCards() {
      const q = document.getElementById('q').value.trim().toLowerCase();
      document.querySelectorAll('.card').forEach(c => {
        c.style.display = !q || c.dataset.text.includes(q) ? '' : 'none';
      });
    }
    function copyText(text, btn) {
      navigator.clipboard.writeText(text).then(() => {
        const orig = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => btn.textContent = orig, 1200);
      });
    }
  </script>
</body>
</html>
`;

writeFileSync(join(ROOT, "docs", "index.html"), html);
console.log(`Generated data/plugins.json (${catalog.length} plugins) and docs/index.html`);
