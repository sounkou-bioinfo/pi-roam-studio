# CAS

**`pi-roam-cas`** — generic content-addressed byte store (`sha256`),
authenticated HTTP 206 Range serving, and observed `EnvDescriptor` /
`RunReceipt` provenance ledger for [Pi Roam](https://pi.dev).

> This `README.md` is a **literate document** rendered directly from
> [`README.qmd`](README.qmd) via Quarto (`make readme`). Every digest,
> verification result, and benchmark figure below is computed live
> against `store.ts` and `reproducibility.ts` at render time.

## Architecture: Zero Overlap with `pi-durable` and `chord`

``` mermaid
flowchart LR
  Plugins["Data & Science Plugins\npi-roam-quarto · pi-roam-bio · roam-studio"]
  Contract["Cas Remote (contract.ts)\nputFile · putBytes · verify · recordReceipt · gc"]
  Blobs["Filesystem CAS-of-Bytes\n~/.pi/cas/sha256/<ab>/<hex>\nstreaming · immutable · HTTP 206 Range"]
  Chord["Chord Durable Tables\nreceipts · remote-cache (scope, url)\nreactive rev · pi.backup"]

  Plugins -->|"Chord RPC"| Contract
  Contract -->|"immutable bytes"| Blobs
  Contract -->|"metadata & GC roots"| Chord
  Blobs -->|"GET /x/sounkou-bioinfo.cas/blob/:digest"| Plugins
```

## Literate Walkthrough: Snapshot, Seal Receipt, Detect Corruption, and GC

The R chunk below runs the actual `CasBlobStore` and
`reproducibility.ts` modules from this repository against temporary
files of increasing sizes, measures streaming ingest + byte-level
`verify()` throughput, proves corruption detection, and verifies
order-independent `EnvDescriptor` canonicalization:

| size_kb | ingest_ms | dedup_ms | verify_ms | digest                | verified |
|--------:|----------:|---------:|----------:|:----------------------|:---------|
|      16 |      3.78 |     0.98 |      0.35 | sha256:0950ab0d6e6a3… | TRUE     |
|      64 |      0.43 |     0.41 |      0.13 | sha256:54c1549c2b55e… | TRUE     |
|     256 |      0.78 |     0.56 |      0.32 | sha256:8a8a560ac6247… | TRUE     |
|    1024 |      1.62 |     1.41 |      1.07 | sha256:b0fbe5dde96d5… | TRUE     |
|    4096 |      4.90 |     6.19 |      7.57 | sha256:a2fdded3006fd… | TRUE     |

![](docs/cas-literate-demo-1.png)

## Install in any Pi Roam

``` bash
pi-roam plugin install git:github.com/sounkou-bioinfo/pi-roam-cas --yes
```

## Agent Tools & Design Decisions

| Tool | Purpose |
|----|----|
| `cas_put_file` | Stream a local file into `~/.pi/cas/sha256/<ab>/<hex>` and return its `sha256:` content address |
| `cas_verify` | Re-hash and verify byte-level integrity of a CAS digest or a sealed `RunReceipt` (`runId`) |
| `cas_receipts` | List sealed `RunReceipt`s stored in Chord’s provenance ledger |
| `cas_gc` | Report or reclaim unreferenced CAS blobs not rooted by any retained receipt (defaults to `dryRun: true`) |

See [`DESIGN-DECISIONS.md`](DESIGN-DECISIONS.md) for the complete
9-entry design and taste decision log (alternatives, trade-offs,
reversibility, and assumptions).

## License

MIT
