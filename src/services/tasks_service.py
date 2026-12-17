from __future__ import annotations

from datetime import date, datetime, timezone
import logging
from pathlib import Path
import re
from typing import Any

from src.ingestion.db.connection import get_connection
from src.services.exceptions import NotFoundError, RevisionConflictError, ValidationError
from src.services.locks import get_note_lock
from src.services.notes_service import _parse_and_persist_note_unlocked
from src.services.workspace import display_path, find_note_path, get_active_folder

log = logging.getLogger(__name__)

TASK_PREFIX_RE = re.compile(
    r"^(\s*)(?:[-*]\s+)?(todo|done)\s*:\s*(.+)$", re.IGNORECASE
)
CHECKBOX_RE = re.compile(r"^(\s*[-*]\s+)\[([ xX])\](.*?)$")
_UNSET = object()


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _clean_tags(raw: list[str] | str | None) -> list[str]:
    if not raw:
        return []
    items = raw.split(",") if isinstance(raw, str) else list(raw)
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in items:
        tag = str(item).strip().lstrip("#")
        if not tag or tag.lower() == "none":
            continue
        key = tag.lower()
        if key not in seen:
            seen.add(key)
            cleaned.append(tag)
    return cleaned


def _clean_optional_str(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text or text.lower() == "none":
        return None
    return text


def _is_task_line(line: str) -> bool:
    body = line.rstrip("\r\n")
    return bool(CHECKBOX_RE.match(body) or TASK_PREFIX_RE.match(body))


def _normalize_task_line(line: str | None) -> str:
    text = (line or "").strip().removesuffix("\r").strip()
    text = re.sub(r"^(?:[-*]\s+)?\[\s\]\s*", "TODO: ", text)
    text = re.sub(r"^(?:[-*]\s+)?\[[xX]\]\s*", "DONE: ", text)
    text = re.sub(r"^(?:[-*]\s+)?todo\s*:\s*", "TODO: ", text, flags=re.IGNORECASE)
    text = re.sub(r"^(?:[-*]\s+)?done\s*:\s*", "DONE: ", text, flags=re.IGNORECASE)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def format_due_date(value: str | None, today: date | None = None) -> str:
    """Format stored ISO due values as concise local dates with optional time."""
    if not value:
        return ""
    today = today or date.today()
    try:
        due = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        try:
            due = datetime.combine(date.fromisoformat(value[:10]), datetime.min.time())
        except ValueError:
            return value

    if due.tzinfo is not None:
        due = due.astimezone()
    due_day = due.date()
    difference = (due_day - today).days
    if difference == 0:
        label = "Today"
    elif difference == 1:
        label = "Tomorrow"
    elif difference == -1:
        label = "Yesterday"
    elif 1 < difference < 7:
        label = due.strftime("%A")
    elif due_day.year == today.year:
        label = due.strftime("%b %d").replace(" 0", " ")
    else:
        label = due.strftime("%b %d, %Y").replace(" 0", " ")

    if "T" in value or (" " in value and len(value) > 10):
        label += f" at {due.strftime('%I:%M %p').lstrip('0')}"
    return label


def compute_is_overdue(
    due_date: str | None, is_done: bool, today: date | None = None
) -> bool:
    if not due_date or is_done:
        return False
    today = today or date.today()
    try:
        due_day = date.fromisoformat(due_date[:10])
        return due_day < today
    except (ValueError, TypeError):
        return False


def format_markdown_task_line(
    title: str,
    *,
    is_done: bool = False,
    due_date: str | None = None,
    priority: str | None = None,
    tags: list[str] | None = None,
    recurrence: str | None = None,
    todoist_id: str | None = None,
    todoist_project_name: str | None = None,
) -> str:
    checkbox = "[x]" if is_done else "[ ]"
    parts = [f"- {checkbox} {title.strip()}"]
    clean_priority = _clean_optional_str(priority)
    if clean_priority:
        marker = {"high": "[!]", "medium": "[?]", "low": "[??]"}.get(clean_priority.lower())
        if marker:
            parts.append(marker)
    clean_due = _clean_optional_str(due_date)
    if clean_due:
        parts.append(f"@due {clean_due}")
    clean_recurrence = _clean_optional_str(recurrence)
    if clean_recurrence:
        parts.append(clean_recurrence)
    for clean_tag in _clean_tags(tags):
        parts.append(f"#{clean_tag}")
    clean_proj = _clean_optional_str(todoist_project_name)
    if clean_proj:
        if '"' not in clean_proj:
            parts.append(f'proj:"{clean_proj}"')
        elif "'" not in clean_proj:
            parts.append(f"proj:'{clean_proj}'")
        else:
            parts.append(f"proj:{clean_proj}")
    if todoist_id:
        parts.append(f"<!-- todoist:{todoist_id} -->")
    return " ".join(parts)


def _parse_tags(raw_tags: str | None) -> list[str]:
    return _clean_tags(raw_tags)


def _serialize_task_row(row: Any) -> dict[str, Any]:
    is_done = bool(row["is_done"])
    due_date = row["due_date"]
    file_path = row["file_path"]
    return {
        "id": row["id"],
        "note_id": row["note_id"],
        "file_path": display_path(file_path) if file_path else None,
        "note_title": row["note_title"] if "note_title" in row.keys() else None,
        "title": row["title"],
        "raw_text": row["raw_text"],
        "is_done": is_done,
        "is_overdue": compute_is_overdue(due_date, is_done),
        "due_date": due_date,
        "due_label": format_due_date(due_date) if due_date else None,
        "priority": row["priority"],
        "tags": _parse_tags(row["tags"]),
        "recurrence": row["recurrence"],
        "start_date": row["start_date"],
        "sync_status": row["sync_status"],
        "revision": (
            row["revision"]
            if "revision" in row.keys() and row["revision"] is not None
            else 1
        ),
        "updated_at": row["updated_at"] if "updated_at" in row.keys() else None,
    }


async def list_tasks(
    *,
    status: str = "all",
    priority: str | None = None,
    tag: str | None = None,
    due_before: str | None = None,
    due_after: str | None = None,
    overdue_only: bool = False,
    q: str | None = None,
    limit: int = 300,
    offset: int = 0,
) -> list[dict[str, Any]]:
    today = date.today().isoformat()
    conditions = ["t.is_deleted = 0", "(t.note_id IS NULL OR n.deleted_at IS NULL)"]
    params: list[Any] = []

    if status == "active":
        conditions.append("t.is_done = 0")
    elif status == "completed":
        conditions.append("t.is_done = 1")

    if priority:
        conditions.append("LOWER(t.priority) = LOWER(?)")
        params.append(priority.strip())

    if due_before:
        conditions.append("t.due_date IS NOT NULL AND substr(t.due_date, 1, 10) <= ?")
        params.append(due_before[:10])

    if due_after:
        conditions.append("t.due_date IS NOT NULL AND substr(t.due_date, 1, 10) >= ?")
        params.append(due_after[:10])

    if overdue_only:
        conditions.append(
            "t.is_done = 0 AND t.due_date IS NOT NULL AND date(t.due_date) < ?"
        )
        params.append(today)

    if q and q.strip():
        like = f"%{q.strip().lower()}%"
        conditions.append("(LOWER(t.title) LIKE ? OR LOWER(t.raw_text) LIKE ?)")
        params.extend([like, like])

    if tag and tag.strip():
        clean_tag = tag.strip().lstrip("#").lower()
        conditions.append(
            """
            (LOWER(COALESCE(t.tags, '')) LIKE ? OR EXISTS (
                SELECT 1 FROM block_tags bt
                WHERE bt.block_id = t.block_id AND LOWER(bt.tag) = ?
            ))
            """
        )
        params.extend([f"%{clean_tag}%", clean_tag])

    where = " AND ".join(conditions)
    sql = f"""
        SELECT
            t.id, t.note_id, t.block_id, t.raw_text, t.title, t.is_done,
            t.due_date, t.start_date, t.priority, t.tags, t.recurrence,
            t.sync_status, t.todolist_id,
            COALESCE(t.revision, 1) AS revision,
            t.updated_at,
            n.file_path AS file_path,
            n.title AS note_title,
            CASE
                WHEN t.due_date IS NOT NULL AND date(t.due_date) = ? THEN 0
                WHEN t.due_date IS NOT NULL AND date(t.due_date) < ? THEN 1
                WHEN t.due_date IS NOT NULL AND date(t.due_date) > ? THEN 2
                ELSE 3
            END AS priority_group
        FROM tasks t
        LEFT JOIN notes n ON t.note_id = n.id
        WHERE {where}
        ORDER BY
            t.is_done ASC,
            priority_group ASC,
            t.due_date ASC,
            t.id ASC
        LIMIT ? OFFSET ?
    """
    full_params = [today, today, today, *params, limit, offset]
    async with get_connection() as conn:
        cursor = await conn.execute(sql, full_params)
        rows = await cursor.fetchall()
    return [_serialize_task_row(r) for r in rows]


async def get_task(task_id: int) -> dict[str, Any] | None:
    async with get_connection() as conn:
        cursor = await conn.execute(
            """
            SELECT
                t.id, t.note_id, t.block_id, t.raw_text, t.title, t.is_done,
                t.due_date, t.start_date, t.priority, t.tags, t.recurrence,
                t.sync_status, t.todolist_id,
                COALESCE(t.revision, 1) AS revision,
                t.updated_at,
                n.file_path AS file_path,
                n.title AS note_title
            FROM tasks t
            LEFT JOIN notes n ON t.note_id = n.id
            WHERE t.id = ? AND t.is_deleted = 0 AND (t.note_id IS NULL OR n.deleted_at IS NULL)
            """,
            (task_id,),
        )
        row = await cursor.fetchone()
    if not row:
        return None
    return _serialize_task_row(row)


async def create_task(
    *,
    title: str,
    due_date: str | None = None,
    priority: str | None = None,
    tags: list[str] | None = None,
    recurrence: str | None = None,
    note_id: int | None = None,
    file_path: str | None = None,
    schedule_embeddings: bool = True,
) -> dict[str, Any]:
    clean_title = (title or "").strip()
    if not clean_title:
        raise ValidationError("Task title is required")

    clean_due = _clean_optional_str(due_date)
    clean_priority = _clean_optional_str(priority)
    clean_tags = _clean_tags(tags)
    clean_recurrence = _clean_optional_str(recurrence)

    target_path: Path | None = None
    if note_id is not None:
        async with get_connection() as conn:
            cursor = await conn.execute(
                "SELECT file_path FROM notes WHERE id = ? AND deleted_at IS NULL",
                (note_id,),
            )
            row = await cursor.fetchone()
            if not row:
                raise NotFoundError(f"Target note {note_id} not found")
            target_path = Path(row["file_path"])
    elif file_path:
        try:
            target_path = find_note_path(file_path)
        except ValueError as exc:
            raise ValidationError(str(exc)) from exc
    else:
        day = date.today().isoformat()
        target_path = (get_active_folder() / "journals" / f"{day}.md").resolve()

    line = format_markdown_task_line(
        clean_title,
        is_done=False,
        due_date=clean_due,
        priority=clean_priority,
        tags=clean_tags,
        recurrence=clean_recurrence,
    )
    target_norm = _normalize_task_line(line)

    async with get_note_lock(target_path):
        target_path.parent.mkdir(parents=True, exist_ok=True)
        is_new_file = not target_path.exists()
        if is_new_file:
            header = target_path.stem
            existing = f"# {header}\n\n"
        else:
            existing = target_path.read_text(encoding="utf-8")

        already_present = any(
            _is_task_line(existing_line)
            and _normalize_task_line(existing_line) == target_norm
            for existing_line in existing.splitlines()
        )
        if already_present:
            new_content = existing
        else:
            sep = "" if not existing or existing.endswith("\n") else "\n"
            new_content = f"{existing}{sep}{line}\n"
            target_path.write_text(new_content, encoding="utf-8")

        note = await _parse_and_persist_note_unlocked(
            target_path,
            new_content,
            event_type="created" if is_new_file else "modified",
            schedule_embeddings=schedule_embeddings,
        )
        if not note:
            raise ValidationError("Failed to parse note after task creation")

    async with get_connection() as conn:
        cursor = await conn.execute(
            """
            SELECT id FROM tasks
            WHERE note_id = ? AND is_deleted = 0 AND raw_text = ?
            ORDER BY id DESC LIMIT 1
            """,
            (note["id"], line),
        )
        row = await cursor.fetchone()
        if not row:
            cursor = await conn.execute(
                """
                SELECT id, raw_text FROM tasks
                WHERE note_id = ? AND is_deleted = 0
                ORDER BY id DESC
                """,
                (note["id"],),
            )
            candidates = await cursor.fetchall()
            for candidate in candidates:
                if _normalize_task_line(candidate["raw_text"]) == target_norm:
                    row = candidate
                    break
            if not row and candidates:
                row = candidates[0]

    if not row:
        raise ValidationError("Task could not be persisted")
    task = await get_task(row["id"])
    assert task is not None
    return task


def _find_task_line_index(
    lines: list[str],
    *,
    raw_text: str | None,
    title: str,
    todolist_id: str | None = None,
) -> int | None:
    if todolist_id:
        marker = f"<!-- todoist:{todolist_id} -->"
        for idx, line in enumerate(lines):
            if marker in line:
                return idx

    if raw_text:
        target_stripped = raw_text.strip().removeprefix("- ").removeprefix("* ").strip()
        for idx, line in enumerate(lines):
            body = line.rstrip("\r\n").strip().removeprefix("- ").removeprefix("* ").strip()
            if body == target_stripped:
                return idx

        target_norm = _normalize_task_line(raw_text)
        for idx, line in enumerate(lines):
            if _is_task_line(line) and _normalize_task_line(line) == target_norm:
                return idx

    clean_title = (title or "").strip()
    if clean_title:
        for idx, line in enumerate(lines):
            if _is_task_line(line) and clean_title in line:
                return idx
    return None


def _dedupe_task_lines(
    lines: list[str],
    keep_idx: int,
    *,
    todolist_id: str | None = None,
    new_normalized: str | None = None,
) -> list[str]:
    marker = f"<!-- todoist:{todolist_id} -->" if todolist_id else None
    result: list[str] = []
    for idx, line in enumerate(lines):
        if idx == keep_idx:
            result.append(line)
            continue
        if marker and marker in line:
            continue
        if (
            new_normalized
            and _is_task_line(line)
            and _normalize_task_line(line) == new_normalized
        ):
            continue
        result.append(line)
    return result


def _mutate_markdown_task_status(
    file_path: str | Path,
    *,
    title: str,
    is_done: bool,
    raw_text: str | None = None,
    todolist_id: str | None = None,
) -> tuple[bool, str | None, str | None]:
    """Toggle checkbox or todo/done status in markdown and return (changed, content, new_line)."""
    try:
        fp = find_note_path(str(file_path))
    except ValueError:
        return False, None, None
    if not fp.is_file():
        return False, None, None

    original = fp.read_text(encoding="utf-8")
    lines = original.splitlines(keepends=True)
    idx = _find_task_line_index(
        lines, raw_text=raw_text, title=title.strip(), todolist_id=todolist_id
    )
    if idx is None:
        return False, None, None

    line = lines[idx]
    body_line = line.rstrip("\r\n")
    newline = "\r\n" if line.endswith("\r\n") else "\n" if line.endswith("\n") else ""

    cb_match = CHECKBOX_RE.match(body_line)
    if cb_match:
        prefix = cb_match.group(1)
        rest = cb_match.group(3)
        new_box = "[x]" if is_done else "[ ]"
        updated_body = f"{prefix}{new_box}{rest}"
        lines[idx] = f"{updated_body}{newline}"
    else:
        match = TASK_PREFIX_RE.match(body_line)
        if not match:
            return False, None, None
        prefix = match.group(1)
        task_body = match.group(3)
        new_status = "done" if is_done else "todo"
        updated_body = f"{prefix}{new_status}: {task_body}"
        lines[idx] = f"{updated_body}{newline}"

    lines = _dedupe_task_lines(
        lines,
        idx,
        todolist_id=todolist_id,
        new_normalized=_normalize_task_line(updated_body),
    )
    updated_content = "".join(lines)
    if updated_content != original:
        fp.write_text(updated_content, encoding="utf-8")
    return True, updated_content, updated_body.strip()


def update_markdown_task_status(
    file_path: str | Path,
    *,
    title: str,
    is_done: bool,
    raw_text: str | None = None,
    todolist_id: str | None = None,
) -> bool:
    """Toggle checkbox or todo/done status for a task inside its markdown note."""
    changed, _, _ = _mutate_markdown_task_status(
        file_path,
        title=title,
        is_done=is_done,
        raw_text=raw_text,
        todolist_id=todolist_id,
    )
    return changed


def _replace_markdown_task_line(
    file_path: str | Path,
    *,
    old_raw_text: str | None,
    old_title: str,
    new_line: str,
    todolist_id: str | None = None,
) -> tuple[bool, str | None]:
    try:
        fp = find_note_path(str(file_path))
    except ValueError:
        return False, None
    if not fp.is_file():
        return False, None

    original = fp.read_text(encoding="utf-8")
    lines = original.splitlines(keepends=True)
    idx = _find_task_line_index(
        lines, raw_text=old_raw_text, title=old_title, todolist_id=todolist_id
    )
    if idx is None:
        return False, None

    line = lines[idx]
    newline = "\r\n" if line.endswith("\r\n") else "\n" if line.endswith("\n") else ""
    indent_match = re.match(r"^(\s*)", line)
    indent = indent_match.group(1) if indent_match else ""
    lines[idx] = f"{indent}{new_line}{newline}"
    lines = _dedupe_task_lines(
        lines,
        idx,
        todolist_id=todolist_id,
        new_normalized=_normalize_task_line(new_line),
    )
    updated_content = "".join(lines)
    if updated_content != original:
        fp.write_text(updated_content, encoding="utf-8")
    return True, updated_content


def _remove_markdown_task_line(
    file_path: str | Path,
    *,
    raw_text: str | None,
    title: str,
    todolist_id: str | None = None,
) -> tuple[bool, str | None]:
    try:
        fp = find_note_path(str(file_path))
    except ValueError:
        return False, None
    if not fp.is_file():
        return False, None

    original = fp.read_text(encoding="utf-8")
    lines = original.splitlines(keepends=True)
    idx = _find_task_line_index(
        lines, raw_text=raw_text, title=title, todolist_id=todolist_id
    )
    if idx is None:
        return False, None

    marker = f"<!-- todoist:{todolist_id} -->" if todolist_id else None
    new_lines: list[str] = []
    for i, line in enumerate(lines):
        if i == idx:
            continue
        if marker and marker in line:
            continue
        new_lines.append(line)

    updated_content = "".join(new_lines)
    if updated_content != original:
        fp.write_text(updated_content, encoding="utf-8")
    return True, updated_content


async def _sync_note_raw_content(
    conn: Any, note_id: int | None, updated_content: str | None, now: str
) -> None:
    if not note_id or updated_content is None:
        return
    await conn.execute(
        """
        UPDATE notes
        SET raw_content = ?,
            updated_at = ?,
            revision = COALESCE(revision, 1) + 1
        WHERE id = ? AND raw_content != ?
        """,
        (updated_content, now, note_id, updated_content),
    )


async def update_task(
    task_id: int,
    *,
    title: Any = _UNSET,
    is_done: Any = _UNSET,
    due_date: Any = _UNSET,
    priority: Any = _UNSET,
    tags: Any = _UNSET,
    recurrence: Any = _UNSET,
    base_revision: int | None = None,
) -> dict[str, Any]:
    async with get_connection() as conn:
        cursor = await conn.execute(
            """
            SELECT t.*, n.file_path, n.title AS note_title
            FROM tasks t
            LEFT JOIN notes n ON t.note_id = n.id
            WHERE t.id = ? AND t.is_deleted = 0 AND (t.note_id IS NULL OR n.deleted_at IS NULL)
            """,
            (task_id,),
        )
        row = await cursor.fetchone()

    if not row:
        raise NotFoundError(f"Task {task_id} not found")

    current = _serialize_task_row(row)
    current_rev = current["revision"]
    if base_revision is not None and base_revision != current_rev:
        raise RevisionConflictError(
            "task",
            task_id,
            expected_revision=base_revision,
            current_revision=current_rev,
            server_state=current,
        )

    new_title = current["title"] if title is _UNSET or title is None else str(title).strip()
    if not new_title:
        raise ValidationError("Task title cannot be empty")
    new_done = current["is_done"] if is_done is _UNSET or is_done is None else bool(is_done)
    new_due = current["due_date"] if due_date is _UNSET else _clean_optional_str(due_date)
    new_priority = (
        current["priority"] if priority is _UNSET else _clean_optional_str(priority)
    )
    new_tags = current["tags"] if tags is _UNSET else _clean_tags(tags)
    new_recurrence = (
        current["recurrence"]
        if recurrence is _UNSET
        else _clean_optional_str(recurrence)
    )
    project_name = (
        row["todoist_project_name"]
        if "todoist_project_name" in row.keys()
        else None
    )

    only_status_changed = (
        title is _UNSET
        and due_date is _UNSET
        and priority is _UNSET
        and tags is _UNSET
        and recurrence is _UNSET
        and is_done is not _UNSET
    )

    async def _apply_update() -> None:
        nonlocal new_raw_text
        updated_content: str | None = None
        if row["file_path"]:
            if only_status_changed:
                _, updated_content, _ = _mutate_markdown_task_status(
                    row["file_path"],
                    title=current["title"],
                    is_done=new_done,
                    raw_text=current["raw_text"],
                    todolist_id=row["todolist_id"],
                )
                if re.match(r"^\s*(?:[-*]\s+)?\[[ xX]\]", new_raw_text):
                    new_raw_text = re.sub(
                        r"^(\s*(?:[-*]\s+)?)\[[ xX]\]",
                        rf"\1[{'x' if new_done else ' '}]",
                        new_raw_text,
                        count=1,
                    )
                elif TASK_PREFIX_RE.match(new_raw_text):
                    new_raw_text = TASK_PREFIX_RE.sub(
                        lambda m: f"{m.group(1)}{'done' if new_done else 'todo'}: {m.group(3)}",
                        new_raw_text,
                        count=1,
                    )
            else:
                new_line = format_markdown_task_line(
                    new_title,
                    is_done=new_done,
                    due_date=new_due,
                    priority=new_priority,
                    tags=new_tags,
                    recurrence=new_recurrence,
                    todoist_id=row["todolist_id"],
                    todoist_project_name=project_name,
                )
                _, updated_content = _replace_markdown_task_line(
                    row["file_path"],
                    old_raw_text=current["raw_text"],
                    old_title=current["title"],
                    new_line=new_line,
                    todolist_id=row["todolist_id"],
                )
                new_raw_text = new_line

        tags_str = ",".join(new_tags) or None
        now = _utc_now()
        async with get_connection() as conn:
            await conn.execute(
                """
                UPDATE tasks
                SET title = ?,
                    raw_text = ?,
                    is_done = ?,
                    due_date = ?,
                    priority = ?,
                    tags = ?,
                    recurrence = ?,
                    sync_status = 'pending',
                    revision = COALESCE(revision, 1) + 1,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    new_title,
                    new_raw_text,
                    1 if new_done else 0,
                    new_due,
                    new_priority,
                    tags_str,
                    new_recurrence,
                    now,
                    task_id,
                ),
            )
            await _sync_note_raw_content(conn, row["note_id"], updated_content, now)
            await conn.commit()

    new_raw_text = current["raw_text"]
    note_lock = None
    if row["file_path"]:
        try:
            note_lock = get_note_lock(find_note_path(str(row["file_path"])))
        except ValueError:
            note_lock = None

    if note_lock is not None:
        async with note_lock:
            await _apply_update()
    else:
        await _apply_update()

    try:
        from src.ingestion.sync_worker import trigger_sync

        trigger_sync()
    except Exception:
        pass

    updated = await get_task(task_id)
    assert updated is not None
    return updated


async def delete_task(
    task_id: int,
    *,
    base_revision: int | None = None,
) -> dict[str, Any]:
    async with get_connection() as conn:
        cursor = await conn.execute(
            """
            SELECT t.*, n.file_path, n.title AS note_title
            FROM tasks t
            LEFT JOIN notes n ON t.note_id = n.id
            WHERE t.id = ? AND t.is_deleted = 0
            """,
            (task_id,),
        )
        row = await cursor.fetchone()

    if not row:
        raise NotFoundError(f"Task {task_id} not found")

    current = _serialize_task_row(row)
    current_rev = current["revision"]
    if base_revision is not None and base_revision != current_rev:
        raise RevisionConflictError(
            "task",
            task_id,
            expected_revision=base_revision,
            current_revision=current_rev,
            server_state=current,
        )

    async def _apply_delete() -> None:
        updated_content: str | None = None
        if row["file_path"]:
            _, updated_content = _remove_markdown_task_line(
                row["file_path"],
                raw_text=row["raw_text"],
                title=row["title"],
                todolist_id=row["todolist_id"],
            )

        now = _utc_now()
        async with get_connection() as conn:
            await conn.execute(
                """
                UPDATE tasks
                SET is_deleted = 1,
                    sync_status = 'local',
                    revision = COALESCE(revision, 1) + 1,
                    updated_at = ?
                WHERE id = ?
                """,
                (now, task_id),
            )
            await _sync_note_raw_content(conn, row["note_id"], updated_content, now)
            await conn.commit()

    note_lock = None
    if row["file_path"]:
        try:
            note_lock = get_note_lock(find_note_path(str(row["file_path"])))
        except ValueError:
            note_lock = None

    if note_lock is not None:
        async with note_lock:
            await _apply_delete()
    else:
        await _apply_delete()

    try:
        from src.ingestion.sync_worker import trigger_sync

        trigger_sync()
    except Exception:
        pass

    return {"deleted": True, "id": task_id}
