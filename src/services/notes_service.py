from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import logging
from pathlib import Path
from typing import Any

from src.ingestion.db.blocks import (
    get_block_ids_for_note,
    insert_blocks,
    insert_references,
)
from src.ingestion.db.connection import get_connection
from src.ingestion.db.notes import upsert_note
from src.ingestion.db.tags import insert_block_tags
from src.ingestion.db.tasks import insert_tasks
from src.ingestion.parser.core import parse_markdown
from src.ingestion.parser.worker import (
    _generate_embeddings_async,
    _generate_hierarchical_embeddings_async,
    _resolve_references,
)
from src.services.exceptions import NotFoundError, RevisionConflictError, ValidationError
from src.services.locks import get_note_lock
from src.services.workspace import (
    display_path,
    find_note_path,
    get_active_folder,
    iter_markdown_files,
    normalize_note_path,
    slugify_title,
)

log = logging.getLogger(__name__)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _schedule_note_embeddings(
    block_ids: list[int],
    blocks: list[dict[str, Any]],
    note_id: int,
    title: str,
    file_path: str,
) -> None:
    if not block_ids or not blocks:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return

    contents = [b["content"] for b in blocks]
    titles_list = [title] * len(block_ids)
    paths_list = [file_path] * len(block_ids)
    loop.create_task(_generate_embeddings_async(block_ids, contents, note_id))
    loop.create_task(
        _generate_hierarchical_embeddings_async(
            block_ids, contents, note_id, titles_list, paths_list
        )
    )


def _purge_embeddings(block_ids: list[int]) -> None:
    if not block_ids:
        return
    try:
        from src.rag.vector_db import _get_vector_db

        _get_vector_db().remove_by_block_ids(block_ids)
    except Exception as exc:
        log.debug("VectorDB cleanup skipped/failed: %s", exc)
    try:
        from src.rag.multi_hierarchical import get_hierarchical_db

        get_hierarchical_db().remove_block_ids(block_ids)
    except Exception as exc:
        log.debug("HierarchicalDB cleanup skipped/failed: %s", exc)


async def _parse_and_persist_note_unlocked(
    path: Path,
    raw_content: str | None = None,
    *,
    event_type: str = "modified",
    schedule_embeddings: bool = True,
) -> dict[str, Any] | None:
    """Parse a markdown note and persist note, blocks, tags, tasks, and references (caller holds lock)."""
    resolved = path.resolve()
    if raw_content is None:
        raw_content = resolved.read_text(encoding="utf-8")

    rel = display_path(resolved)
    note_type = "journal" if "journals" in Path(rel).parts else "page"
    title, blocks, tasks, references, block_tags = parse_markdown(resolved, raw_content)

    note_id = await upsert_note(str(resolved), title, note_type, raw_content, event_type)
    if note_id < 0:
        return None

    old_block_ids = await get_block_ids_for_note(note_id)
    if old_block_ids and schedule_embeddings:
        _purge_embeddings(old_block_ids)

    block_ids = await insert_blocks(note_id, blocks)
    local_to_db = {local_idx: db_id for local_idx, db_id in enumerate(block_ids)}
    for task in tasks:
        task["block_id"] = local_to_db.get(task["block_id"])
    for tag in block_tags:
        tag["block_id"] = local_to_db.get(tag["block_id"])
    for ref in references:
        if ref.get("source_block_id") is not None:
            ref["source_block_id"] = local_to_db.get(ref["source_block_id"])

    await insert_block_tags(block_ids, block_tags)
    await insert_tasks(note_id, tasks)
    if references:
        resolved_refs = await _resolve_references(references)
        if resolved_refs:
            await insert_references(note_id, resolved_refs)
    else:
        await insert_references(note_id, [])

    if schedule_embeddings:
        _schedule_note_embeddings(block_ids, blocks, note_id, title, str(resolved))

    return await get_note(note_id)


async def parse_and_persist_note(
    path: Path,
    raw_content: str | None = None,
    *,
    event_type: str = "modified",
    schedule_embeddings: bool = True,
) -> dict[str, Any] | None:
    """Parse a markdown note and persist note, blocks, tags, tasks, and references."""
    resolved = path.resolve()
    async with get_note_lock(resolved):
        return await _parse_and_persist_note_unlocked(
            resolved,
            raw_content,
            event_type=event_type,
            schedule_embeddings=schedule_embeddings,
        )


import time

_workspace_scan_times: dict[str, float] = {}
_workspace_scan_active: set[str] = set()


def _parse_iso_epoch(raw: str | None) -> float:
    if not raw:
        return 0.0
    try:
        dt = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except (ValueError, TypeError):
        return 0.0


async def sync_workspace_files(
    *,
    schedule_embeddings: bool = False,
    cleanup_missing: bool = True,
) -> int:
    """Reconcile markdown files in pages/ and journals/ with SQLite (new, edited, deleted)."""
    files = iter_markdown_files()
    base = get_active_folder()

    async with get_connection() as conn:
        cursor = await conn.execute(
            "SELECT id, file_path, raw_content, updated_at, deleted_at FROM notes"
        )
        rows = await cursor.fetchall()

    known_by_path: dict[str, dict[str, Any]] = {}
    for r in rows:
        try:
            key = str(Path(r["file_path"]).resolve())
        except OSError:
            key = str(r["file_path"])
        known_by_path[key] = dict(r)

    disk_paths: set[str] = set()
    changed = 0
    for fp in files:
        abs_path = str(fp.resolve())
        disk_paths.add(abs_path)
        existing = known_by_path.get(abs_path)
        if not existing or existing["deleted_at"] is not None:
            await parse_and_persist_note(
                fp,
                event_type="created",
                schedule_embeddings=schedule_embeddings,
            )
            changed += 1
            continue

        try:
            mtime = fp.stat().st_mtime
        except OSError:
            continue
        db_epoch = _parse_iso_epoch(existing.get("updated_at"))
        if mtime > db_epoch + 2.0:
            try:
                disk_text = fp.read_text(encoding="utf-8")
            except OSError:
                continue
            if disk_text != (existing.get("raw_content") or ""):
                await parse_and_persist_note(
                    fp,
                    disk_text,
                    event_type="modified",
                    schedule_embeddings=schedule_embeddings,
                )
                changed += 1

    if cleanup_missing:
        missing_ids: list[int] = []
        now = _utc_now()
        for abs_path, existing in known_by_path.items():
            if existing["deleted_at"] is not None or abs_path in disk_paths:
                continue
            p = Path(abs_path)
            try:
                p.resolve().relative_to(base)
            except (ValueError, OSError):
                continue
            missing_ids.append(int(existing["id"]))

        if missing_ids:
            placeholders = ",".join("?" * len(missing_ids))
            async with get_connection() as conn:
                await conn.execute(
                    f"UPDATE notes SET deleted_at = ?, updated_at = ?, revision = COALESCE(revision, 1) + 1 WHERE id IN ({placeholders}) AND deleted_at IS NULL",
                    [now, now, *missing_ids],
                )
                await conn.execute(
                    f"UPDATE tasks SET is_deleted = 1, updated_at = ?, revision = COALESCE(revision, 1) + 1 WHERE note_id IN ({placeholders}) AND is_deleted = 0",
                    [now, *missing_ids],
                )
                await conn.commit()
            changed += len(missing_ids)

    return changed


async def ensure_workspace_synced_recently(max_age_seconds: float = 5.0) -> int:
    """Run a fast throttled workspace scan so disk edits reflect promptly on mobile."""
    key = str(get_active_folder())
    now_mono = time.monotonic()
    last = _workspace_scan_times.get(key, 0.0)
    if key in _workspace_scan_active or (now_mono - last) < max_age_seconds:
        return 0
    _workspace_scan_active.add(key)
    try:
        changed = await sync_workspace_files(schedule_embeddings=False, cleanup_missing=True)
        _workspace_scan_times[key] = time.monotonic()
        return changed
    finally:
        _workspace_scan_active.discard(key)


def _excerpt_from_content(raw_content: str | None, max_len: int = 180) -> str:
    if not raw_content:
        return ""
    lines = [
        ln.strip()
        for ln in raw_content.splitlines()
        if ln.strip() and not ln.strip().startswith("# ")
    ]
    text = " ".join(lines) if lines else raw_content.strip()
    text = " ".join(text.split())
    if len(text) <= max_len:
        return text
    return text[: max_len - 1].rstrip() + "…"


async def _fetch_note_tags(conn: Any, note_ids: list[int]) -> dict[int, list[str]]:
    if not note_ids:
        return {}
    placeholders = ",".join("?" * len(note_ids))
    cursor = await conn.execute(
        f"""
        SELECT b.note_id, LOWER(bt.tag) AS tag
        FROM block_tags bt
        JOIN blocks b ON bt.block_id = b.id
        WHERE b.note_id IN ({placeholders})
        GROUP BY b.note_id, LOWER(bt.tag)
        ORDER BY LOWER(bt.tag)
        """,
        note_ids,
    )
    tags_by_note: dict[int, list[str]] = {nid: [] for nid in note_ids}
    for row in await cursor.fetchall():
        tags_by_note.setdefault(row["note_id"], []).append(row["tag"])
    return tags_by_note


def _serialize_note_row(
    row: Any,
    *,
    tags: list[str] | None = None,
    include_content: bool = True,
    backlinks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    raw_content = row["raw_content"] or ""
    fp = Path(row["file_path"])
    if include_content and fp.is_file():
        try:
            raw_content = fp.read_text(encoding="utf-8")
        except OSError:
            pass
    now = _utc_now()
    created_at = row["created_at"] or row["updated_at"] or now
    updated_at = row["updated_at"] or created_at
    title = (row["title"] or "").strip() or fp.stem or "Untitled"
    note_type = row["note_type"] if row["note_type"] in ("page", "journal") else "page"
    data: dict[str, Any] = {
        "id": row["id"],
        "file_path": display_path(row["file_path"]),
        "title": title,
        "note_type": note_type,
        "tags": tags or [],
        "excerpt": _excerpt_from_content(raw_content),
        "created_at": str(created_at),
        "updated_at": str(updated_at),
        "revision": row["revision"] if "revision" in row.keys() and row["revision"] is not None else 1,
    }
    if include_content:
        data["raw_content"] = raw_content
    if backlinks is not None:
        data["backlinks"] = backlinks
    return data


async def list_notes(
    *,
    tag: str | None = None,
    note_type: str | None = None,
    q: str | None = None,
    limit: int = 100,
    offset: int = 0,
    include_content: bool = False,
) -> list[dict[str, Any]]:
    conditions = ["n.deleted_at IS NULL"]
    params: list[Any] = []

    if note_type and note_type in ("page", "journal"):
        conditions.append("n.note_type = ?")
        params.append(note_type)

    if q and q.strip():
        like = f"%{q.strip().lower()}%"
        conditions.append(
            "(LOWER(n.title) LIKE ? OR LOWER(n.raw_content) LIKE ? OR LOWER(n.file_path) LIKE ?)"
        )
        params.extend([like, like, like])

    if tag and tag.strip():
        clean_tag = tag.strip().lstrip("#").lower()
        conditions.append(
            """
            EXISTS (
                SELECT 1 FROM blocks b
                JOIN block_tags bt ON bt.block_id = b.id
                WHERE b.note_id = n.id AND LOWER(bt.tag) = ?
            )
            """
        )
        params.append(clean_tag)

    where = " AND ".join(conditions)
    params.extend([limit, offset])

    async with get_connection() as conn:
        cursor = await conn.execute(
            f"""
            SELECT n.id, n.file_path, n.title, n.note_type, n.raw_content,
                   n.created_at, n.updated_at, COALESCE(n.revision, 1) AS revision
            FROM notes n
            WHERE {where}
            ORDER BY n.updated_at DESC, n.id DESC
            LIMIT ? OFFSET ?
            """,
            params,
        )
        rows = await cursor.fetchall()
        note_ids = [r["id"] for r in rows]
        tags_map = await _fetch_note_tags(conn, note_ids)

    return [
        _serialize_note_row(
            r,
            tags=tags_map.get(r["id"], []),
            include_content=include_content,
        )
        for r in rows
    ]


async def get_note(note_id: int) -> dict[str, Any] | None:
    async with get_connection() as conn:
        cursor = await conn.execute(
            """
            SELECT id, file_path, title, note_type, raw_content,
                   created_at, updated_at, COALESCE(revision, 1) AS revision
            FROM notes
            WHERE id = ? AND deleted_at IS NULL
            """,
            (note_id,),
        )
        row = await cursor.fetchone()
        if not row:
            return None
        tags_map = await _fetch_note_tags(conn, [note_id])
        bl_cursor = await conn.execute(
            """
            SELECT DISTINCT src_n.id AS source_note_id, src_n.title AS source_title,
                            src_n.file_path AS source_file
            FROM block_references br
            JOIN blocks src_b ON br.source_block_id = src_b.id
            JOIN notes src_n ON src_b.note_id = src_n.id
            WHERE br.target_note_id = ? AND src_n.deleted_at IS NULL
            """,
            (note_id,),
        )
        backlinks = [
            {
                "note_id": bl["source_note_id"],
                "title": bl["source_title"],
                "file_path": display_path(bl["source_file"]),
            }
            for bl in await bl_cursor.fetchall()
        ]

    return _serialize_note_row(
        row,
        tags=tags_map.get(note_id, []),
        include_content=True,
        backlinks=backlinks,
    )


async def get_note_by_path(file_path: str) -> dict[str, Any] | None:
    try:
        resolved = find_note_path(file_path)
    except ValueError:
        return None
    async with get_connection() as conn:
        cursor = await conn.execute(
            """
            SELECT id FROM notes
            WHERE file_path = ? AND deleted_at IS NULL
            """,
            (str(resolved.resolve()),),
        )
        row = await cursor.fetchone()
        if not row:
            return None
    return await get_note(row["id"])


async def create_note(
    *,
    title: str,
    content: str = "",
    file_path: str | None = None,
    note_type: str = "page",
    schedule_embeddings: bool = True,
) -> dict[str, Any]:
    clean_title = (title or "").strip()
    if not clean_title and not file_path:
        raise ValidationError("Note title or file_path is required")

    default_dir = "journals" if note_type == "journal" else "pages"
    if file_path and file_path.strip():
        try:
            rel_path = normalize_note_path(file_path, default_dir=default_dir)
        except ValueError as exc:
            raise ValidationError(str(exc)) from exc
    else:
        if note_type == "journal":
            day = datetime.now().date().isoformat()
            rel_path = f"journals/{day}.md"
        else:
            slug = slugify_title(clean_title)
            rel_path = f"pages/{slug}.md"

    target = (get_active_folder() / rel_path).resolve()
    # Avoid overwriting an existing unrelated file if auto-generated slug collided
    if not file_path and note_type != "journal" and target.exists():
        stem = target.stem
        counter = 2
        while target.exists():
            target = target.with_name(f"{stem}-{counter}.md")
            counter += 1

    target.parent.mkdir(parents=True, exist_ok=True)
    body = content or ""
    if clean_title and not body.lstrip().startswith("#"):
        full_content = f"# {clean_title}\n\n{body}" if body else f"# {clean_title}\n\n"
    else:
        full_content = body or f"# {target.stem}\n\n"

    async with get_note_lock(target):
        # If appending to existing today's journal when creating a journal entry without explicit file_path
        if note_type == "journal" and not file_path and target.exists():
            existing = target.read_text(encoding="utf-8")
            addition = content.strip()
            if clean_title and addition:
                addition = f"## {clean_title}\n\n{addition}"
            elif clean_title:
                addition = f"- {clean_title}"
            sep = "\n\n" if existing and not existing.endswith("\n\n") else ""
            full_content = f"{existing.rstrip()}{sep}{addition}\n" if addition else existing
            event_type = "modified"
        else:
            event_type = "created"

        target.write_text(full_content, encoding="utf-8")
        note = await _parse_and_persist_note_unlocked(
            target,
            full_content,
            event_type=event_type,
            schedule_embeddings=schedule_embeddings,
        )
    if not note:
        raise ValidationError("Failed to persist created note")
    return note


async def update_note(
    note_id: int,
    *,
    title: str | None = None,
    content: str | None = None,
    base_revision: int | None = None,
    schedule_embeddings: bool = True,
) -> dict[str, Any]:
    existing = await get_note(note_id)
    if not existing:
        raise NotFoundError(f"Note {note_id} not found")

    current_rev = existing["revision"]
    if base_revision is not None and base_revision != current_rev:
        raise RevisionConflictError(
            "note",
            note_id,
            expected_revision=base_revision,
            current_revision=current_rev,
            server_state=existing,
        )

    new_content = existing["raw_content"] if content is None else content
    if title is not None and title.strip():
        clean_title = title.strip()
        lines = new_content.splitlines()
        if lines and lines[0].lstrip().startswith("# "):
            lines[0] = f"# {clean_title}"
            new_content = "\n".join(lines)
            if content is None and existing["raw_content"].endswith("\n"):
                new_content += "\n"
        elif content is None:
            new_content = f"# {clean_title}\n\n{new_content}"

    filepath = (get_active_folder() / existing["file_path"]).resolve()
    filepath.parent.mkdir(parents=True, exist_ok=True)
    async with get_note_lock(filepath):
        filepath.write_text(new_content, encoding="utf-8")

        updated = await _parse_and_persist_note_unlocked(
            filepath,
            new_content,
            event_type="modified",
            schedule_embeddings=schedule_embeddings,
        )
    if not updated:
        raise NotFoundError(f"Note {note_id} could not be updated")
    return updated


async def delete_note_by_id(
    note_id: int,
    *,
    base_revision: int | None = None,
) -> dict[str, Any]:
    existing = await get_note(note_id)
    if not existing:
        raise NotFoundError(f"Note {note_id} not found")

    current_rev = existing["revision"]
    if base_revision is not None and base_revision != current_rev:
        raise RevisionConflictError(
            "note",
            note_id,
            expected_revision=base_revision,
            current_revision=current_rev,
            server_state=existing,
        )

    await _hard_delete_note_records(note_id, existing["file_path"])
    return {"deleted": True, "id": note_id, "file_path": existing["file_path"]}


async def delete_note_by_path(file_path: str) -> dict[str, Any]:
    try:
        resolved = find_note_path(file_path)
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc

    rel_path = display_path(resolved)
    abs_path = str(resolved.resolve())
    note_id: int | None = None

    async with get_note_lock(resolved):
        async with get_connection() as conn:
            cursor = await conn.execute(
                "SELECT id FROM notes WHERE file_path IN (?, ?, ?) AND deleted_at IS NULL",
                (str(file_path), rel_path, abs_path),
            )
            row = await cursor.fetchone()
            if row:
                note_id = row["id"]

        if note_id is not None:
            await _hard_delete_note_records_unlocked(note_id, rel_path)
        elif resolved.exists():
            resolved.unlink()

    return {"deleted": True, "id": note_id, "file_path": rel_path}


async def _hard_delete_note_records(note_id: int, rel_path: str) -> None:
    filepath = (get_active_folder() / rel_path).resolve()
    async with get_note_lock(filepath):
        await _hard_delete_note_records_unlocked(note_id, rel_path)


async def _hard_delete_note_records_unlocked(note_id: int, rel_path: str) -> None:
    block_ids: list[int] = []
    async with get_connection() as conn:
        cursor = await conn.execute(
            "SELECT id FROM blocks WHERE note_id = ?", (note_id,)
        )
        block_ids = [r["id"] for r in await cursor.fetchall()]

    _purge_embeddings(block_ids)

    async with get_connection() as conn:
        cursor = await conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        )
        tables = {r["name"] for r in await cursor.fetchall()}
        for table in ("embeddings", "block_tags", "block_references", "tasks", "events", "blocks"):
            if table not in tables:
                continue
            col_cursor = await conn.execute(f"PRAGMA table_info({table})")
            columns = {r["name"] for r in await col_cursor.fetchall()}
            if table == "block_tags":
                await conn.execute(
                    "DELETE FROM block_tags WHERE block_id IN (SELECT id FROM blocks WHERE note_id = ?)",
                    (note_id,),
                )
            elif table == "block_references":
                await conn.execute(
                    "DELETE FROM block_references WHERE source_block_id IN (SELECT id FROM blocks WHERE note_id = ?) OR target_note_id = ?",
                    (note_id, note_id),
                )
            elif "note_id" in columns:
                await conn.execute(f"DELETE FROM {table} WHERE note_id = ?", (note_id,))
        if "notes" in tables:
            await conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))
        await conn.commit()

    filepath = (get_active_folder() / rel_path).resolve()
    if filepath.exists():
        filepath.unlink()

    try:
        from src.ingestion.sync_worker import trigger_sync

        trigger_sync()
    except Exception:
        pass


async def list_tags() -> list[dict[str, Any]]:
    async with get_connection() as conn:
        cursor = await conn.execute(
            """
            SELECT LOWER(bt.tag) AS tag, COUNT(DISTINCT b.note_id) AS note_count
            FROM block_tags bt
            JOIN blocks b ON bt.block_id = b.id
            JOIN notes n ON b.note_id = n.id
            WHERE n.deleted_at IS NULL
            GROUP BY LOWER(bt.tag)
            ORDER BY note_count DESC, tag ASC
            """
        )
        rows = await cursor.fetchall()
    return [{"tag": r["tag"], "note_count": r["note_count"]} for r in rows]
