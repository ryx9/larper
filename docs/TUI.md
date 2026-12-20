# Rust TUI User Guide (`larper-tui`)

LARPer's primary terminal interface (`tui/`) is written in Rust using `ratatui` + `crossterm`. It follows an `nvim` / `lazygit` keyboard-driven split-pane workflow, adapts strictly to your terminal emulator's ANSI 16 palette, and communicates with LARPer's Python workers over NDJSON stdio (`src/TUI/bridge.py`).

## Layout & Panes

| Pane | Shortcut | Purpose |
| :--- | :---: | :--- |
| **`[1] Notes`** | `1` | Vault file navigator with scopes (`Pages`, `Journals`, `All`) and live substring filter (`f`). |
| **`[2] Tasks`** | `2` | Task sidebar with filter tabs (`Act`, `Today`, `Late`, `Done`), status indicators, priority, due badge, and `(r)` recurrence marker. |
| **`[3] Workspace`** | `3` | Main multi-view area: **Agent**, **Preview** (rendered Markdown with clickable links), **Calendar** (month grid + day tasks), and **Tags**. |
| **`[4] Prompt`** | `4` / `i` | Vim-style command/AI prompt bar (`INSERT` mode sends queries to the conversational RAG agent on `Enter`). |
| **Status Line** | — | Left: mode badge (`NORMAL`, `INSERT`, `EDIT`, `SEARCH`, `COMMAND`, `FILTER`, `CONFIRM`, `HELP`), active file, LLM chip, clickable `[M:on]`/`[M:off]` mouse toggle. Center: context-sensitive key hints or status message. Right: `N:<notes> T:<active_tasks> !<overdue>`. |

---

## CLI Options & Launch Modes

Via `main.py` or directly via `tui/target/release/larper-tui`:

```bash
# Default: Rust TUI + Python NDJSON bridge (starts watchdog, RAG, Todoist, FastAPI)
uv run python main.py

# Direct binary invocation
./tui/target/release/larper-tui [OPTIONS]
```

| Flag | Behavior |
| :--- | :--- |
| `--no-api` | Disables the embedded FastAPI companion server while keeping the Python bridge active. |
| `--with-api` | Force-enables the embedded FastAPI server regardless of `.env` `API_ENABLED`. |
| `--no-backend` | Pure-Rust local mode: reads and writes `ACTIVE_FOLDER` Markdown files and `notes.db` directly with zero Python subprocesses (no LLM chat or Todoist polling). |
| `--no-mouse` | Starts with terminal mouse capture disabled so terminal drag-to-select works immediately (can also set `LARPER_MOUSE=false` or press `M`). |
| `--textual` / `--legacy-textual` | Launches the legacy Python Textual UI (`main.py` only). |
| `-h`, `--help` / `-V`, `--version` | Prints CLI help or crate version. |

### Startup Warmup & Vault Isolation

- **Instant startup**: `larper-tui` loads SQLite + Markdown notes immediately on a worker thread while `src/TUI/bridge.py` emits `ready` right away on `ping`. Heavy ML imports (`sentence-transformers`, `faiss`, `PersonalManagerAgent`) warm up asynchronously in background threads.
- **Vault isolation (`tui/src/data.rs`)**: When `ACTIVE_FOLDER` contains `pages/` or `journals/`, LARPer scans **only** `pages/` and `journals/` so repository files (`README.md`, `CONTRIBUTING.md`, `docs/`, `tui/`, `mobile/`, `src/`, `tests/`, `scripts/`) never pollute your vault list or search results. In flat vaults without `pages/` or `journals/`, hidden dirs, build caches (`node_modules`, `target`, `dist`, `build`, `__pycache__`, `venv`), and root repo boilerplate docs are automatically excluded.

---

## Complete Keybindings

### Global (`NORMAL` mode)

| Key | Action |
| :--- | :--- |
| `1` / `2` / `3` / `4` | Focus Notes / Tasks / Workspace / Prompt (`4` also enters `INSERT` mode). |
| `Tab` / `Shift+Tab` | Cycle focus forward / backward across panes. |
| `v` | Cycle Workspace view (`Agent -> Preview -> Calendar -> Tags`) and focus Workspace. |
| `P` / `A` / `C` / `#` | Jump Workspace directly to Preview / Agent / Calendar / Tags. |
| `/` | Open vault-wide Search modal (instant local fuzzy ranking merged with backend hybrid search). |
| `:` | Open command bar. |
| `M` | Toggle mouse capture (`[M:on]` clickable links/tabs/copy badges vs `[M:off]` native terminal drag-to-select). |
| `i` | Focus Prompt and enter `INSERT` mode. |
| `r` | Reload vault snapshot (`notes`, `tasks`, `tags`) from disk & SQLite. |
| `gg` / `G` | Jump to top / bottom of the focused list or scroll view (syncs `current_file` in Notes). |
| `gj` | Open or create today's journal (`journals/YYYY-MM-DD.md`) in `$EDITOR`. |
| `gp` | Open the **Open / New Note** modal (`NewNoteModal`). |
| `gn` / `gt` | Focus `[1] Notes` / `[2] Tasks`. |
| `Ctrl+d` / `Ctrl+u` | Scroll Workspace down / up 10 lines. |
| `Esc` | Clear active `#tag` filter (if set) or reset status line. |
| `?` | Open keybinding reference modal. |
| `q` / `Ctrl+c` | Quit LARPer cleanly (terminates the bridge process cleanly). |

### `[1] Notes` Pane & Live Filtering (`f`)

| Key | Action |
| :--- | :--- |
| `j` / `k` or `↓` / `↑` | Move selection (resets preview scroll and updates active file). |
| `[` / `]` | Cycle scope (`Pages` / `Journals` / `All`). |
| `f` | Enter `FILTER` mode to filter notes by title, path, or content (`↓`/`↑`, `Ctrl+j`/`Ctrl+k`, and mouse wheel scroll move through filtered matches while keeping Preview synced live; `Enter` opens in `$EDITOR`; `Esc` clears). |
| `p` | Switch Workspace to **Preview** for the highlighted note. |
| `a` | Open **Open / New Note** modal. |
| `d` | Prompt confirmation to delete the selected note. |
| `Enter` / `e` | Open the selected note in external editor (`nvim` preferred). |
| `l` / `→` | Move focus right to `[3] Workspace`. |

### `[2] Tasks` Pane

| Key | Action |
| :--- | :--- |
| `j` / `k` or `↓` / `↑` | Move task selection. |
| `[` / `]` | Cycle filter (`Act` / `Today` / `Late` / `Done`). |
| `x` / `Space` | Toggle task completion (syncs both SQLite and Markdown line in place). |
| `a` | Open **Edit Task & Schedule** modal to create a new task (pre-fills today if filter is `Today`). |
| `e` | Open **Edit Task & Schedule** modal on the Title field. |
| `c` | Open **Edit Task & Schedule** modal focused directly on the inline **Calendar** picker (or switch Workspace to Calendar if no task exists). |
| `d` | Prompt confirmation to delete task from SQLite and its source `.md` file. |
| `Enter` | Open the task's source Markdown file in external editor. |

### `[3] Workspace` Views

- **Agent (`A`)**:
  - Multi-turn conversational transcript with live streaming chunks and tool progress badges (`[..tool]` / `[ok:tool]` / `[err:tool]`).
  - `j`/`k` scroll transcript; `[` / `]` step the active message cursor (`▸`).
  - `y` / `c` copy the selected message (or click any message's `[copy]` badge); `Y` copies the full transcript (uses `wl-copy`, `xclip`/`xsel`, `pbcopy`, or OSC 52).
  - `←`/`→` or `,`/`.` cycle referenced note pills (`ref: [1] ...`); `p` opens the selected reference in Preview; `o`/`Enter` opens it in `$EDITOR`.
  - With `[M:on]`, left-click any inline note path, `[[wikilink]]`, or bottom `ref:` pill to preview it; right-click or `Ctrl+click` to open directly in `$EDITOR`. Press `M` (or click `[M:on]`) anytime to release the mouse back to your terminal for drag selection.
  - `h` returns to the last left pane.
- **Preview (`P`)**: `j`/`k` scroll rendered Markdown; inline note paths and `[[wikilinks]]` are clickable (left-click previews linked note, right/Ctrl-click opens in `$EDITOR`); `Enter` / `e` opens the current note in external editor.
- **Calendar (`C`)**:
  - Month grid: `h`/`j`/`k`/`l` or arrows move cursor across days; `[` / `]` or `H` / `L` switch month; `t` jumps to today; `Space` / `Enter` enters the day's task list; `a` creates a task with the cursor date prefilled.
  - Day task list: `j`/`k` navigate tasks (`k` at row 0 returns to calendar grid); `x` / `Space` toggles completion; `e` edits; `d` deletes; `Enter` opens source file; `Esc` returns to calendar grid.
  - Legend markers: `*` active due tasks, `!` overdue tasks, `+` completed tasks.
- **Tags (`#`)**: `j`/`k` select tag; `Enter` filters Notes/Tasks by `#tag` and jumps to Notes + Preview (`Esc` clears tag filter).

### Modals & Command Bar (`:`)

- **Edit Task & Schedule (`TaskModal`)**:
  - `Tab` / `↓` and `Shift+Tab` / `↑` cycle fields: **Title -> Due -> Calendar -> Priority -> Tags -> Repeat**.
  - Inside **Calendar**: `h`/`j`/`k`/`l` move cursor and update due date; `[`/`]` change month; `t` sets today; `Space` picks cursor date; `c` / `Backspace` / `Delete` clears due date.
  - Inside **Priority**: `h`/`l`/`Space` cycle (`none` / `low` / `medium` / `high`); `0`..`3` set directly.
  - `Ctrl+s` or `Enter` saves; `Esc` cancels.
- **Search Modal (`/`)**: Type query (`Backspace` edits), `Ctrl+j`/`Ctrl+k` or `↓`/`↑` move selection, `Enter` opens selected file, `Esc` closes.
- **Command Bar (`:`)**:
  - `:cal` / `:calendar`, `:agent` / `:chat`, `:preview`, `:tags`
  - `:notes` / `:pages`, `:journals`, `:tasks`, `:today` / `:journal`
  - `:page [path]` / `:note [path]`, `:add [title]` / `:task [title]`
  - `:ask <query>`, `:mouse [on|off|toggle]`, `:sync` / `:refresh`, `:help`, `:q` / `:quit`

---

## External Editor (`nvim`) Integration

Editor resolution priority in [`Config::resolve_editor`](../tui/src/config.rs):
1. `LARPER_EDITOR` environment variable (explicit override)
2. `nvim` on `PATH`
3. `vim` on `PATH`
4. `VISUAL` / `EDITOR` environment variables
5. `vi` / `nano` on `PATH`

When launching an editor, [`run`](../tui/src/app.rs) acquires an `InputGate::pause()` guard that waits until the background stdin polling thread parks outside `crossterm::event::poll`/`read`, leaves raw mode + alternate screen, runs the editor with inherited stdio, restores the TUI, and drains any stale terminal events before redrawing. Once the editor exits, the note is re-parsed and indexed automatically.

---

## Terminal-Native ANSI Theme

[`Theme`](../tui/src/theme.rs) uses only `Color::Reset` and standard ANSI 16 named colors (`Blue`, `Cyan`, `DarkGray`, `Green`, `Yellow`, `Red`, `Magenta`)—verified by unit tests (`is_terminal_native_color`). There are no hardcoded RGB hex values or custom colorschemes; the TUI automatically inherits your terminal emulator's theme (Tokyo Night, Catppuccin, Gruvbox, Nord, light or dark).

---

## Regenerating Documentation Screenshots & Demo GIF

Screenshots and the interactive demo GIF in `docs/screenshots/` are rendered deterministically via `ratatui::backend::TestBackend` at `120x34` using synthetic sample data (no personal vault notes are ever read):

```bash
# Regenerate all 5 static PNGs + docs/screenshots/larper-demo.gif
./scripts/render_demo.sh

# Or invoke the Rust example directly for raw HTML inspection:
cargo run --manifest-path tui/Cargo.toml --example render_screenshots -- /tmp/larper_shots
cargo run --manifest-path tui/Cargo.toml --example render_screenshots -- --demo /tmp/larper_demo
```
