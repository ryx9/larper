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

Both `main.py` and `src/TUI/bridge.py` defer importing `sentence-transformers` and `faiss` off the startup critical path:
1. `init_db()` initializes tables, migrations, and indexes (`<50 ms` on a warm filesystem).
2. Watchdog, ingestion, and Todoist sync tasks start immediately.
3. `parser_worker` and `_preload_vector_db()` import heavy ML modules inside background coroutines / executor threads while the TUI is already interactive.

---

## 2. Markdown Ingestion & Storage Pipeline

```
watchdog (.md created/modified/deleted)
  -> event_queue
    -> ingestion_worker (src/ingestion/worker.py)
      -> processor (src/ingestion/processor.py)
        -> SQLite notes/blocks/tasks/block_tags/block_references
        -> parser_queue -> parser_worker -> embeddings -> FAISS index (faiss_index.bin)
        -> ui_update_queue -> bridge emits {"event":"vault_changed"}
```

### Vault Directory Layout

All `.md` files under `ACTIVE_FOLDER` (excluding hidden directories such as `.git`, `.venv`, `.cache`) are indexed:
- `journals/YYYY-MM-DD.md` — daily journal entries (`note_type = "journal"`).
- `pages/...` or top-level `.md` notes — standalone pages (`note_type = "page"`).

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

## 4. Hybrid Search & Agentic RAG

- **Retrieval (`src/rag/retrieval.py`)**: Combines weighted signals over non-deleted blocks:
  - Embedding cosine similarity via FAISS (`all-MiniLM-L6-v2` by default, weight `0.55`)
  - Lexical keyword overlap (`0.20`)
  - Explicit `#tag` / tag-word match (`0.15`)
  - Temporal proximity against dates in text and task due dates (`0.15`)
  - Graph expansion via parent/child blocks, `[[wikilinks]]`, and shared tags (`0.10`)
- **Fuzzy / Substring Search (`src/rag/search_tools.py`, `tui/src/fuzzy.rs`)**: Instant local fuzzy scoring in Rust merged with backend `fzf_search` / `hybrid_search` hits in the `/` Search modal.
- **Agent (`src/agent/personal_manager.py`)**: Multi-round tool-calling loop (`MAX_TOOL_ROUNDS = 5`) exposing `search_notes`, `tag_search`, `fuzzy_search`, `reference_search`, `graph_expansion`, `get_note`, `backtrack`, and `get_todos`. Streams chunks back to the TUI (`agent_chunk`, `agent_tool_call`, `agent_done`) or `/api/ask`.
