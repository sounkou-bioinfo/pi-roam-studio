# Design Decisions — `pi-roam-studio`

Architectural and taste decisions for consolidating the `pi-roam-*` scientific workbench plugins into one multi-plugin Pi Roam monorepo.

---

## 1. Multi-plugin monorepo using Pi Roam's native `chord.plugins` manifest
- **Category:** Architecture + Taste
- **Decision:** Consolidate `plugins/cas`, `plugins/quarto`, `plugins/tastefull`, and `plugins/bio` (plus future `plugins/ducknng` and `plugins/nav`) into `pi-roam-studio` with `"chord": { "plugins": [...] }` in root `package.json`.
- **Alternatives considered:**
  1. Maintain 5+ separate single-plugin git repositories (`pi-roam-cas`, `pi-roam-quarto`, `pi-roam-tastefull`, `pi-roam-bio`, `pi-bioroam`).
  2. Merge everything into one monolithic plugin with one `plugin.json`.
- **Rationale:** Separate repos create cross-contract drift and duplicated lint/test/build setups; a single monolithic plugin loses independent enable/disable switches. Pi Roam's `chord.plugins` gives both: one repo/CI/lint surface with independently toggleable plugins.
- **Trade-offs:** Slightly larger repo footprint (demo media/screenshots live under each plugin's `docs/`).
- **Reversibility:** Trivial — every folder under `plugins/*` remains a valid standalone Pi Roam plugin.

## 2. Strict `pi-roam-*` naming convention
- **Category:** Design taste
- **Decision:** Name the umbrella repo **`pi-roam-studio`** (not `roam-studio`), matching Pi Roam's community plugin naming convention.
- **Alternatives considered:** `roam-studio`, `pi-bioroam`.
- **Rationale:** Immediate ecosystem clarity (`pi-roam-*`) while keeping bioinformatics (`profiles/bioroam` + `plugins/bio`) as a domain profile built on top of the general-purpose studio rather than a parallel fork.
- **Trade-offs:** None.
- **Reversibility:** Trivial.

## 3. Clean authority separation across `cas`, `quarto`, `tastefull`, and `bio`
- **Category:** Technical necessity
- **Decision:**
  - `plugins/cas` owns immutable `sha256` bytes on disk, Chord receipt/remote-cache tables, receipt-rooted GC, and HTTP 206 Range serving.
  - `plugins/quarto` owns `.qmd` documents, polyglot execution (`QuartoEngines`), media rendering (`QuartoMediaRenderers`), and cell actions (`QuartoCellActions`).
  - `plugins/tastefull` owns sandboxed HTML previews, authenticated HTTP+WebSocket live port proxying (Shiny/Vite/Quarto autoreload), `📍` visual pins, and `TastefullCardRenderers`.
  - `plugins/bio` owns domain-only bioinformatics (DuckHTS/DuckVEP/DuckSassy, schema-driven per-contig VCF/BCF inspection, evidence/ontology grounding) with **no standalone Home app** — extending Quarto and Tastefull via Chord registries.
- **Alternatives considered:** Giving every domain plugin its own standalone Home app, CAS store, and R worker.
- **Rationale:** Eliminates duplicate mini-IDEs and keeps every authority single-owned.
- **Reversibility:** Low cost — registries decouple producers from consumers.

## 4. Planned compute & resolver evolution (`plugins/ducknng` + `ncurl` fanout)
- **Category:** Architecture (roadmap)
- **Decision:** Target `ducknng` over NNG as the shared persistent R / DuckDB compute transport and host-injected `ncurl` fanout/retry profiles for biomedical resolvers (materializing straight into CAS + DuckDB tables instead of returning raw JSON to LLM context).
- **Alternatives considered:** Keeping ad-hoc `Rscript` stdin/stdout JSON workers and direct TypeScript `fetch()` wrappers.
- **Rationale:** Decouples persistent R kernels from Node, enables remote/HPC compute over NNG, and makes remote API annotations SQL-joinable with DuckHTS tables.
- **Reversibility:** Additive — plugs directly into `QuartoEngines`.
