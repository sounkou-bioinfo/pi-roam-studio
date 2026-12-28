# Pi Roam Studio <img src="docs/assets/hex-sticker.svg" align="right" width="128" alt="pi-roam-studio hex sticker" />

**`pi-roam-studio`** — a multi-plugin [Pi Roam](https://pi.dev) monorepo
uniting reproducible scientific computing, polyglot Quarto notebooks,
content-addressed provenance, live Shiny/web previews, and
bioinformatics extensions under one roof.

> This `README.md` is a **literate document** rendered directly from
> [`README.qmd`](README.qmd) via Quarto (`make readme`).

## Architecture

``` mermaid
flowchart LR
  CAS["plugins/cas\nsha256 CAS · Chord Receipts · HTTP 206 Range"]
  Quarto["plugins/quarto\n.qmd Workbench · R · DuckDB · ggsql · Colab"]
  Taste["plugins/tastefull\nLive Shiny/Port Proxy · 📍 Pins · A/B"]
  Bio["plugins/bio\nDuckHTS · Schema VCF · GeneBe / Open Targets"]
  Chord["Pi Roam + Chord\nMultiplayer UI · Auth · Memory · Connections"]

  CAS <--> Bio
  CAS <--> Quarto
  Bio -->|"QuartoEngines + QuartoMediaRenderers"| Quarto
  Bio -->|"TastefullCardRenderers"| Taste
  Quarto <--> Chord
  Taste <--> Chord
  Bio <--> Chord
```

## Plugins in this Monorepo (`chord.plugins`)

| Plugin | Path | Role |
|----|----|----|
| **`sounkou-bioinfo.cas`** | [`plugins/cas`](plugins/cas) | Headless `sha256` CAS byte store, Chord `receipts` + scoped `(scope, url)` `remote-cache`, receipt-rooted GC, and HTTP 206 Range serving |
| **`sounkou-bioinfo.quarto`** | [`plugins/quarto`](plugins/quarto) | SolveIt-style polyglot `.qmd` Workbench (Local R, crash-isolated DuckDB, `ggsql-wasm`, Colab GPU, diffs, `quarto render`, and `QuartoEngines` / `QuartoMediaRenderers` / `QuartoCellActions`) |
| **`sounkou-bioinfo.tastefull`** | [`plugins/tastefull`](plugins/tastefull) | Sandboxed HTML sketches, authenticated HTTP+WebSocket live port proxy (R Shiny / Vite / Quarto autoreload), `📍` visual pins, and `TastefullCardRenderers` / `TastefullFeedbackHooks` |
| **`sounkou-bioinfo.bio`** | [`plugins/bio`](plugins/bio) | Bioinformatics domain layer (DuckHTS `read_bcf()`, schema-driven per-contig VCF/BCF inspector, GeneBe ACMG / Open Targets / GWAS / Europe PMC / MyGene, extending Quarto & Tastefull) |

## Live Verification Summary

| Plugin | Version | Path | Description |
|:---|:---|:---|:---|
| sounkou-bioinfo.cas | 0.1.0 | plugins/cas | Generic content-addressed byte store (sha256), HTTP 206 Range serving, and obs |
| sounkou-bioinfo.quarto | 0.1.0 | plugins/quarto | SolveIt-style polyglot Quarto (.qmd) Workbench for Pi Roam: persistent Local R |
| sounkou-bioinfo.tastefull | 0.1.0 | plugins/tastefull | Pick UI sketches, edit copy inline, pin visual comments, and answer taste ques |
| sounkou-bioinfo.bio | 1.0.0 | plugins/bio | Bioinformatics substrate for Pi Roam: crash-isolated DuckDB + DuckHTS scientif |

## Previews

| Polyglot Quarto `.qmd` Workbench + `ggsql` + R | Live R Shiny + `📍` Visual Pin Steering in Tastefull | Schema-Driven Per-Contig VCF + Verified CAS |
|----|----|----|
| ![CAS literate benchmark](plugins/cas/docs/cas-literate-demo-1.png) | ![Live Shiny in Tastefull](plugins/tastefull/docs/tastefull-live-shiny.png) | ![Schema-driven VCF + CAS](plugins/bio/docs/bio-vcf-visualizer.png) |

## Install in any Pi Roam

Every plugin ships with `"default": "off"`, so installing this
repository populates **Settings → Plugins → Yours** as an opt-in
catalogue where you switch on only the plugins you want — live, without
restarting Pi Roam.

Browse the interactive catalog & command builder at
**[sounkou-bioinfo.github.io/pi-roam-studio](https://sounkou-bioinfo.github.io/pi-roam-studio/)**
(generated from [`data/plugins.json`](data/plugins.json)).

``` bash
pi-roam plugin install git:github.com/sounkou-bioinfo/pi-roam-studio --yes
pi-roam plugin on sounkou-bioinfo.cas sounkou-bioinfo.quarto sounkou-bioinfo.tastefull sounkou-bioinfo.bio
```

Or declaratively in `pi.json`:

``` json
{
  "plugins": {
    "sources": ["git:github.com/sounkou-bioinfo/pi-roam-studio"],
    "on": ["sounkou-bioinfo.cas", "sounkou-bioinfo.quarto"]
  }
}
```

## Development & Design Decisions

``` bash
make test    # Run CAS & provenance unit tests
make check   # Validate all plugins with pi-roam plugin check
make readme  # Re-render README.md from README.qmd via Quarto
make shiny   # Run profiles/bioroam/cases/trio-shiny/app.R on :3838
```

See [`DESIGN-DECISIONS.md`](DESIGN-DECISIONS.md) (and
[`plugins/cas/DESIGN-DECISIONS.md`](plugins/cas/DESIGN-DECISIONS.md))
for the full design and taste decision logs.

## License

MIT
