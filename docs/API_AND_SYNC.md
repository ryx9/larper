# Companion REST API, Pairing & Sync Guide

LARPer exposes an authenticated FastAPI server (`src/api/`) used by the Expo Android companion (`mobile/`) over private **Tailscale Serve** HTTPS. By default it binds to `127.0.0.1:8765` and runs embedded inside the TUI backend (`API_ENABLED=true`) or standalone via `api_server.py`.

---

## 1. Authentication & Device Pairing

Every `/api/*` endpoint except `GET /api/health` requires `Authorization: Bearer <token>`.

### Accepted Credentials (`src/api/auth.py`)
1. **Per-device SQLite tokens (`api_tokens`)**: Random `larp_...` bearer secrets created by `--pair`, `--rotate`, or `POST /api/tokens`. Only the SHA-256 hash (`token_hash`) and short display prefix (`token_prefix`) are persisted in SQLite.
2. **Static override (`LARPER_API_TOKEN`)**: Optional environment variable / `.env` secret checked alongside SQLite tokens.

### Pairing CLI (`api_server.py`)

```bash
# Mint a device token + print terminal QR code (larper://pair?url=...&token=...)
uv run python api_server.py --pair --device "Pixel 9"

# List paired devices and revocation status
uv run python api_server.py --tokens

# Revoke a lost device by numeric ID
uv run python api_server.py --revoke 2

# Revoke previous tokens for a device label and issue a fresh QR
uv run python api_server.py --rotate --device "Pixel 9"

# Pair and stay running as foreground API server
uv run python api_server.py --pair --serve
```

See [docs/MOBILE_SETUP.md](MOBILE_SETUP.md) for Tailscale Serve (`./scripts/start_tailscale_serve.sh [--device "..."] [--no-qr]`) and Android home screen widget setup.

---

## 2. REST API Reference (`src/api/routes.py`)

### Health & Tokens

| Method | Path | Auth | Description |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/health` | No | Server status, `auth_required`, UTC `server_time`, note and active/completed task counts. |
| `GET` | `/api/tokens` | Yes | List paired device tokens (`?include_revoked=true` optional). |
| `POST` | `/api/tokens` | Yes | Mint a new device token and return `pairing_uri` with detected Tailscale Serve URL. |
| `DELETE` | `/api/tokens/{token_id}` | Yes | Revoke a paired device token. |

### Notes & Tags

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/notes` | List notes. Supports `tag`, `note_type` (`journal`/`page`), `q`, `limit` (`1..1000`), `offset`, `include_content=true`. Triggers a throttled (`5s`) workspace sync on `offset=0`. |
| `GET` | `/api/notes/by-path?path=...` | Fetch full `NoteDetail` by relative vault path. |
| `POST` | `/api/notes` | Create note (`title`, `content`, optional `file_path`, `note_type` = `"page"` \| `"journal"`, `operation_id`). Paths under `journals/` or `pages/` normalize cleanly relative to `ACTIVE_FOLDER`. |
| `GET` | `/api/notes/{note_id}` | Fetch `NoteDetail` (including `backlinks`) by ID. |
| `PATCH` | `/api/notes/{note_id}` | Update `title`/`content` with optional `base_revision` and `operation_id`. Returns `409 Conflict` on stale revision. |
| `DELETE` | `/api/notes/{note_id}` | Delete note from SQLite and disk (`?base_revision=&operation_id=`). |
| `GET` | `/api/tags` | List all extracted `#tags` with usage counts. |

### Tasks

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/tasks` | List tasks (`status=all\|active\|done\|today\|overdue`, `priority`, `tag`, `due_before`, `due_after`, `overdue=true`, `q`, `limit`, `offset`). Triggers a throttled (`5s`) workspace sync on `offset=0`. |
| `POST` | `/api/tasks` | Create task (`title`, `due_date`, `priority`, `tags`, `recurrence`, optional `note_id`/`file_path`, `operation_id`). Appends task line to the target note (or today's journal) and updates SQLite. |
| `GET` | `/api/tasks/{task_id}` | Fetch `TaskItem` by ID. |
| `PATCH` | `/api/tasks/{task_id}` | Update task fields (`title`, `is_done`, `due_date`, `priority`, `tags`, `recurrence`, `base_revision`, `operation_id`). Rewrites the Markdown task line in place cleanly without duplication. |
| `DELETE` | `/api/tasks/{task_id}` | Delete task from SQLite and its source `.md` file (`?base_revision=&operation_id=`). |

### Search, RAG & Outbox Sync

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/search` | Hybrid or mode-scoped search (`q`, `mode=hybrid\|fuzzy\|tags`, `tag`, `k=1..50`). |
| `POST` | `/api/ask` | Query [`PersonalManagerAgent`](../src/agent/personal_manager.py) (`query`, `history` list of `{"role": "user" \| "assistant", "content": ...}` turns, `k=1..20`) and return `answer`, `sources` (`note_id`, `title`, `file_path`, `excerpt`, `score`), `tool_calls`, and `mode`. |
| `POST` | `/api/sync/operations` | Execute an ordered batch of mobile outbox mutations idempotently. |
| `GET` | `/api/sync/status` | Return server watermark timestamp, note/task counts, max revisions, and recent operations summary. |

---

## 3. Mobile Offline Outbox & Conflict Resolution

The Android app stores full Markdown bodies and tasks locally in `expo-sqlite` (`larper_mobile.db`) and queues mutations in `outbox_operations` with client-generated UUID `operation_id`s:

1. **Supported Operations (`src/services/sync_service.py`)**:
   - `CREATE_NOTE`, `UPDATE_NOTE`, `DELETE_NOTE`
   - `CREATE_TASK`, `UPDATE_TASK`, `COMPLETE_TASK`, `DELETE_TASK`
2. **Batch Local-ID Resolution**: Within a single `POST /api/sync/operations` batch, `client_note_id` / `client_task_id` created earlier in the batch resolve to their newly assigned server IDs for subsequent operations.
3. **Idempotency**: Applied results are persisted in SQLite `sync_operations(operation_id)`. Retrying a batch over flaky mobile networks returns the cached response with `"duplicate": true` instead of double-creating notes or tasks.
4. **Optimistic Revision Conflicts**: Mutations carry `base_revision`. If the note or task changed on the laptop since the phone last pulled, the endpoint returns `status: "conflict"` (or HTTP `409`) along with `expected_revision`, `current_revision`, and `server_state`. Mobile surfaces **Keep Mine** (re-applies against `current_revision`) or **Use Laptop** (overwrites local cache with `server_state`).
5. **Retry Cadence**: Failed flushes retry with exponential backoff capped at 5 minutes (`2s -> 4s -> 8s ... -> 5m`), plus immediate flush on app foregrounding and connectivity restoration.

---

## 4. Two-Way Todoist Synchronization (`src/ingestion/sync_worker.py`)

When `TODOIST_ENABLED=true` and `TODOIST_API_KEY` is configured:
- Runs at startup, immediately when signaled by local task mutations (`sync_trigger`), and every `TODOIST_SYNC_INTERVAL_SECONDS` (default `60`).
- **Local -> Todoist**: Tasks with `sync_status IN ('local', 'pending')` are created, updated, completed/reopened, or deleted in Todoist. Project assignment uses `proj:"Project Name"` (whereas `#ProjectName` remains a label).
- **Todoist -> Local**: Remote tasks and recent completions are imported into `journals/YYYY-MM-DD.md` (with `<!-- todoist:<id> -->` HTML comment markers to guarantee deduplication across future Markdown re-parses) and synced into SQLite.
- **Rate Limits & Errors**: HTTP `429` honors the `Retry-After` header with bounded backoff. Non-retryable `4xx` errors mark the task `sync_status='error'` and write an entry in `sync_log` instead of crashing the worker.
