# Design Decisions — `pi-roam-cas`

A running log of architectural and taste decisions left open during the design and implementation of `pi-roam-cas`. Each entry distinguishes **technical necessity** from **design taste**, lists alternatives considered, trade-offs, and reversibility.

---

## 1. Split storage: immutable bytes on disk, mutable metadata in Chord tables
- **Category:** Technical necessity + Architecture
- **Decision:** Store immutable blob bytes on the local filesystem (`~/.pi/cas/sha256/<ab>/<hex>`) via `CasBlobStore`, while storing `receipts` and `remote-cache` in Chord durable SQLite tables (`CasIndex`).
- **Alternatives considered:**
  1. Store blobs inside Chord SQLite `BLOB` columns.
  2. Store receipts and remote ETag index in JSON files on disk (`remote-index.json`, `receipts/*.json`) alongside blobs.
- **Rationale:** Storing 100 MB–10 GB VCF/BAM/Parquet files in SQLite bloats WAL/backups and prevents DuckDB/DuckHTS/R from scanning files directly by path. Conversely, mutable JSON index files on disk duplicate Chord's transactional SQLite store and miss `pi.backup` and reactive `rev` push.
- **Trade-offs:** Two storage surfaces to keep consistent (solved via receipt-rooted GC), but DuckDB/R get direct OS file paths and `pi.backup` automatically backs up all provenance metadata.
- **Reversibility:** Medium — migrating Chord table rows is easy; changing blob storage requires moving/re-linking files.

## 2. Headless plugin (no standalone Home app or custom web UI)
- **Category:** Design taste
- **Decision:** Ship `pi-roam-cas` with `server.ts` + `worker.ts` + `contract.ts` only — no standalone Home tile or web app view.
- **Alternatives considered:**
  1. Add a full-screen "CAS Explorer" app tile on Pi Roam Home.
  2. Add a read-only side pane inside `pi-roam-cas`.
- **Rationale:** Users rarely open a raw sha256 blob browser without an analysis context. Domain plugins (`pi-roam-quarto`, `pi-roam-bio`, `roam-studio`) should display receipt badges and `Verify CAS` buttons inline where runs happen.
- **Trade-offs:** Less standalone discoverability in the app launcher, much cleaner Home screen and smaller plugin footprint.
- **Reversibility:** Trivial — adding a `web.tsx` side pane later requires zero breaking changes.

## 3. GC reachability rooted strictly by retained `RunReceipt`s (never self-rooting `remote-cache`)
- **Category:** Technical necessity
- **Decision:** `cas_gc` marks a blob as reachable *only* if referenced by a retained row in Chord's `receipts` table (`receiptDigest`, `outputDigest`, `inputs[]`, `outputs[]`), and sweeps dangling `remote-cache` entries whose blobs are no longer rooted.
- **Alternatives considered:**
  1. Pin every `remote-cache` entry forever (unbounded cache).
  2. Time-based TTL eviction (e.g., delete blobs older than 30 days).
- **Rationale:** Self-rooting a remote cache turns it into an unbounded disk leak; TTL eviction silently breaks reproducibility for older retained runs. Receipt-rooted GC guarantees that every retained run stays byte-verifiable while pruning deleted/unreferenced scratch artifacts.
- **Trade-offs:** A remote URL cached for a run that is later deleted becomes a cache miss on next fetch (safe, never a dangling read).
- **Reversibility:** Low cost — GC policy is isolated to `runGcInternal()` in `server.ts`.

## 4. `cas_gc` defaults to `dryRun: true`
- **Category:** Design taste (safety)
- **Decision:** Calling `cas_gc` without arguments (or `dryRun` omitted) reports reclaimable blob counts/bytes without deleting anything; deletion requires explicit `dryRun: false`.
- **Alternatives considered:** Default to destructive sweep immediately.
- **Rationale:** Agents invoking maintenance tools should inspect impact before deleting immutable artifacts.
- **Trade-offs:** Extra confirmation step when reclaiming disk space.
- **Reversibility:** Trivial (one-line default).

## 5. Authenticated HTTP 206 Range route (`GET /x/sounkou-bioinfo.cas/blob/:digest`)
- **Category:** Architecture
- **Decision:** Serve CAS blobs via Chord's `Http` contribution with `ranges: true` and default principal authentication (NOT `public: true`).
- **Alternatives considered:**
  1. Make the route `public: true` relying on unguessable sha256 digests.
  2. Run a separate local HTTP server on a custom port.
- **Rationale:** Reuses Chord's built-in Range parser (`206 Partial Content`) and principal auth without extra ports or unauthenticated exposure.
- **Trade-offs:** Sandboxed opaque-origin iframes (without `allow-same-origin` or a signed capability URL) cannot fetch directly without a token bridge; authenticated clients, IGV.js on same-origin, and bearer-token tools work natively.
- **Reversibility:** Trivial — adding signed short-lived capability tokens later is additive.

## 6. Two-level hex fan-out (`sha256/<ab>/<hex>`) and atomic temp-file rename
- **Category:** Technical necessity
- **Decision:** Shard blobs into 256 prefix directories (`hex.slice(0, 2)`) and stream into `tmp/` before `rename()`.
- **Alternatives considered:** Flat directory of all hashes; buffering files in memory with `readFile()`.
- **Rationale:** Prevents ext4/APFS directory contention at tens of thousands of blobs, prevents partial/corrupt blobs on crash, and streams multi-GB genomic files with constant ~64 KB memory.
- **Trade-offs:** Slightly more directory traversal code in `listAll()`.
- **Reversibility:** Medium — changing on-disk layout requires migrating existing `~/.pi/cas/`.

## 7. Scoped `(scope, url)` ETag remote cache (storage/dedup, not freshness)
- **Category:** Technical necessity (multi-tenant safety)
- **Decision:** Key `remote-cache` by `${scope}\0${url}` and store `{ etag, digest }`. Callers must supply a `scope` (e.g. `"public"` or per-principal ID) and validate freshness with the upstream server (`If-None-Match` → `304`).
- **Alternatives considered:** Key by `url` alone; cache response bodies with a local `max-age` timer.
- **Rationale:** Prevents cross-principal leakage of authenticated URLs and keeps CAS strictly responsible for deduplicated byte storage rather than HTTP cache-control semantics.
- **Trade-offs:** Callers must pass an explicit `scope` string.
- **Reversibility:** Low cost — isolated to `getRemote`/`putRemote`.

## 8. Order-independent canonical `EnvDescriptor` excluding `notes`
- **Category:** Technical necessity + Taste
- **Decision:** Canonicalize `EnvDescriptor` by recursively sorting object keys, sorting non-semantic arrays (`layers`, `duckdb.extensions`), and excluding human `notes` from `envDigest`. Explicitly represent unpinned environments as `kind: "unknown"`.
- **Alternatives considered:** Hash `JSON.stringify(env)` directly; dump `process.env` into the fingerprint.
- **Rationale:** Prevents spurious digest churn from array/key reordering, prevents leaking secrets from `process.env`, and refuses to pretend an unpinned environment is pinned.
- **Trade-offs:** Slight serialization overhead (microseconds per run).
- **Reversibility:** Low for schema additions (versioned as `pi-roam.env_descriptor.v1`).

## 9. Zero external npm runtime dependencies + Node built-in `node:test`
- **Category:** Design taste
- **Decision:** Use only Node 26 built-ins (`node:crypto`, `node:fs`, `node:test`, `node:assert`) + `@earendil-works/pi-roam` peer dependency.
- **Alternatives considered:** Add `vitest`, `zod`, or third-party CAS packages.
- **Rationale:** Keeps the foundational substrate fast to install, auditable, and immune to transitive dependency churn.
- **Trade-offs:** Slightly more manual schema validation in `server.ts`.
- **Reversibility:** Trivial.

---

## Explicit Assumptions
1. **Single-host POSIX filesystem** for `~/.pi/cas` (atomic `rename()` within the same mount; `tmp/` lives inside `<root>/tmp` specifically to guarantee same-filesystem atomic rename).
2. **External plugins** (`pi-roam-bio`, `pi-roam-quarto`, `roam-studio`) will call `Cas` via Chord RPC (`ctx.get(Cas, {})`) rather than writing directly into `~/.pi/cas` behind `pi-roam-cas`'s back.
3. **`sha256` is the sole digest algorithm in v1**; the `sha256:` prefix leaves room for future algorithms (`blake3:`) without breaking stored addresses.
