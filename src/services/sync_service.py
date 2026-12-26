from __future__ import annotations

from datetime import datetime, timezone
import json
import logging
from typing import Any

from src.ingestion.db.connection import get_connection
from src.services import notes_service, tasks_service
from src.services.exceptions import NotFoundError, RevisionConflictError, ValidationError

log = logging.getLogger(__name__)

SUPPORTED_OPERATIONS = {
    "CREATE_NOTE",
    "UPDATE_NOTE",
    "DELETE_NOTE",
    "CREATE_TASK",
    "UPDATE_TASK",
    "COMPLETE_TASK",
    "DELETE_TASK",
}


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


async def process_sync_operations(
    operations: list[dict[str, Any]],
    *,
    schedule_embeddings: bool = True,
) -> dict[str, Any]:
    """Process an ordered batch of mobile outbox operations idempotently."""
    results: list[dict[str, Any]] = []
    id_map_notes: dict[str, int] = {}
    id_map_tasks: dict[str, int] = {}

    any_applied = False
    dirty_paths: set[str | None] = set()

    for op in operations:
        op_id = str(op.get("operation_id") or "").strip()
        op_type = str(op.get("operation_type") or "").strip().upper()
        payload = dict(op.get("payload") or {})
        created_at = str(op.get("created_at") or _utc_now())
        base_revision = op.get("base_revision")

        if not op_id:
            results.append(
                {
                    "operation_id": "",
                    "operation_type": op_type,
                    "status": "rejected",
                    "error": "operation_id is required",
                }
            )
            continue

        if op_type not in SUPPORTED_OPERATIONS:
            results.append(
                {
                    "operation_id": op_id,
                    "operation_type": op_type,
                    "status": "rejected",
                    "error": f"Unsupported operation_type: {op_type}",
                }
            )
            continue

        # 1. Idempotency check — return cached result if already processed
        async with get_connection() as conn:
            cursor = await conn.execute(
                "SELECT status, entity_type, entity_id, response_json FROM sync_operations WHERE operation_id = ?",
                (op_id,),
            )
            existing = await cursor.fetchone()

        if existing:
            cached = json.loads(existing["response_json"])
            cached["duplicate"] = True
            results.append(cached)
            if existing["entity_type"] == "note" and payload.get("client_id") and existing["entity_id"]:
                id_map_notes[str(payload["client_id"])] = int(existing["entity_id"])
            if existing["entity_type"] == "task" and payload.get("client_id") and existing["entity_id"]:
                id_map_tasks[str(payload["client_id"])] = int(existing["entity_id"])
            continue

        # Resolve any client-local IDs created earlier in the same batch
        if payload.get("client_note_id") and str(payload["client_note_id"]) in id_map_notes:
            payload.setdefault("note_id", id_map_notes[str(payload["client_note_id"])])
        if payload.get("client_task_id") and str(payload["client_task_id"]) in id_map_tasks:
            payload.setdefault("task_id", id_map_tasks[str(payload["client_task_id"])])

        entity_type = "note" if op_type.endswith("_NOTE") else "task"
        entity_id: int | None = None
        outcome: dict[str, Any]

        try:
            if op_type == "CREATE_NOTE":
                note = await notes_service.create_note(
                    title=str(payload.get("title") or ""),
                    content=str(payload.get("content") or payload.get("raw_content") or ""),
                    file_path=payload.get("file_path"),
                    note_type=str(payload.get("note_type") or "page"),
                    schedule_embeddings=schedule_embeddings,
                )
                entity_id = int(note["id"])
                if payload.get("client_id"):
                    id_map_notes[str(payload["client_id"])] = entity_id
                outcome = {
                    "operation_id": op_id,
                    "operation_type": op_type,
                    "status": "applied",
                    "entity_type": "note",
                    "entity_id": entity_id,
                    "revision": note["revision"],
                    "entity": note,
                    "duplicate": False,
                }

            elif op_type == "UPDATE_NOTE":
                nid = _require_int(payload.get("note_id") or payload.get("id"), "note_id")
                note = await notes_service.update_note(
                    nid,
                    title=payload.get("title"),
                    content=payload.get("content") if "content" in payload else payload.get("raw_content"),
                    base_revision=base_revision,
                    schedule_embeddings=schedule_embeddings,
                )
                entity_id = int(note["id"])
                outcome = {
                    "operation_id": op_id,
                    "operation_type": op_type,
                    "status": "applied",
                    "entity_type": "note",
                    "entity_id": entity_id,
                    "revision": note["revision"],
                    "entity": note,
                    "duplicate": False,
                }

            elif op_type == "DELETE_NOTE":
                nid = _require_int(payload.get("note_id") or payload.get("id"), "note_id")
                res = await notes_service.delete_note_by_id(
                    nid, base_revision=base_revision
                )
                entity_id = nid
                outcome = {
                    "operation_id": op_id,
                    "operation_type": op_type,
                    "status": "applied",
                    "entity_type": "note",
                    "entity_id": entity_id,
                    "entity": res,
                    "duplicate": False,
                }

            elif op_type == "CREATE_TASK":
                task = await tasks_service.create_task(
                    title=str(payload.get("title") or ""),
                    due_date=payload.get("due_date"),
                    priority=payload.get("priority"),
                    tags=payload.get("tags"),
                    recurrence=payload.get("recurrence"),
                    note_id=payload.get("note_id"),
                    file_path=payload.get("file_path"),
                    schedule_embeddings=schedule_embeddings,
                )
                entity_id = int(task["id"])
                if payload.get("client_id"):
                    id_map_tasks[str(payload["client_id"])] = entity_id
                outcome = {
                    "operation_id": op_id,
                    "operation_type": op_type,
                    "status": "applied",
                    "entity_type": "task",
                    "entity_id": entity_id,
                    "revision": task["revision"],
                    "entity": task,
                    "duplicate": False,
                }

            elif op_type == "UPDATE_TASK":
                tid = _require_int(payload.get("task_id") or payload.get("id"), "task_id")
                kwargs: dict[str, Any] = {"base_revision": base_revision}
                for key in ("title", "is_done", "due_date", "priority", "tags", "recurrence"):
                    if key in payload:
                        kwargs[key] = payload[key]
                task = await tasks_service.update_task(tid, **kwargs)
                entity_id = int(task["id"])
                outcome = {
                    "operation_id": op_id,
                    "operation_type": op_type,
                    "status": "applied",
                    "entity_type": "task",
                    "entity_id": entity_id,
                    "revision": task["revision"],
                    "entity": task,
                    "duplicate": False,
                }

            elif op_type == "COMPLETE_TASK":
                tid = _require_int(payload.get("task_id") or payload.get("id"), "task_id")
                is_done = bool(payload.get("is_done", True))
                task = await tasks_service.update_task(
                    tid, is_done=is_done, base_revision=base_revision
                )
                entity_id = int(task["id"])
                outcome = {
                    "operation_id": op_id,
                    "operation_type": op_type,
                    "status": "applied",
                    "entity_type": "task",
                    "entity_id": entity_id,
                    "revision": task["revision"],
                    "entity": task,
                    "duplicate": False,
                }

            elif op_type == "DELETE_TASK":
                tid = _require_int(payload.get("task_id") or payload.get("id"), "task_id")
                res = await tasks_service.delete_task(tid, base_revision=base_revision)
                entity_id = tid
                outcome = {
                    "operation_id": op_id,
                    "operation_type": op_type,
                    "status": "applied",
                    "entity_type": "task",
                    "entity_id": entity_id,
                    "entity": res,
                    "duplicate": False,
                }
            else:
                raise ValidationError(f"Unhandled operation {op_type}")

        except RevisionConflictError as exc:
            entity_id = int(exc.entity_id) if str(exc.entity_id).isdigit() else None
            outcome = {
                "operation_id": op_id,
                "operation_type": op_type,
                "status": "conflict",
                "entity_type": exc.entity_type,
                "entity_id": entity_id,
                "expected_revision": exc.expected_revision,
                "current_revision": exc.current_revision,
                "server_state": exc.server_state,
                "error": str(exc),
                "duplicate": False,
            }
        except NotFoundError as exc:
            outcome = {
                "operation_id": op_id,
                "operation_type": op_type,
                "status": "rejected",
                "entity_type": entity_type,
                "error": str(exc),
                "duplicate": False,
            }
        except ValidationError as exc:
            outcome = {
                "operation_id": op_id,
                "operation_type": op_type,
                "status": "rejected",
                "entity_type": entity_type,
                "error": str(exc),
                "duplicate": False,
            }
        except Exception as exc:
            log.exception("Sync operation %s (%s) failed", op_id, op_type)
            outcome = {
                "operation_id": op_id,
                "operation_type": op_type,
                "status": "rejected",
                "entity_type": entity_type,
                "error": str(exc),
                "duplicate": False,
            }

        # Record processed operation for idempotency (applied, conflict, and permanent rejections)
        if outcome["status"] in ("applied", "conflict", "rejected"):
            await _record_operation(
                op_id=op_id,
                op_type=op_type,
                entity_type=entity_type,
                entity_id=entity_id,
                status=outcome["status"],
                response_data=outcome,
                created_at=created_at,
            )

        results.append(outcome)
        if outcome["status"] == "applied":
            any_applied = True
            ent = outcome.get("entity")
            if isinstance(ent, dict) and ent.get("file_path"):
                dirty_paths.add(str(ent["file_path"]))
            else:
                dirty_paths.add(None)

    if any_applied:
        try:
            from pathlib import Path
            from src.core.events import SyncEvent
            from src.core.queue import ui_update_queue

            for p in dirty_paths or {None}:
                await ui_update_queue.put(
                    SyncEvent(path=Path(p) if p else None, source="mobile")
                )
        except Exception:
            pass

    status_summary = await get_sync_status()
    return {
        "results": results,
        "server_time": _utc_now(),
        "sync_status": status_summary,
    }


def _require_int(val: Any, field: str) -> int:
    if val is None or isinstance(val, bool):
        raise ValidationError(f"{field} is required")
    try:
        return int(val)
    except (TypeError, ValueError) as exc:
        raise ValidationError(f"{field} must be an integer") from exc


async def _record_operation(
    *,
    op_id: str,
    op_type: str,
    entity_type: str,
    entity_id: int | None,
    status: str,
    response_data: dict[str, Any],
    created_at: str,
) -> None:
    now = _utc_now()
    async with get_connection() as conn:
        await conn.execute(
            """
            INSERT OR IGNORE INTO sync_operations
                (operation_id, operation_type, entity_type, entity_id, status, response_json, created_at, applied_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                op_id,
                op_type,
                entity_type,
                entity_id,
                status,
                json.dumps(response_data),
                created_at,
                now,
            ),
        )
        await conn.commit()


async def get_sync_status() -> dict[str, Any]:
    try:
        await notes_service.ensure_workspace_synced_recently(max_age_seconds=5.0)
    except Exception:
        log.exception("Workspace reconciliation check failed during sync status")

    async with get_connection() as conn:
        n_cur = await conn.execute(
            """
            SELECT
                SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS cnt,
                SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS deleted_cnt,
                COALESCE(MAX(CASE WHEN deleted_at IS NULL THEN revision ELSE 0 END), 0) AS max_rev,
                MAX(CASE WHEN deleted_at IS NULL THEN updated_at ELSE NULL END) AS last_updated
            FROM notes
            """
        )
        n_row = await n_cur.fetchone()

        t_cur = await conn.execute(
            """
            SELECT
                SUM(CASE WHEN is_deleted = 0 AND is_done = 0 THEN 1 ELSE 0 END) AS active_cnt,
                SUM(CASE WHEN is_deleted = 0 AND is_done = 1 THEN 1 ELSE 0 END) AS done_cnt,
                SUM(CASE WHEN is_deleted = 1 THEN 1 ELSE 0 END) AS deleted_cnt,
                COALESCE(MAX(CASE WHEN is_deleted = 0 THEN revision ELSE 0 END), 0) AS max_rev,
                MAX(updated_at) AS last_updated
            FROM tasks
            """
        )
        t_row = await t_cur.fetchone()

        op_cur = await conn.execute(
            """
            SELECT operation_id, operation_type, entity_type, entity_id, status, applied_at
            FROM sync_operations
            ORDER BY applied_at DESC
            LIMIT 20
            """
        )
        ops = [dict(r) for r in await op_cur.fetchall()]

    return {
        "server_time": _utc_now(),
        "note_count": int(n_row["cnt"] or 0),
        "active_task_count": int(t_row["active_cnt"] or 0),
        "completed_task_count": int(t_row["done_cnt"] or 0),
        "deleted_note_count": int(n_row["deleted_cnt"] or 0),
        "deleted_task_count": int(t_row["deleted_cnt"] or 0),
        "max_note_revision": int(n_row["max_rev"] or 0),
        "max_task_revision": int(t_row["max_rev"] or 0),
        "last_note_updated_at": n_row["last_updated"],
        "last_task_updated_at": t_row["last_updated"],
        "recent_operations": ops,
    }
