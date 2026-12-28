# Tastefull

**`pi-roam-tastefull`** — pick UI sketches, edit copy inline, pin visual
comments, and answer taste questions right beside Pi Roam Chat before
your coding agent builds them (inspired by
[PostHog/tastelab](https://github.com/PostHog/tastelab)).

Unlike standalone MCP servers that spin up a separate browser tab and
port, **Tastefull** runs natively inside Pi Roam’s side pane beside Chat
with zero-polling Chord reactive sync and direct chat steering.

> This `README.md` is rendered directly from [`README.qmd`](README.qmd)
> via Quarto (`make readme`).

## Demo

[![](docs/tastefull-sketches.png)](https://github.com/sounkou-bioinfo/pi-roam-tastefull/raw/main/docs/demo.mp4)

*Click the preview above to watch [`docs/demo.mp4`](docs/demo.mp4)
(720p): side-by-side live HTML sketches → **Pick** → click-to-pin
**`📍`** visual remark → Desktop/Mobile viewport toggle →
inline-editable copy → 1–5 density scale → **`Build this 🚀`**.*

## Live Port Previews (R Shiny · Vite · Quarto · autoreload)

Pass `{ id, label, port, path? }` in `present_batch` — or click **🟢
Live Port** in the topbar (`3838` or `5173, 5174`) — to embed live
localhost apps side-by-side through Tastefull’s authenticated HTTP +
WebSocket reverse proxy (`/x/sounkou-bioinfo.tastefull/port/:port/`).
Interactive sliders, Shiny reactive plots, Vite HMR, and Quarto
autoreload all run live over Tailscale/HTTPS with click-to-pin **`📍`**
visual comments right over the app:

![Live R Shiny app inside Tastefull](docs/tastefull-live-shiny.png)

## Screenshots

| Side-by-side HTML sketches + visual pin (`📍`) | Inline-editable copy + 1–5 scale + `Build this 🚀` |
|----|----|
| ![Side-by-side sketches with visual pin](docs/tastefull-sketches.png) | ![Inline copy and taste question](docs/tastefull-copy-question.png) |

## Install in any Pi Roam

``` bash
pi-roam plugin install git:github.com/sounkou-bioinfo/pi-roam-tastefull --yes
```

## Architecture

``` mermaid
flowchart LR
  Agent["Pi Roam Agent"] -->|"present_batch()"| Store["Chord Durable Store (batches)"]
  Store -->|"reactive rev push"| Pane["Tastefull Side Pane beside Chat"]
  Human["You: Pick · Edit Copy · 📍 Pin · Build this 🚀"] -->|"AgentConversation.submit (steer)"| Agent
```

## Agent Tools

| Tool | Purpose |
|----|----|
| `present_batch` | Present side-by-side `sketch` (HTML **or** live `port` for Shiny/Vite/Quarto), `copy` (inline-editable), and `question` (1–5 scale or choices) cards and auto-open the Tastefull side pane |
| `get_feedback` | Read structured JSON of picks, edited copy, visual pin coordinates (`x%`, `y%`), question answers, and build decision |
| `list_batches` | List all taste batches and their current decisions |

## Extension API (`pi-roam-tastefull/contract`)

Other Pi Roam plugins (e.g. `pi-roam-quarto`, `pi-roam-bio`, or
ERP/GenUI plugins) can plug into Tastefull without tight coupling via
Chord registries:

- **`TastefullCardRenderers`** (web registry): register custom
  `item.kind` renderers (e.g. interactive plots, VCF loci, approval
  cards) that participate in Tastefull’s Pick + `Send Feedback →` /
  `Build this 🚀` loop.
- **`TastefullFeedbackHooks`** (server registry): subscribe to
  `onDecision({ batchId, title, decision, response })` whenever the user
  submits feedback or clicks **Build this 🚀**.

## Development

``` bash
make check   # Validate plugin with pi-roam plugin check
make readme  # Re-render README.md from README.qmd via Quarto
```

## License

MIT
