# Bio

**`pi-roam-bio`** — native [Pi Roam](https://pi.dev) bioinformatics substrate built on content-addressed storage (CAS), observed environment provenance receipts, crash-isolated DuckDB + DuckHTS, persistent R, and schema-driven genomic inspection.

Automatically extends **`pi-roam-quarto`** and **`pi-roam-tastefull`** via Chord registries when installed alongside them.

## Schema-Driven VCF/BCF Inspector & CAS Provenance

Running any SQL / DuckHTS query (`SELECT * FROM read_bcf('…')`) snapshots referenced input files into CAS (`~/.pi/bio/cas/sha256/...`), seals an observed `EnvDescriptor` + `RunReceipt`, and emits `application/vnd.pi-bio.vcf+json` (`pi-bio.vcf_dataset.v2`):

- **Zero hardcoded columns or sample names:** dynamically discovers all `INFO_*` and `FORMAT_<tag>_<sample>` fields from the result schema, and parses standard VEP `CSQ` / SnpEff `ANN` records when present.
- **Per-contig coordinate isolation:** each chromosome/contig renders on its own coordinate track (never mixing contigs onto one linear x-axis), with dynamic `Color` and `Y-axis` selectors and user-mapped Trio sample roles.
- **Byte-verified CAS receipts:** every run displays its `sha256` receipt digest and a **`Verify CAS`** button that re-hashes inputs and outputs on disk.

![Schema-driven per-contig VCF Inspector with verified CAS receipt](docs/bio-vcf-visualizer.png)

## Install in any Pi Roam

```bash
pi-roam plugin install git:github.com/sounkou-bioinfo/pi-roam-bio --yes
```

## Architecture & Cross-Plugin Extensions

- **Content-Addressed Byte Store (`cas.ts`):** Immutable `~/.pi/bio/cas/sha256/<ab>/<hex>` store with streaming `putFile()` (zero RAM buffering for large VCF/BCF/BAM/Parquet files), scoped `(scope, url)` ETag remote cache, byte-level `verify()`, and an authenticated HTTP 206 Range route (`GET /x/sounkou-bioinfo.bio/cas/:digest`) for streaming indexed genomic artifacts.
- **Observed Reproducibility Ledger (`reproducibility.ts`):** Canonical `EnvDescriptor` (`platform`, `node`, observed `duckdb` version + loaded `duckdb_extensions()`, `R`) and sealed `RunReceipt` (`codeDigest`, `envDigest`, `inputs`, `outputDigest`, `mediaDigests`), stored in CAS and Chord (`runs-v2`).
- **Crash-isolated DuckDB + DuckHTS worker (`bio-worker.mjs`):** Runs `@duckdb/node-api` in a dedicated persistent Node child process against `~/.pi/bio/science.duckdb` (auto-loads `duckhts.duckdb_extension` when available).
- **Session-isolated persistent R (`r-worker.R`):** Persistent R sessions with automatic `ragg` PNG plot capture returned to both UI and multimodal agent vision.
- **Pure-TypeScript Biomedical Evidence (`evidence.ts`):** Direct `fetch()` clients for **GeneBe (ACMG)**, **Open Targets GraphQL**, **GWAS Catalog REST**, **Europe PMC**, and **MyGene.info**.
- **Quarto Workbench Extension (`QuartoEngines` + `QuartoMediaRenderers`):** Registers **`Bio DuckHTS (science.duckdb)`** as a live cell execution engine and **`application/vnd.pi-bio.vcf+json`** as an inline media renderer in `pi-roam-quarto` with zero hard coupling.
- **Tastefull Extension (`TastefullCardRenderers`):** Registers **`kind: "vcf-locus"`** cards in `pi-roam-tastefull` for side-by-side dataset review.

## Agent Tools

| Tool | Purpose |
| --- | --- |
| `bio_tables` | Inspect tables, row counts, schemas, DuckDB version, and loaded extensions in `science.duckdb` |
| `bio_sql` | Execute DuckDB / DuckHTS SQL (`read_bcf`, `read_parquet`, …), snapshot inputs into CAS, and seal a `RunReceipt` |
| `bio_r_eval` / `bio_r_reset` | Run or reset a session-isolated persistent R worker with `ragg` PNG plot vision |
| `bio_evidence` | Query live `genebe` (ACMG), `opentargets`, `gwas`, `europepmc`, or `mygene` APIs |
| `bio_receipts` | List sealed CAS provenance receipts for recent runs |
| `bio_verify` | Re-hash and verify byte-level CAS integrity of a run's receipt, output, and snapshotted inputs |

## License

MIT
