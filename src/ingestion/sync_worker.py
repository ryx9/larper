import asyncio
import datetime
import json
import logging
import re
import uuid
import weakref
from pathlib import Path

import httpx

from config import settings
from src.ingestion.db.connection import get_connection
from src.ingestion.db.sync_log import log_sync_event
from src.ingestion.todoist import TodoistClient


sync_trigger = asyncio.Event()
_sync_locks: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = (
    weakref.WeakKeyDictionary()
)
_sync_loop: asyncio.AbstractEventLoop | None = None
log = logging.getLogger(__name__)


def _get_sync_lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _sync_locks.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _sync_locks[loop] = lock
    return lock


async def _emit_ui_sync(path: Path | str | None = None) -> None:
    try:
        from src.core.events import SyncEvent
        from src.core.queue import ui_update_queue

        await ui_update_queue.put(
            SyncEvent(path=Path(path) if path else None, source="todoist")
        )
    except Exception:
        pass


def _is_markdown_task_line(line: str) -> bool:
    return bool(
        re.match(r"^\s*(?:[-*]\s+)?\[[ xX]\]", line)
        or re.match(r"^\s*(?:[-*]\s+)?(?:todo|done)\s*:", line, re.IGNORECASE)
    )


async def sync_once(client: TodoistClient | None = None) -> None:
    """Reconcile local task changes with Todoist and import remote changes."""
    if not settings.TODOIST_ENABLED or not settings.TODOIST_API_KEY:
        return

    global _sync_loop
    _sync_loop = asyncio.get_running_loop()
    async with _get_sync_lock():
        owns_client = client is None
        if client is None:
            client = TodoistClient(settings.TODOIST_API_KEY)
        try:
            await _sync_todoist(client)
        finally:
            if owns_client:
                await client.close()


async def _sync_todoist(client: TodoistClient) -> None:
    projects = await client.list_projects()
    project_by_id = {str(project["id"]): project for project in projects}
    project_by_name = {
        str(project["name"]).strip().casefold(): str(project["id"])
        for project in projects
        if project.get("name")
    }
    remote_tasks = await client.list_tasks()
    completion_history_available = True
    try:
        remote_tasks.extend(await client.list_recently_completed())
    except Exception:
        completion_history_available = False
        log.exception("Could not fetch Todoist completion history")
    remote_by_id = {str(task["id"]): task for task in remote_tasks if task.get("id")}
    known_remote_ids = set(remote_by_id)
    ui_dirty_paths: set[str | None] = set()

    async with get_connection() as conn:
        cursor = await conn.execute("""
            SELECT t.*, n.file_path FROM tasks t
            LEFT JOIN notes n ON t.note_id = n.id
            WHERE t.sync_status IN ('local', 'pending')
                            AND (t.is_deleted=1 OR t.note_id IS NULL OR n.deleted_at IS NULL)
            ORDER BY t.id
        """)
        local_changes = await cursor.fetchall()

    for task in local_changes:
        remote_id = task["todolist_id"]
        task_data = dict(task)
        project_name = task["todoist_project_name"]
        if not task["is_deleted"] and project_name:
            project_id = project_by_name.get(str(project_name).strip().casefold())
            if not project_id:
                err_msg = (
                    f"Todoist project {project_name!r} was not found for task "
                    f"{task['id']} ({task['title']!r}); skipping task"
                )
                log.error(err_msg)
                async with get_connection() as conn:
                    await conn.execute(
                        "UPDATE tasks SET sync_status='error' WHERE id=?",
                        (task["id"],),
                    )
                    await conn.commit()
                await log_sync_event(
                    event_type="todoist_sync",
                    entity_type="task",
                    entity_id=task["id"],
                    file_path=task["file_path"] or "",
                    status="error",
                    error_msg=err_msg,
                )
                if remote_id:
                    known_remote_ids.add(str(remote_id))
                    remote_by_id.pop(str(remote_id), None)
                continue
            task_data["todoist_project_id"] = project_id

        response_obj: dict | None = None
        try:
            if task["is_deleted"]:
                if remote_id:
                    await client.delete_task(str(remote_id))
            elif remote_id:
                remote_before = remote_by_id.get(str(remote_id), {})
                remote_done = bool(
                    remote_before.get("checked", remote_before.get("is_completed", False))
                )
                if remote_before and remote_done and not task["is_done"]:
                    await client.set_completed(str(remote_id), False)
                try:
                    response_obj = await client.update_task(
                        str(remote_id),
                        task_data,
                        current_project_id=remote_before.get("project_id"),
                    )
                    if remote_before:
                        if not remote_done and task["is_done"]:
                            await client.set_completed(str(remote_id), True)
                    else:
                        await client.set_completed(str(remote_id), bool(task["is_done"]))
                except httpx.HTTPStatusError as exc:
                    if exc.response.status_code != 404:
                        raise
                    created = await client.create_task(
                        task_data, _create_request_id(task["id"])
                    )
                    response_obj = created
                    remote_id = str(created["id"])
                    if task["is_done"]:
                        await client.set_completed(remote_id, True)
            else:
                created = await client.create_task(
                    task_data, _create_request_id(task["id"])
                )
                response_obj = created
                remote_id = str(created["id"])
                if task["is_done"]:
                    await client.set_completed(remote_id, True)
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            if 400 <= status < 500 and status != 429:
                body_preview = exc.response.text[:300]
                err_msg = f"Todoist rejected task {task['id']} ({task['title']!r}) with HTTP {status}: {body_preview}"
                log.error(err_msg)
                async with get_connection() as conn:
                    await conn.execute(
                        "UPDATE tasks SET sync_status='error' WHERE id=?",
                        (task["id"],),
                    )
                    await conn.commit()
                await log_sync_event(
                    event_type="todoist_sync",
                    entity_type="task",
                    entity_id=task["id"],
                    file_path=task["file_path"] or "",
                    status="error",
                    error_msg=err_msg,
                )
                if remote_id:
                    known_remote_ids.add(str(remote_id))
                    remote_by_id.pop(str(remote_id), None)
                continue
            raise

        now = datetime.datetime.now(datetime.timezone.utc).isoformat()
        updated_raw_text = task["raw_text"]
        if remote_id and not task["is_deleted"]:
            if task["file_path"]:
                from src.services.locks import get_note_lock

                async with get_note_lock(task["file_path"]):
                    updated_raw_text = _add_todoist_marker(
                        task["file_path"], task["raw_text"], task["title"], remote_id
                    )
            else:
                updated_raw_text = _add_todoist_marker(
                    None, task["raw_text"], task["title"], remote_id
                )

        canonical_due = task["due_date"]
        canonical_tz = (
            task["todoist_due_timezone"]
            if "todoist_due_timezone" in task.keys()
            else None
        )
        if isinstance(response_obj, dict) and isinstance(response_obj.get("due"), dict):
            resp_due = response_obj["due"]
            canonical_due = resp_due.get("datetime") or resp_due.get("date") or canonical_due
            if "timezone" in resp_due:
                canonical_tz = resp_due.get("timezone")

        async with get_connection() as conn:
            await conn.execute(
                """UPDATE tasks SET todolist_id=?, raw_text=?,
                   due_date=?, todoist_due_timezone=?,
                   todoist_project_id=COALESCE(?, todoist_project_id),
                   sync_status='synced', last_synced_at=? WHERE id=?""",
                (
                    remote_id, updated_raw_text,
                    canonical_due, canonical_tz,
                    task_data.get("todoist_project_id"), now, task["id"],
                ),
            )
            await conn.commit()
        ui_dirty_paths.add(task["file_path"] or None)
        if remote_id:
            known_remote_ids.add(str(remote_id))
            remote_by_id.pop(str(remote_id), None)
        await log_sync_event(
            event_type="todoist_sync",
            entity_type="task",
            entity_id=task["id"],
            file_path=task["file_path"] or "",
            status="synced",
        )

    now = datetime.datetime.now(datetime.timezone.utc).isoformat()
    async with get_connection() as conn:
        for remote_id, remote in remote_by_id.items():
            cursor = await conn.execute(
                """SELECT t.id, t.sync_status, t.raw_text, t.title, t.is_done,
                          t.is_deleted, t.due_date, t.todoist_due_timezone,
                          t.priority, t.tags, t.recurrence,
                          t.note_id, t.todoist_project_id, t.todoist_project_name,
                          n.file_path
                   FROM tasks t LEFT JOIN notes n ON t.note_id=n.id
                   WHERE t.todolist_id=?""",
                (remote_id,),
            )
            local = await cursor.fetchone()
            if local and local["sync_status"] in ("local", "pending"):
                continue

            title = str(remote.get("content") or "").strip()
            if not title:
                continue
            due = remote.get("due") or {}
            due_date = due.get("datetime") or due.get("date")
            labels = remote.get("labels") or []
            tags = ",".join(str(label) for label in labels) or None
            is_done = int(bool(remote.get("checked", remote.get("is_completed", False))))
            remote_priority = int(remote.get("priority", 1))
            priority = {2: "low", 3: "medium", 4: "high"}.get(remote_priority)
            project_id = str(remote.get("project_id") or "") or None
            project_name = project_by_id.get(project_id, {}).get("name") if project_id else None
            local_recurrence = local["recurrence"] if local and "recurrence" in local.keys() else None
            raw_text = _format_markdown_task(
                title,
                is_done,
                labels,
                remote_priority,
                due_date,
                project_name,
                remote_id,
                recurrence=local_recurrence,
            )

            if local:
                remote_changed = any((
                    local["title"] != title,
                    int(local["is_done"] or 0) != is_done,
                    int(local["is_deleted"] or 0) != 0,
                    local["due_date"] != due_date,
                    local["todoist_due_timezone"] != due.get("timezone"),
                    local["priority"] != priority,
                    local["tags"] != tags,
                    local["todoist_project_id"] != project_id,
                    local["todoist_project_name"] != project_name,
                ))
                await conn.execute("""
                    UPDATE tasks SET title=?, raw_text=?, is_done=?, is_deleted=0,
                        due_date=?, todoist_due_timezone=?, priority=?, tags=?, todoist_project_id=?,
                        todoist_project_name=?, sync_status='synced',
                        last_synced_at=? WHERE id=?
                """, (
                    title, raw_text, is_done, due_date, due.get("timezone"), priority, tags,
                    project_id, project_name, now, local["id"],
                ))
                if local["file_path"]:
                    from src.services.locks import get_note_lock

                    async with get_note_lock(local["file_path"]):
                        _update_note_task(
                            local["file_path"], local["raw_text"], local["title"],
                            raw_text,
                        )
                    if remote_changed:
                        ui_dirty_paths.add(local["file_path"])
                else:
                    journal_path = _append_to_journal(remote, raw_text)
                    if journal_path or remote_changed:
                        ui_dirty_paths.add(str(journal_path) if journal_path else None)
            else:
                await conn.execute("""
                    INSERT INTO tasks
                        (raw_text, title, is_done, due_date, priority, tags,
                         todolist_id, todoist_due_timezone,
                         todoist_project_id, todoist_project_name,
                         sync_status, last_synced_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?)
                """, (
                    raw_text, title, is_done, due_date, priority, tags,
                    remote_id, due.get("timezone"), project_id, project_name, now,
                ))
                journal_path = _append_to_journal(remote, raw_text)
                ui_dirty_paths.add(str(journal_path) if journal_path else None)
        await conn.commit()

    if completion_history_available:
        deleted_paths = await _mark_remote_deletions(known_remote_ids)
        ui_dirty_paths.update(deleted_paths)

    if ui_dirty_paths:
        # Emit a single coalesced UI notification if multiple tasks changed,
        # or the specific path when only one file changed.
        if len(ui_dirty_paths) == 1:
            await _emit_ui_sync(next(iter(ui_dirty_paths)))
        else:
            await _emit_ui_sync(None)


def _update_note_task(
    file_path: str, old_raw_text: str, old_title: str, new_raw_text: str
) -> None:
    path = Path(file_path)
    if not path.is_file():
        return
    try:
        lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
        marker = re.search(r"<!--\s*todoist:([^\s>]+)\s*-->", new_raw_text)
        old_normalized = re.sub(
            r"<!--\s*todoist:[^\s>]+\s*-->", "", old_raw_text
        ).strip()
        old_normalized = re.sub(r"^\s*(?:[-*]\s+)?", "", old_normalized).strip()
        selected = None
        exact_matches = []
        for index, line in enumerate(lines):
            content = line.rstrip("\r\n")
            if marker and marker.group(0) in content:
                selected = index
                break
            content_normalized = re.sub(
                r"<!--\s*todoist:[^\s>]+\s*-->", "", content
            ).strip()
            content_normalized = re.sub(
                r"^\s*(?:[-*]\s+)?", "", content_normalized
            ).strip()
            if content_normalized == old_normalized:
                exact_matches.append(index)
        if selected is None and len(exact_matches) == 1:
            selected = exact_matches[0]
        if selected is None:
            title_matches = [
                index
                for index, line in enumerate(lines)
                if old_title in line
                and (
                    re.match(r"^\s*[-*]\s+\[[ xX]\]", line)
                    or re.match(r"^\s*(?:[-*]\s+)?(?:todo|done)\s*:", line, re.IGNORECASE)
                )
            ]
            if len(title_matches) == 1:
                selected = title_matches[0]
        if selected is not None:
            index = selected
            line = lines[index]
            content = line.rstrip("\r\n")
            newline = "\r\n" if line.endswith("\r\n") else "\n" if line.endswith("\n") else ""
            checkbox = re.match(r"^(\s*[-*]\s+)\[([ xX])\](.*?)$", content)
            if checkbox:
                prefix = checkbox.group(1)
                new_checkbox = "[x]" if new_raw_text.startswith("- [x]") else "[ ]"
                updated_line = f"{prefix}{new_checkbox} {new_raw_text[6:]}{newline}"
            elif re.match(r"^(\s*(?:[-*]\s+)?)(todo|done)\s*:", content, re.IGNORECASE):
                prefix_match = re.match(
                    r"^(\s*(?:[-*]\s+)?)(todo|done)\s*:", content, re.IGNORECASE
                )
                status = "DONE" if new_raw_text.startswith("- [x]") else "TODO"
                updated_line = f"{prefix_match.group(1)}{status}: {new_raw_text[6:]}{newline}"
            else:
                updated_line = f"{new_raw_text}{newline}"
            lines[index] = updated_line
            if marker:
                marker_str = marker.group(0)
                deduped = [
                    l for i, l in enumerate(lines)
                    if i == index or marker_str not in l
                ]
            else:
                deduped = lines
            new_doc = "".join(deduped)
            if new_doc != "".join(lines) or updated_line != line:
                path.write_text(new_doc, encoding="utf-8")
    except OSError:
        log.exception("Could not update Markdown task in %s", path)


def _create_request_id(task_id: int) -> str:
    database = Path(settings.DB_PATH)
    if not database.is_absolute():
        database = Path(settings.ACTIVE_FOLDER) / database
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"larper:{database.resolve()}:{task_id}"))


def _format_markdown_task(
    title: str,
    is_done: int,
    labels: list[str],
    priority: int,
    due_date: str | None,
    project_name: str | None,
    todoist_id: str,
    *,
    recurrence: str | None = None,
) -> str:
    metadata = [
        f"#{str(label).strip().lstrip('#')}"
        for label in labels
        if str(label).strip() and str(label).strip().lower() != "none"
    ]
    priority_marker = {2: "[??]", 3: "[?]", 4: "[!]"}.get(priority)
    if priority_marker:
        metadata.append(priority_marker)
    if due_date:
        metadata.append(f"@due {due_date}")
    if recurrence and str(recurrence).strip():
        metadata.append(str(recurrence).strip())
    if project_name:
        if '"' not in project_name:
            metadata.append(f'proj:"{project_name}"')
        elif "'" not in project_name:
            metadata.append(f"proj:'{project_name}'")
        else:
            metadata.append(f"proj:{project_name}")
    line = f"- [{'x' if is_done else ' '}] {title}"
    if metadata:
        line += " " + " ".join(metadata)
    return f"{line} <!-- todoist:{todoist_id} -->"


def _add_todoist_marker(
    file_path: str | None, raw_text: str, title: str, todoist_id: str
) -> str:
    marker = f"<!-- todoist:{todoist_id} -->"
    if marker in raw_text or not file_path:
        return raw_text
    path = Path(file_path)
    if not path.is_file():
        return raw_text
    try:
        lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
        exact_matches = []
        for index, line in enumerate(lines):
            content = line.rstrip("\r\n")
            newline = "\r\n" if line.endswith("\r\n") else "\n" if line.endswith("\n") else ""
            if marker in content:
                return content
            if not _is_markdown_task_line(content):
                continue
            normalized = re.sub(r"^\s*(?:[-*]\s+)?", "", content).strip()
            raw_normalized = re.sub(r"^\s*(?:[-*]\s+)?", "", raw_text.strip()).strip()
            if normalized == raw_normalized:
                exact_matches.append((index, content, newline))
        if exact_matches:
            index, content, newline = exact_matches[0]
        else:
            title_matches = [
                (index, line.rstrip("\r\n"),
                 "\r\n" if line.endswith("\r\n") else "\n" if line.endswith("\n") else "")
                for index, line in enumerate(lines)
                if title in line and _is_markdown_task_line(line)
            ]
            if len(title_matches) != 1:
                return raw_text
            index, content, newline = title_matches[0]
        lines[index] = f"{content} {marker}{newline}"
        path.write_text("".join(lines), encoding="utf-8")
        return f"{content} {marker}"
    except OSError:
        log.exception("Could not write Todoist identity marker to %s", path)
    return raw_text


def _append_to_journal(remote: dict, raw_text: str) -> Path | None:
    from src.services.workspace import iter_vault_markdown_files

    todoist_id = str(remote.get("id", ""))
    active_folder = Path(settings.ACTIVE_FOLDER).resolve()
    journals = active_folder / "journals"
    if todoist_id:
        marker = f"<!-- todoist:{todoist_id} -->"
        for candidate in iter_vault_markdown_files(active_folder):
            try:
                if marker in candidate.read_text(encoding="utf-8"):
                    return None
            except OSError:
                log.warning("Could not inspect Markdown file %s for Todoist ID", candidate)

    created = remote.get("created_at") or remote.get("added_at")
    try:
        journal_date = datetime.datetime.fromisoformat(
            str(created).replace("Z", "+00:00")
        ).astimezone().date()
    except (TypeError, ValueError):
        journal_date = datetime.date.today()
    day = journal_date.isoformat()
    path = journals / f"{day}.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        path.write_text(f"# {day}\n\n", encoding="utf-8")
    content = path.read_text(encoding="utf-8")
    if todoist_id and f"<!-- todoist:{todoist_id} -->" in content:
        return None
    if content and not content.endswith("\n"):
        content += "\n"
    path.write_text(f"{content}{raw_text}\n", encoding="utf-8")
    return path


async def _mark_remote_deletions(remote_ids: set[str]) -> set[str | None]:
    dirty_paths: set[str | None] = set()
    cutoff = (
        datetime.datetime.now(datetime.timezone.utc)
        - datetime.timedelta(days=89)
    ).isoformat()
    async with get_connection() as conn:
        cursor = await conn.execute("""
            SELECT t.id, t.todolist_id, t.raw_text, t.title, n.file_path
            FROM tasks t LEFT JOIN notes n ON n.id=t.note_id
            WHERE t.todolist_id IS NOT NULL AND t.is_done=0
              AND t.is_deleted=0 AND t.last_synced_at >= ?
              AND (t.note_id IS NULL OR n.deleted_at IS NULL)
        """, (cutoff,))
        rows = await cursor.fetchall()
        for task in rows:
            if str(task["todolist_id"]) in remote_ids:
                continue
            if task["file_path"]:
                from src.services.locks import get_note_lock

                async with get_note_lock(task["file_path"]):
                    _remove_note_task(
                        task["file_path"], task["raw_text"], task["title"],
                        str(task["todolist_id"]),
                    )
            await conn.execute(
                "UPDATE tasks SET is_deleted=1, sync_status='synced' WHERE id=?",
                (task["id"],),
            )
            dirty_paths.add(task["file_path"] or None)
        await conn.commit()
    return dirty_paths


def _remove_note_task(
    file_path: str, raw_text: str, title: str, todoist_id: str
) -> None:
    path = Path(file_path)
    if not path.is_file():
        return
    try:
        lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
        for index, line in enumerate(lines):
            content = line.rstrip("\r\n")
            if f"<!-- todoist:{todoist_id} -->" in content or content == raw_text:
                del lines[index]
                path.write_text("".join(lines), encoding="utf-8")
                return
    except OSError:
        log.exception("Could not remove Markdown task from %s", path)


def trigger_sync() -> None:
    """Signal the sync worker to run immediately (safe across threads)."""
    try:
        loop = _sync_loop
        if loop is not None and not loop.is_closed():
            try:
                running = asyncio.get_running_loop()
            except RuntimeError:
                running = None
            if running is loop:
                sync_trigger.set()
            else:
                loop.call_soon_threadsafe(sync_trigger.set)
        else:
            sync_trigger.set()
    except Exception:
        pass


async def sync_worker() -> None:
    """Periodically reconcile task changes when Todoist sync is enabled."""
    global _sync_loop
    _sync_loop = asyncio.get_running_loop()
    poll_interval = max(10, settings.TODOIST_SYNC_INTERVAL_SECONDS)
    wait_seconds = float(poll_interval)
    failure_backoff = 5.0
    while True:
        sync_trigger.clear()
        try:
            await sync_once()
            wait_seconds = float(poll_interval)
            failure_backoff = 5.0
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("Todoist synchronization failed")
            wait_seconds = failure_backoff
            failure_backoff = min(failure_backoff * 2, 300.0)
        try:
            await asyncio.wait_for(sync_trigger.wait(), timeout=wait_seconds)
        except asyncio.TimeoutError:
            pass