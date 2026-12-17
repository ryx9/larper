# LARPer

[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](#license)

Local-first Markdown knowledge base, task scheduler, hybrid RAG agent, and offline-first mobile companion — driven by a fast Rust `ratatui` TUI that adapts directly to your terminal theme.

![LARPer Rust TUI — Split Workspace & Markdown Preview](docs/screenshots/tui-preview.png)

---

## Highlights

- **Rust `ratatui` TUI (`tui/`)**: `nvim` / `lazygit`-inspired 4-pane split layout (`[1] Notes`, `[2] Tasks`, `[3] Workspace`, `[4] Prompt`), strict terminal-native ANSI 16 palette (`Color::Reset` + named colors), and clean `$EDITOR`/`nvim` handoff via `InputGate`.
- **Markdown-First Vault**: Watches `ACTIVE_FOLDER` (`journals/YYYY-MM-DD.md` + `pages/*.md`), parses hierarchical blocks, `[[wikilinks]]`, `#tags`, due dates, priorities, and recurrence rules into SQLite (`notes.db`) without modifying your source style.
- **Interactive Calendar & Task Scheduler**: Full-month grid + inline modal date picker with two-way sync to Markdown files (in-place edits without duplicating task lines).
- **Hybrid RAG & Multi-Tool Agent**: Combines FAISS embeddings (`all-MiniLM-L6-v2`), lexical keyword scoring, `#tag` matches, temporal proximity, and graph expansion (`parent/child` + `[[wikilinks]]`), powering a multi-round tool-calling assistant (`Claude`, `Gemini`, or `OpenRouter` fallback).
- **Two-Way Todoist Sync**: Reconciles active/completed tasks and `proj:"Project Name"` assignments with stable `<!-- todoist:ID -->` Markdown markers and `Retry-After` rate-limit handling.
- **Android Companion & Home Screen Widgets (`mobile/`)**: Offline-first Expo React Native app backed by `expo-sqlite` + idempotent outbox sync over private **Tailscale Serve** HTTPS, with QR device pairing and 3 customizable Material You Android widgets.

---

## Screenshots

### Workspace Views

| Monthly Calendar & Day Tasks | Agentic RAG Assistant |
| :---: | :---: |
| ![Calendar view](docs/screenshots/tui-calendar.png) | ![Agent view](docs/screenshots/tui-agent.png) |

### Modals & Workflows

| Task Editor & Inline Schedule Picker | Vault-Wide Fuzzy + Hybrid Search |
| :---: | :---: |
| ![Task modal](docs/screenshots/tui-task-modal.png) | ![Search modal](docs/screenshots/tui-search.png) |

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
```

Create `.env` in the repository root:

```dotenv
ACTIVE_FOLDER=/absolute/path/to/your/notes
DB_PATH=notes.db
VECTOR_DB_PATH=faiss_index.bin
EMBEDDING_MODEL=all-MiniLM-L6-v2
HF_DIR=.cache/huggingface

# LLM provider (checked in priority order: Anthropic -> Gemini -> OpenRouter)
ANTHROPIC_API_KEY=
GEMINI_API_KEY=
GEMINI_MODEL=gemini-2.0-flash
OPENROUTER_API_KEY=
OPENROUTER_MODEL=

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
| `Enter` / `e` | Open note in `$EDITOR` (`nvim` preferred), or edit task modal in Tasks pane |
| `a` / `x` / `c` / `d` | Add / toggle done / open task calendar scheduler / delete (with confirm) |
| `gj` / `gp` | Open today's journal (`journals/YYYY-MM-DD.md`) / open or create page |
| `/` / `:` / `i` | Fuzzy + hybrid search / command bar (`:cal`, `:today`, `:page`, `:add`, `:ask`, `:q`) / prompt insert |

Full keybinding, command, modal, and theme details: [docs/TUI.md](docs/TUI.md).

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
│   └── examples/           # Deterministic TestBackend screenshot renderer
├── src/
│   ├── TUI/                # Python NDJSON stdio bridge (bridge.py) + legacy Textual UI
│   ├── ingestion/          # Watchdog, Markdown parser, SQLite schema/adapters, Todoist sync
│   ├── rag/                # SentenceTransformer loader, FAISS vector DB, hybrid retrieval
│   ├── agent/              # Multi-tool PersonalManagerAgent loop
│   ├── api/                # FastAPI routes, schemas, SHA-256 bearer token auth
│   └── services/           # Shared async service layer, file locks, idempotent outbox sync
├── mobile/                 # Expo React Native Android companion + Material You widgets plugin
├── scripts/                # Tailscale Serve helper & DB backfill scripts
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

# Python parser, ingestion, RAG, Todoist sync, FastAPI & bridge tests
uv run pytest -q

# Mobile Vitest tests (offline DB, outbox sync, markdown, calendar, widgets)
cd mobile && npm test
```

---

## Contributing

Contributions, bug reports, and feature ideas are warmly welcome—see [CONTRIBUTING.md](CONTRIBUTING.md) for dev setup, test checklists, and guidelines, [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and [SECURITY.md](SECURITY.md) for private security disclosures.

---

## License

Dual-licensed under either of:

- **MIT License** ([LICENSE-MIT](LICENSE-MIT))
- **Apache License, Version 2.0** ([LICENSE-APACHE](LICENSE-APACHE))

at your option. Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in LARPer by you, as defined in the Apache-2.0 license, shall be dual-licensed as above without any additional terms or conditions.

