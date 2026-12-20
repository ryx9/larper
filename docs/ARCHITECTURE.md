# System Architecture

LARPer is a local-first Markdown knowledge base, task manager, hybrid RAG engine, and mobile sync platform. Plain Markdown files on disk remain the canonical user-authored data store; SQLite (`notes.db`) and FAISS (`faiss_index.bin`) act as structured and semantic indexes kept synchronized across every writer.

```
                         +----------------------------------+
                         |        Markdown Vault (.md)      |
                         |  journals/YYYY-MM-DD.md, pages/  |
                         +---------+--------------+---------+
                                   ^              |
                   direct/service  |              | watchdog FS events
                       writes      |              v
+------------------+     +---------+--------------+---------+     +--------------------+
|   Rust TUI       |     |   Python Core & Workers          |     |   Android App      |
|   (larper-tui)   |<--->|  - watchdog + ingestion worker   |<--->|  (Expo + SQLite)   |
|  - ratatui UI    |NDJSON|  - parser (blocks, tasks, tags) |HTTPS|  - Offline Outbox  |
|  - local SQLite  |stdio|  - FAISS + SentenceTransformer   |Tail- |  - Material You    |
|  - $EDITOR/nvim  |     |  - FastAPI (/api/*) & auth       |scale|    Widgets (x3)    |
+------------------+     +----------------+-----------------+     +--------------------+
                                          |
                                          v  HTTPS REST (60s poll + immediate trigger)
                         +----------------+-----------------+
                         |          Todoist API v1          |
                         |  Two-way reconciliation + 429    |
                         +----------------------------------+
```

---

## 1. Entrypoints & Runtime Topology

| Entrypoint | Purpose | Workers Started |
| :--- | :--- | :--- |
| `uv run python main.py` | Default desktop entrypoint. Launches the compiled Rust binary `tui/target/release/larper-tui` (auto-building with `cargo` if needed), falling back to Textual only if `--textual` / `--legacy-textual` is passed or `cargo` is unavailable. | Rust TUI spawns `python -m src.TUI.bridge` unless `--no-backend` is set. |
| `src/TUI/bridge.py` | Headless NDJSON stdio daemon backing the Rust TUI. Reserves real `stdout` strictly for JSON frames and redirects library `stdout` to `stderr`. | `init_db`, `watchdog`, `ingestion_worker`, `sync_worker` (Todoist), deferred `parser_worker`, `_preload_vector_db`, UI queue watcher, and `uvicorn` companion API (when `API_ENABLED=true` and not `--no-api`). |
| `uv run python api_server.py` | Standalone headless FastAPI companion server with CLI device pairing (`--pair`, `--rotate`, `--tokens`, `--revoke`). | Same background workers unless `--no-workers` is passed. |
| `uv run python main.py --textual` | Legacy Python Textual TUI (`src/TUI/app.py`). | Runs the Python asyncio event loop directly in-process. |

### Startup Latency Design

Both [`main.py`](../main.py) and [`src/TUI/bridge.py`](../src/TUI/bridge.py) keep startup off the critical path so the Rust TUI becomes interactive immediately:
1. [`main.py`](../main.py) uses strictly stdlib imports at the top level (~15 ms handoff to `larper-tui`) and auto-builds the release binary only when missing.
2. [`src/TUI/bridge.py`](../src/TUI/bridge.py) emits `{"event": "ready"}` immediately on startup without waiting on SQLite migrations, LLM SDK imports, or embedding weights.
3. `init_db()` initializes tables, migrations, and indexes asynchronously (`db_task`), while `start_agent_warmup()`, `watchdog`, `ingestion_worker`, `sync_worker`, `parser_worker`, `_preload_vector_db()` (`preload_all_rag_sync()`), and `uvicorn` (if `API_ENABLED=true`) run concurrently in background tasks and daemon threads.

### NDJSON Bridge Protocol (`src/TUI/bridge.py`)

`larper-tui` communicates with the Python backend over newline-delimited JSON on `stdin`/`stdout` (with library `stdout` redirected to `stderr`):

- **Client -> Bridge (`op`)**: `ping`, `ask` (`query`), `hybrid_search` (`query`, `limit`), `task_create`, `task_update`, `task_delete`, `note_delete`, `note_parse`, `shutdown`.
- **Bridge -> Client (`event`)**: `ready` (`llm_label`, `has_llm_key`, `api_running`, `todoist_enabled`), `agent_thinking`, `agent_tool_call`, `agent_tool_result`, `agent_chunk`, `agent_done` (`reply`, `intent`, `action_*`, `tool_calls`, `references`), `search_results`, `vault_changed`, `task_applied`, `note_applied`, `status`, `error`.

---

## 2. Markdown Ingestion & Storage Pipeline

```
watchdog (.md created/modified/deleted)
  -> event_queue
    -> ingestion_worker (src/ingestion/worker.py)
      -> processor (src/ingestion/processor.py)
        -> SQLite notes/blocks/tasks/block_tags/block_references
        -> parser_queue -> parser_worker -> embeddings
             ├─ Flat FAISS index (faiss_index.bin)
             └─ 3-level Hierarchical FAISS (.hier_doc.bin / .hier_para.bin / .hier_sent.bin / .hier_map.pkl)
        -> ui_update_queue -> bridge emits {"event":"vault_changed"}
```

### Vault Directory Layout & Repo Isolation

Vault discovery is shared cleanly between Rust ([`tui/src/data.rs`](../tui/src/data.rs)) and Python ([`src/services/workspace.py`](../src/services/workspace.py)):
- When `ACTIVE_FOLDER` contains `pages/` or `journals/` (**structured vault mode**), scanning is restricted exclusively to `pages/` (`note_type = "page"`) and `journals/YYYY-MM-DD.md` (`note_type = "journal"`), preventing repo documentation (`README.md`, `docs/`, `tui/`, `mobile/`, `src/`, `tests/`, `.venv/`, `target/`, `node_modules/`) from ever polluting the vault if `ACTIVE_FOLDER` points to a repository root.
- When neither `pages/` nor `journals/` exists (**flat vault mode**), `.md` files are indexed while still excluding hidden directories and known repo/build folders (`ROOT_REPO_DIRS`, `ROOT_REPO_DOCS`, `ALWAYS_EXCLUDED_DIRS`).

### SQLite Schema (`src/ingestion/db/schema.py`)

| Table | Role |
| :--- | :--- |
| `notes` | Canonical note metadata, `file_path`, `note_type`, `raw_content`, optimistic `revision`, `deleted_at`. |
| `blocks` | Parsed hierarchical Markdown blocks (`heading`, `paragraph`, `list_item`, `task`, `code`) with `level`, `position`, `parent_block`. |
| `tasks` | Extracted tasks with `is_done`, `is_deleted`, `due_date`, `todoist_due_timezone`, `priority`, `tags`, `recurrence`, `start_date`, `todolist_id`, `todoist_project_id`, `todoist_project_name`, `sync_status`, `revision`. |
| `block_tags` | Normalized `#tag` index per block for tag filtering and graph expansion. |
| `block_references` | Extracted `[[wikilink]]` graph edges (`source_block_id -> target_note_id / target_title`). |
| `sync_operations` | Idempotency log (`operation_id` primary key + cached `response_json`) for mobile outbox replay safety. |
| `api_tokens` | SHA-256 hashes of paired mobile bearer tokens (`token_prefix`, `name`, `last_used_at`, `revoked_at`). |
| `sync_log` | Audit log for ingestion and Todoist sync events/errors. |

---

## 3. Concurrency, Serialization & Zero-Duplicate Guarantees

Multiple surfaces can mutate notes and tasks concurrently (Rust TUI local CRUD, `$EDITOR`/`nvim`, FastAPI mobile endpoints, watchdog ingestion, and Todoist remote sync):

1. **Per-Note Async Locks (`src/services/locks.py`)**: Mutations to a specific note file path acquire `get_note_lock(path)` so read-modify-write cycles on Markdown never interleave.
2. **In-Place Markdown Upsert (`tui/src/markdown.rs` & `src/services/tasks_service.py`)**:
   - Updating a task edits its line in place (preserving `#tags`, `due:...`, priorities, recurrence, `proj:"..."`, and `<!-- todoist:ID -->` markers) rather than appending a second line.
   - Matching deduplicates equivalent task lines (`[ ]` / `[x]` / `TODO:` / `DONE:`) while keeping surrounding headings untouched.
3. **Stable Todoist Markers**: Remote Todoist tasks imported into `journals/YYYY-MM-DD.md` include `<!-- todoist:<id> -->`, preventing re-ingestion from creating duplicate SQLite rows (`tasks.todolist_id` is `UNIQUE`).
4. **Optimistic Concurrency Revisions**: `notes.revision` and `tasks.revision` increment on every mutation. Stale mobile `UPDATE_*` / `DELETE_*` requests return HTTP `409 Conflict` with the current `server_state` so the user can choose **Keep Mine** or **Use Laptop**.
5. **External Editor Input Handoff (`InputGate` in `tui/src/app.rs`)**: Launching `nvim` pauses the stdin background reader thread cleanly via a `Mutex` + `Condvar` handshake before leaving alternate screen, preventing keystroke theft (`Esc`, `:`, `:q`).

---

## 4. Hybrid Search & Conversational Agentic RAG

- **Flat + Multi-Hierarchical Vector DB (`src/rag/vector_db.py`, `src/rag/multi_hierarchical.py`)**:
  - Maintains both the block-level flat FAISS index (`faiss_index.bin`) and a 3-granularity `IndexFlatIP` index suite: **Document** (`.hier_doc.bin`), **Paragraph/Block** (`.hier_para.bin`), and **Sentence** (`.hier_sent.bin`) sharing `.hier_map.pkl`, using `all-MiniLM-L6-v2` by default.
- **Hybrid Retrieval (`src/rag/retrieval.py`, `src/rag/enhanced_retrieval.py`)**: Combines weighted signals over non-deleted blocks:
  - Multi-granular FAISS cosine similarity (`0.55`)
  - Lexical keyword overlap (`0.20`)
  - Explicit `#tag` / tag-word match (`0.15`)
  - Temporal proximity against dates in text and task due dates (`0.15`)
  - Graph expansion via parent/child blocks, file-path segments, `[[wikilinks]]`, and shared `#tags` (`0.10`)
- **Fuzzy / Substring Search (`src/rag/search_tools.py`, `tui/src/fuzzy.rs`)**: Instant local fuzzy scoring in Rust merged with backend `fzf_search` / `hybrid_search` hits in the `/` Search modal.
- **Conversational Agent (`src/agent/personal_manager.py`)**:
  - **Providers & Fallback**: Tries **Gemini** (`GEMINI_MODEL`, falling back through `gemini-flash-lite-latest` and `gemini-flash-latest` on 503/404), then **OpenRouter** (`OPENROUTER_MODEL`, default `openai/gpt-4.1-mini`), and finally an offline local multi-source synthesizer when no external LLM is reachable. (`ANTHROPIC_API_KEY` is still surfaced in `config.py` / `bridge.py` status labels.)
  - **Multi-Round Tool Loop (`MAX_TOOL_ROUNDS = 6`, `MAX_OUTPUT_TOKENS = 4096`, `MAX_CONTINUATIONS = 2`)**: Exposes **9 tools** — `search_notes`, `list_notes`, `tag_search`, `fuzzy_search`, `reference_search`, `graph_expansion`, `get_note` (smart path/wikilink resolution + `start_line`/`end_line` slicing capped at `MAX_NOTE_CHARS = 12000`), `backtrack`, and `get_todos`.
  - **Working Memory & Clickable Citations**: Retains rolling dialogue history (`MAX_HISTORY = 24` messages / 12 turns) plus inspected-source working memory (`MAX_WORKING_MEMORY_TURNS = 6`) so follow-up questions resolve naturally, and returns structured `references` + inline vault paths streamed to `larper-tui` (`agent_tool_call`, `agent_tool_result`, `agent_chunk`, `agent_done`) or `/api/ask`.
