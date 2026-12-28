# Quarto Workbench

**`pi-roam-quarto`** — a **SolveIt-style polyglot Quarto (`.qmd`)
Workbench** plugin for [Pi Roam](https://pi.dev).

Co-edit and execute live **R**, **DuckDB SQL**, **`ggsql`**, **Python**,
and **Markdown** cells side-by-side with your AI agent — with per-cell
local or remote execution backends (including **Google Colab
GPUs/TPUs**), inline `ggplot2` / `ggsql` / `matplotlib` plots, a live R
Environment inspector, and inline over-the-top cell comments (`💬`) that
steer your active Coding chat directly.

> This `README.md` is rendered directly from [`README.qmd`](README.qmd)
> using Quarto + R + DuckDB + `ggsql` (`make readme`).

## Demo

[![](docs/demo-poster.png)](https://github.com/sounkou-bioinfo/pi-roam-quarto/raw/main/docs/demo.mp4)

*Click the preview above to watch [`docs/demo.mp4`](docs/demo.mp4) (35s,
720p): Chat prompt → agent opens `.qmd` side-by-side → DuckDB SQL table
→ `ggsql` SVG chart → Local R 4.6 `ggplot2` plot → inline `💬` comment
steers agent live → `Δ Diff` + `↶ Undo` → faceted 95% CI plot.*

## Install in any Pi Roam

``` bash
pi-roam plugin install git:github.com/sounkou-bioinfo/pi-roam-quarto --yes
```

## Architecture & Execution Engines

``` mermaid
flowchart LR
  Chat["Pi Roam Coding Chat"] <-->|"💬 inline comment (steer) & agent tools"| WB["Quarto Workbench (.qmd)"]
  WB --> R["Local R 4.6 (ragg PNG + Env)"]
  WB --> DDB["Local DuckDB SQL (.duckdb)"]
  WB --> GG["ggsql (DuckDB → SVG)"]
  WB --> PY["Local Python (matplotlib)"]
  WB --> COL["Google Colab (T4 / L4 / A100 / H100 / TPU)"]
```

| Cell Kind | Default Backend | Output |
|----|----|----|
| `r` | `local-r` (persistent `Rscript` worker) | stdout + high-DPI `ragg` PNG plots + live `.GlobalEnv` inspector |
| `sql` | `local-duckdb` (per-notebook `.duckdb`) | Unicode box tables, persistent tables/views, Parquet/CSV/JSON |
| `ggsql` | `local-ggsql` (`DuckDBReader` + `SVGWriter`) | Declarative Grammar-of-Graphics SVG charts directly from SQL |
| `python` | `local-py` (or `colab:<session>`) | stdout + automatic `matplotlib` inline PNG plots |
| `markdown` | rendered prose | Clean SolveIt document narrative |

## Live Polyglot Example (Rendered from `README.qmd`)

### 1. DuckDB SQL + `ggsql` (Grammar of Graphics in SQL)

``` r
dir.create("docs", showWarnings = FALSE)
py <- if (file.exists(path.expand("~/miniconda3/bin/python3"))) path.expand("~/miniconda3/bin/python3") else "python3"
code <- "
import ggsql
reader = ggsql.DuckDBReader('duckdb://memory')
spec = reader.execute('''
SELECT * FROM (VALUES
  ('DuckDB SQL',  0.8),
  ('Python 3',    1.1),
  ('Local R 4.6', 1.4),
  ('Colab A100', 12.5)
) AS t(engine, throughput_x)
VISUALISE engine AS x, throughput_x AS y
DRAW bar
LABEL title => 'pi-roam-quarto Execution Backends', x => 'Backend', y => 'Relative Throughput (x)'
''')
with open('docs/ggsql-backends.svg', 'w') as f:
    f.write(ggsql.SVGWriter().render(spec))
"
system2(py, "-", input = code)
cat("![ggsql chart rendered from DuckDB](docs/ggsql-backends.svg)\n")
```

![ggsql chart rendered from DuckDB](docs/ggsql-backends.svg)

### 2. Local R (`ggplot2`)

``` r
library(ggplot2)

ggplot(mtcars, aes(x = wt, y = mpg, color = factor(cyl))) +
  geom_point(size = 2.8, alpha = 0.9) +
  geom_smooth(method = "lm", se = TRUE, alpha = 0.15, linewidth = 0.85) +
  scale_color_brewer(palette = "Set2", name = "Cylinders") +
  labs(
    title = "Fuel Efficiency vs. Vehicle Weight",
    subtitle = "Rendered from README.qmd via Quarto + R + ggplot2",
    x = "Weight (1,000 lbs)",
    y = "Miles per Gallon"
  ) +
  theme_minimal(base_size = 12)
```

![](docs/r-ggplot-demo-1.png)

## Extension API (for other Pi Roam plugins)

`pi-roam-quarto/contract` exports three Chord registries so any Pi Roam
plugin can extend Workbench without forking:

- **`QuartoEngines`** — contribute custom execution backends (`id`,
  `label`, `kinds`, `execute(req)`), e.g. WebR, `piknit`/`ducknng`,
  Julia, or Slurm/HPC runners. Registered engines appear automatically
  in every cell’s backend dropdown.
- **`QuartoMediaRenderers`** — contribute custom React renderers by MIME
  type (e.g. `application/vnd.vega.v5+json`,
  `application/vnd.plotly.v1+json`, `text/x-genui`).
- **`QuartoCellActions`** — contribute custom cell-gutter buttons
  (e.g. *Promote to `_targets.R`*, *Send to Kanbanestrator*).

## Optional Runtime Dependencies

| Backend | Requirement |
|----|----|
| **Local R** | `Rscript` + `install.packages(c("evaluate", "ragg", "jsonlite"))` |
| **DuckDB SQL** | `duckdb` CLI (`WORKBENCH_DUCKDB` to override) |
| **`ggsql`** | `pip install ggsql` (`WORKBENCH_GGSQL_PYTHON` to override) |
| **Local Python** | `python3` (`WORKBENCH_PYTHON` to override) |
| **Colab GPUs** | `uv tool install google-colab-cli` — sign in directly inside the Workbench Colab drawer |

## Development

``` bash
make check   # Validate plugin with pi-roam plugin check
make readme  # Re-render README.md from README.qmd
```

## License

MIT
