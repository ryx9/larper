# LARPer

[![License](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](#license)

Local-first Markdown knowledge base, task scheduler, hybrid RAG agent, and offline-first mobile companion — driven by a fast Rust `ratatui` TUI that adapts directly to your terminal theme.

![LARPer Rust TUI Active Demo](docs/screenshots/larper-demo.gif)

<sub>6-part walkthrough rendered from the real <code>ratatui</code> engine: <b>1.</b> Live Note Filter & Preview → <b>2.</b> Tasks & Inline Schedule Picker → <b>3.</b> Calendar & Tags → <b>4.</b> Fuzzy + Hybrid Search → <b>5.</b> Conversational Multi-Tool Agent → <b>6.</b> Per-Reply Copy & Clickable Citations.</sub>

---

## Highlights

- **Rust `ratatui` TUI (`tui/`)**: `nvim` / `lazygit`-inspired 4-pane split layout (`[1] Notes`, `[2] Tasks`, `[3] Workspace`, `[4] Prompt`), strict terminal-native ANSI 16 palette (`Color::Reset` + named colors), toggleable mouse capture (`[M:on]` via `M`) with click-to-focus/select/open, live `f` note filtering, and clean `$EDITOR`/`nvim` handoff via `InputGate`.
- **Markdown-First Vault with Repo Isolation**: Watches `ACTIVE_FOLDER` (`journals/YYYY-MM-DD.md` + `pages/*.md`), keeping repo docs (`README.md`, `docs/`, `tui/`, `mobile/`) strictly isolated when a structured vault exists, and parses hierarchical blocks, `[[wikilinks]]`, `#tags`, due dates, priorities, and recurrence rules into SQLite (`notes.db`).
- **Interactive Calendar & Task Scheduler**: Full-month grid + inline modal date picker with two-way sync to Markdown files (in-place line updates without duplicating tasks).
- **Hybrid Multi-Hierarchical RAG & Conversational Agent**: Combines flat + 3-granularity hierarchical FAISS indexes (`document`, `paragraph`, `sentence` via `all-MiniLM-L6-v2`), lexical keyword scoring, `#tag` matches, temporal proximity, and graph expansion (`parent/child` + `[[wikilinks]]`). Powers a 9-tool conversational [`PersonalManagerAgent`](src/agent/personal_manager.py) (`Gemini` primary + `OpenRouter` fallback + offline synthesizer) with rolling working memory, per-reply `[copy]` (`y`/`Y`), and clickable `ref:` / `[[wikilink]]` previews (`←`/`→`, `p`/`o`).
- **Two-Way Todoist Sync**: Reconciles active/completed tasks and `proj:"Project Name"` assignments with stable `<!-- todoist:ID -->` Markdown markers and `Retry-After` rate-limit handling.
- **Android Companion & Home Screen Widgets (`mobile/`)**: Offline-first Expo React Native app backed by `expo-sqlite` + idempotent outbox sync over private **Tailscale Serve** HTTPS, with QR device pairing and 3 customizable Material You Android widgets.

---

## Screenshots

### Workspace Views

| Notes & Markdown Preview | Monthly Calendar & Day Tasks |
| :---: | :---: |
| ![Preview view](docs/screenshots/tui-preview.png) | ![Calendar view](docs/screenshots/tui-calendar.png) |

### Agent, Search & Task Scheduler

| Conversational Agent (`[copy]` & Clickable `ref:`) | Task Editor & Inline Schedule Picker | Vault-Wide Fuzzy + Hybrid Search |
| :---: | :---: | :---: |
| ![Agent view](docs/screenshots/tui-agent.png) | ![Task modal](docs/screenshots/tui-task-modal.png) | ![Search modal](docs/screenshots/tui-search.png) |

---

## Architecture Overview

Plain Markdown files remain the canonical source of truth. SQLite and FAISS act as synchronized structured/vector indexes shared by the Rust TUI, Python background workers, Todoist sync loop, and FastAPI mobile server:

```mermaid
flowchart LR
  Vault["Markdown Vault<br/>(journals/, pages/)"]
  Watch["Watchdog + Ingestion<br/>+ Parser + FAISS"]
  DB[("SQLite<br/>notes.db")]
  Rust["Rust TUI<br/>(larper-tui)"]
  Bridge["NDJSON Bridge<br/>(src/TUI/bridge.py)"]
  API["FastAPI Server<br/>(/api/*)"]
  Todoist["Todoist API v1"]
  Mobile["Android Companion<br/>(Expo + expo-sqlite)"]

  Vault -->|FS events| Watch
  Watch --> DB
  Rust <-->|read / in-place CRUD| Vault
  Rust <-->|read| DB
  Rust <-->|NDJSON stdio| Bridge
  Bridge --> Watch
  Bridge --> API
  Watch <-->|60s + trigger| Todoist
  API <-->|Tailscale Serve HTTPS| Mobile
```

Deep dives:
- [System Architecture](docs/ARCHITECTURE.md)
- [Rust TUI Manual & Keybindings](docs/TUI.md)
- [REST API, Pairing & Sync Specification](docs/API_AND_SYNC.md)
- [Android & Tailscale Serve Setup](docs/MOBILE_SETUP.md)

---

## Quick Start

### Prerequisites

- **Python** `>= 3.13` with [`uv`](https://docs.astral.sh/uv/)
- **Rust toolchain** (`cargo` + `rustc`, `edition = 2024`) to build `larper-tui`
- Optional: `nvim` (preferred external editor), `tailscale` (private HTTPS for Android), Node.js / Android SDK (`mobile/`)

### 1. Clone & Configure `.env`

```bash
git clone https://github.com/ryx9/larper.git
cd larper
cp .env.example .env
```

Edit `.env` (see [`.env.example`](.env.example) for all options):

```dotenv
ACTIVE_FOLDER=/absolute/path/to/your/notes
DB_PATH=notes.db
VECTOR_DB_PATH=faiss_index.bin
EMBEDDING_MODEL=all-MiniLM-L6-v2
HF_DIR=.cache/huggingface

# LLM providers (Gemini primary -> OpenRouter fallback -> offline synthesizer)
GEMINI_API_KEY=
GEMINI_MODEL=gemini-2.0-flash
OPENROUTER_API_KEY=
OPENROUTER_MODEL=openai/gpt-4.1-mini

# Optional two-way Todoist sync
TODOIST_ENABLED=false
TODOIST_API_KEY=
TODOIST_SYNC_INTERVAL_SECONDS=60

# Search / RAG toggles
ENABLE_BM25=true
ENABLE_FZF=true
ENABLE_GRAPH_EXPANSION=true
RAG_DEFAULT_K=6

# Companion FastAPI server (for Android app over Tailscale Serve)
API_ENABLED=true
API_HOST=127.0.0.1
API_PORT=8765
LARPER_API_TOKEN=
```

### 2. Install Python Dependencies & Build Rust TUI

```bash
uv sync
cargo build --release --manifest-path tui/Cargo.toml
```

### 3. Run LARPer

```bash
# Default: Rust TUI + Python NDJSON backend (watchdog, FAISS, Todoist, FastAPI)
uv run python main.py

# Pure-Rust offline mode (zero Python processes; SQLite + Markdown CRUD only)
./tui/target/release/larper-tui --no-backend

# Run Rust TUI without the embedded FastAPI companion server
uv run python main.py --no-api

# Legacy Python Textual UI
uv run python main.py --textual
```

---

## TUI Quick Reference

Press `?` anywhere inside `larper-tui` for the built-in cheat sheet. Common bindings in `NORMAL` mode:

| Key | Action |
| :--- | :--- |
| `1` / `2` / `3` / `4` | Focus Notes / Tasks / Workspace / Prompt |
| `Tab` / `Shift+Tab` | Cycle panes |
| `v` / `P` / `A` / `C` / `#` | Cycle Workspace or jump to Preview / Agent / Calendar / Tags |
| `j` / `k`, `[` / `]` | Navigate items / switch scope (`Pages`, `Journals`, `All`) or task filter (`Active`, `Today`, `Overdue`, `Done`) |
| `f` | Live-filter Notes list (`Enter` opens, `↓`/`↑` moves selection) |
| `Enter` / `e` | Open note in `$EDITOR` (`nvim` preferred), or edit task modal in Tasks pane |
| `a` / `x` / `c` / `d` | Add / toggle done / open task calendar scheduler / delete (with confirm) |
| `y` / `Y` | Copy selected Agent reply (or full conversation) via `wl-copy` / `xclip` / OSC 52 |
| `←` / `→`, `p` / `o` | Select Agent citation (`ref:`) or `[[wikilink]]`, preview in Workspace, or open in `$EDITOR` |
| `M` | Toggle terminal mouse capture (`[M:on]` / `[M:off]`; turn off to drag-select text) |
| `gj` / `gp` | Open today's journal (`journals/YYYY-MM-DD.md`) / open or create page |
| `/` / `:` / `i` | Fuzzy + hybrid search / command bar (`:cal`, `:today`, `:page`, `:add`, `:ask`, `:q`) / prompt insert |

Full keybinding, command, modal, mouse, and theme details: [docs/TUI.md](docs/TUI.md).

---

## Markdown & Task Syntax

LARPer recognizes tasks written naturally inside any `.md` file:

```markdown
- [ ] Benchmark hybrid FAISS + BM25 latency due:2026-12-17 [!] #rag #perf
- [~] Review Tailscale Serve auth token rotation @due 2026-12-18 #mobile
- [ ] Weekly vault consistency check every week @start 2026-12-17
- [x] Ship Rust TUI rewrite #rust
TODO: Follow up with [[architecture]] notes proj:"Engineering" [!!]
```

| Feature | Supported Syntax |
| :--- | :--- |
| Status | `- [ ]` open, `- [x]`/`- [X]` done, `- [~]` / `- [-]` in progress/cancelled, `TODO:` / `todo:` / `done:` |
| Due / Start Date | `due:YYYY-MM-DD[THH:MM]`, `@due YYYY-MM-DD`, `@start YYYY-MM-DD`, natural phrases (`today`, `tomorrow`, `next friday`, `in 3 days`) |
| Priority | `[!]` / `[!!]` / `[?]` (high / medium / low) |
| Metadata | `#tag`, `[[wikilink]]`, `proj:"Todoist Project"`, recurrence (`daily`, `weekly`, `monthly`, `every 3 days`), stable `<!-- todoist:ID -->` marker |

---

## Mobile Companion & REST API

Run the companion API standalone or alongside the TUI, expose it privately via Tailscale Serve (never public Funnel), and scan the pairing QR code from LARPer Mobile:

```bash
# Terminal 1: expose http://127.0.0.1:8765 over tailnet HTTPS :8443 + print pairing QR
./scripts/start_tailscale_serve.sh --device "Pixel 9"

# Terminal 2: start headless API (or run `uv run python main.py --with-api`)
uv run python api_server.py

# Terminal 3: run Expo Android app (use `npx expo run:android` for native home widgets)
cd mobile && npm install --legacy-peer-deps && npx expo run:android
```

See [docs/MOBILE_SETUP.md](docs/MOBILE_SETUP.md) and [docs/API_AND_SYNC.md](docs/API_AND_SYNC.md).

---

## Repository Structure

```text
larper/
├── main.py                 # Entrypoint (launches Rust larper-tui by default or --textual)
├── api_server.py           # Companion FastAPI CLI + device token QR pairing
├── config.py               # Pydantic settings loaded from env / .env
├── tui/                    # Rust ratatui TUI crate (larper-tui)
│   ├── src/                # app, ui, state, data, markdown, calendar, theme, protocol
│   └── examples/           # Deterministic TestBackend screenshot & demo renderer
├── src/
│   ├── TUI/                # Python NDJSON stdio bridge (bridge.py) + legacy Textual UI
│   ├── ingestion/          # Watchdog, Markdown parser, SQLite schema/adapters, Todoist sync
│   ├── rag/                # SentenceTransformer loader, flat + multi-hierarchical FAISS, hybrid retrieval
│   ├── agent/              # 9-tool conversational PersonalManagerAgent loop + working memory
│   ├── api/                # FastAPI routes, schemas, SHA-256 bearer token auth
│   └── services/           # Shared async service layer, workspace isolation, locks, outbox sync
├── mobile/                 # Expo React Native Android companion + Material You widgets plugin
├── scripts/                # Tailscale Serve helper, DB backfill & demo GIF renderer
├── docs/                   # Architecture, TUI manual, API & sync spec, screenshots
└── tests/                  # Python pytest unit & integration suite
```

---

## Testing

```bash
# Rust TUI unit, layout, protocol, theme, and concurrency tests + strict clippy
cargo fmt --manifest-path tui/Cargo.toml --check
cargo test --manifest-path tui/Cargo.toml
cargo clippy --manifest-path tui/Cargo.toml --all-targets -- -D warnings

# Python parser, ingestion, RAG, conversational agent, Todoist sync, FastAPI & bridge tests
uv run pytest -q tests/test_api_and_sync.py tests/test_tasks.py tests/test_todoist_sync.py tests/test_tui_bridge.py tests/test_tui_launcher.py tests/test_store_paths.py tests/test_agent.py tests/test_parser.py

# Mobile Vitest tests & TypeScript typecheck
cd mobile && npm test && npm run typecheck
```

---

## Contributing

Contributions, bug reports, and feature ideas are warmly welcome—see [CONTRIBUTING.md](CONTRIBUTING.md) for dev setup, test checklists, and guidelines, [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and [SECURITY.md](SECURITY.md) for private security disclosures.

---

## License

Licensed under the **Apache License, Version 2.0** ([LICENSE](LICENSE)).

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in LARPer by you, as defined in the Apache-2.0 license, shall be licensed under Apache-2.0 without any additional terms or conditions.

