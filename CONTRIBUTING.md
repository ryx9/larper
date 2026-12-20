# Contributing to LARPer

Contributions of every size are welcome—bug reports, documentation fixes, Markdown parser edge cases, Rust TUI improvements, RAG tweaks, and Android companion updates.

---

## Development Setup

### Prerequisites

- **Python** `>= 3.13` and [`uv`](https://docs.astral.sh/uv/)
- **Rust toolchain** (`cargo` + `rustc`, `edition = 2024`) for `tui/`
- **Node.js** `>= 20` for `mobile/` (optional unless changing the Expo app)

### Clone & Install

```bash
git clone https://github.com/ryx9/larper.git
cd larper

# Python backend, ingestion, RAG, FastAPI server
uv sync

# Rust TUI binary
cargo build --manifest-path tui/Cargo.toml
```

See [README.md](README.md) for `.env` options and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the Rust TUI, NDJSON stdio bridge (`src/TUI/bridge.py`), SQLite, FAISS, Todoist sync, and FastAPI interact.

---

## Running Checks Before Opening a PR

### Rust TUI (`tui/`)

```bash
cargo fmt --manifest-path tui/Cargo.toml --check
cargo test --manifest-path tui/Cargo.toml
cargo clippy --manifest-path tui/Cargo.toml --all-targets -- -D warnings
```

- **Terminal-native theme rule**: Keep [`tui/src/theme.rs`](tui/src/theme.rs) strictly on `Color::Reset` and standard ANSI 16 colors (`is_terminal_native_color` enforces this in unit tests). Do not introduce hardcoded RGB hex colors.
- **Editor handoff**: Any action spawning an external editor must go through `InputGate::pause()` and `TerminalGuard::suspend()` in [`tui/src/app.rs`](tui/src/app.rs).

### Python Backend (`src/`, `tests/`)

```bash
uv run pytest -q tests/test_api_and_sync.py tests/test_tasks.py tests/test_todoist_sync.py tests/test_tui_bridge.py tests/test_tui_launcher.py tests/test_store_paths.py tests/test_agent.py tests/test_parser.py
```

- Keep Markdown + SQLite mutations free of duplicates (edit task lines in place; preserve `<!-- todoist:ID -->` markers).
- Protect note mutations with `get_note_lock(path)` when updating files from async services.

### Mobile Companion (`mobile/`)

```bash
cd mobile
npm install --legacy-peer-deps
npm test
npm run typecheck
```

### Regenerating TUI Screenshots & Demo GIF

If your PR changes [`tui/src/ui.rs`](tui/src/ui.rs) or other visible UI behavior, regenerate the synthetic screenshots and demo GIF (requires `chromium`, `magick`, and `ffmpeg`):

```bash
./scripts/render_demo.sh
```

---

## Pull Request Workflow

1. Fork the repository and create a topic branch from `main` (e.g., `fix/parser-edge-case` or `feat/tui-command`).
2. Keep commits focused with clear messages (e.g., `fix(parser): ...`, `feat(tui): ...`, `docs: ...`).
3. Include unit or integration tests for behavior changes.
4. Never commit personal `.env`, `.db`, `faiss_index*`, `journals/`, or private notes.
5. Open a Pull Request against `main` summarizing what changed and how you verified it.

---

## Licensing of Contributions

LARPer is licensed under the **Apache License, Version 2.0** ([LICENSE](LICENSE)).

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in LARPer by you, as defined in the Apache-2.0 license, shall be licensed under Apache-2.0 without any additional terms or conditions.
