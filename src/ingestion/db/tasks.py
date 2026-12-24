import re
from datetime import datetime, timezone

from src.ingestion.db.connection import get_connection


def _normalized_raw_text(value: str | None) -> str:
    text = (value or "").strip().removesuffix("\r").strip()
    text = re.sub(r"^(?:[-*]\s+)?\[\s\]\s*", "TODO: ", text)
    text = re.sub(r"^(?:[-*]\s+)?\[[xX]\]\s*", "DONE: ", text)
    text = re.sub(r"^(?:[-*]\s+)?todo\s*:\s*", "TODO: ", text, flags=re.IGNORECASE)
    text = re.sub(r"^(?:[-*]\s+)?done\s*:\s*", "DONE: ", text, flags=re.IGNORECASE)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _due_equivalent(a: str | None, b: str | None) -> bool:
    if a == b:
        return True
    if not a or not b:
        return False
    na = a.strip().replace(" ", "T", 1)
    nb = b.strip().replace(" ", "T", 1)
    if len(na) == 16 and na[10] == "T":
        na = f"{na}:00"
    if len(nb) == 16 and nb[10] == "T":
        nb = f"{nb}:00"
    return na == nb


async def insert_tasks(note_id: int, tasks: list) -> None:
    """Insert/update local tasks for a note."""
    now = datetime.now(timezone.utc).isoformat()
    any_sync_change = False
    async with get_connection() as conn:
        # Null out block_id on ALL existing tasks for this note first —
        # blocks were just re-inserted with new rowids, so any surviving
        # task row still pointing at the old block rowids would violate the FK.
        await conn.execute(
            "UPDATE tasks SET block_id=NULL WHERE note_id=?", (note_id,)
        )

        cursor = await conn.execute(
            "SELECT * FROM tasks WHERE note_id=? AND is_deleted=0 ORDER BY id ASC",
            (note_id,),
        )
        existing_tasks = list(await cursor.fetchall())

        consumed_ids: set[int] = set()
        seen_todoist_ids: set[str] = set()
        updated_count = 0
        inserted_count = 0

        def _pick_existing(task_item: dict) -> object | None:
            task_title = task_item['title']
            task_norm = _normalized_raw_text(task_item['raw_text'])
            task_due = task_item.get('due_date')

            # 1. Exact normalized raw_text match among unconsumed rows
            for row in existing_tasks:
                if row['id'] in consumed_ids:
                    continue
                if _normalized_raw_text(row['raw_text']) == task_norm:
                    return row

            # 2. Same (title, due_date) among unconsumed rows
            for row in existing_tasks:
                if row['id'] in consumed_ids:
                    continue
                if row['title'] == task_title and _due_equivalent(row['due_date'], task_due):
                    return row

            # 3. Same title among unconsumed rows
            for row in existing_tasks:
                if row['id'] in consumed_ids:
                    continue
                if row['title'] == task_title:
                    return row

            return None

        for task in tasks:
            title = task['title']
            todoist_id = task.get('todoist_id')
            if todoist_id:
                todoist_key = str(todoist_id)
                if todoist_key in seen_todoist_ids:
                    continue
                seen_todoist_ids.add(todoist_key)

            linked_row = None
            if todoist_id:
                cursor = await conn.execute(
                    "SELECT * FROM tasks WHERE todolist_id=? ORDER BY is_deleted ASC, id ASC LIMIT 1",
                    (todoist_id,),
                )
                linked_row = await cursor.fetchone()

            if linked_row:
                consumed_ids.add(linked_row['id'])
                due_timezone = (
                    linked_row['todoist_due_timezone']
                    if task['due_date'] and 'T' in task['due_date']
                    else None
                )
                linked_needs_sync = any((
                    _normalized_raw_text(linked_row['raw_text'])
                    != _normalized_raw_text(task['raw_text']),
                    linked_row['title'] != title,
                    linked_row['is_done'] != task['is_done'],
                    not _due_equivalent(linked_row['due_date'], task['due_date']),
                    linked_row['todoist_due_timezone'] != due_timezone,
                    linked_row['priority'] != task.get('priority'),
                    linked_row['tags'] != task.get('tags'),
                    linked_row['todoist_project_name'] != task.get('todoist_project_name'),
                ))
                linked_changed = linked_needs_sync or bool(linked_row['is_deleted'])
                if linked_changed:
                    any_sync_change = True
                linked_sync_status = (
                    'local' if linked_needs_sync else linked_row['sync_status']
                )
                existing_rev = int(linked_row['revision'] or 1) if 'revision' in linked_row.keys() else 1
                next_rev = existing_rev + 1 if linked_changed else existing_rev
                existing_updated_at = linked_row['updated_at'] if 'updated_at' in linked_row.keys() else None
                next_updated_at = now if (linked_changed or not existing_updated_at) else existing_updated_at
                await conn.execute("""
                    UPDATE tasks SET note_id=?, block_id=?, raw_text=?, title=?,
                        is_done=?, is_deleted=0, due_date=?, todoist_due_timezone=?, priority=?, tags=?,
                        recurrence=?, start_date=?, todoist_project_name=?,
                        sync_status=?, revision=?, updated_at=?
                    WHERE id=?
                """, (
                    note_id, task['block_id'], task['raw_text'], title,
                    task['is_done'], task['due_date'], due_timezone, task.get('priority'),
                    task.get('tags'), task.get('recurrence'), task.get('start_date'),
                    task.get('todoist_project_name'), linked_sync_status,
                    next_rev, next_updated_at, linked_row['id'],
                ))
                updated_count += 1
                continue

            old = _pick_existing(task)
            if old is not None:
                consumed_ids.add(old['id'])
                due_timezone = (
                    old['todoist_due_timezone']
                    if task['due_date'] and 'T' in task['due_date']
                    else None
                )
                needs_sync = (
                    old['is_done'] != task['is_done']
                    or old['title'] != title
                    or not _due_equivalent(old['due_date'], task['due_date'])
                    or old['todoist_due_timezone'] != due_timezone
                    or _normalized_raw_text(old['raw_text'])
                    != _normalized_raw_text(task['raw_text'])
                    or old['priority'] != task.get('priority')
                    or old['tags'] != task.get('tags')
                    or old['todoist_project_name'] != task.get('todoist_project_name')
                )
                changed = (
                    needs_sync
                    or old['recurrence'] != task.get('recurrence')
                    or old['start_date'] != task.get('start_date')
                )
                if needs_sync:
                    any_sync_change = True
                sync_status = 'local' if needs_sync else (old['sync_status'] or 'local')
                existing_rev = int(old['revision'] or 1) if 'revision' in old.keys() else 1
                next_rev = existing_rev + 1 if changed else existing_rev
                existing_updated_at = old['updated_at'] if 'updated_at' in old.keys() else None
                next_updated_at = now if (changed or not existing_updated_at) else existing_updated_at

                await conn.execute("""
                    UPDATE tasks
                    SET block_id=?, raw_text=?, title=?, is_done=?, due_date=?, todoist_due_timezone=?,
                        priority=?, tags=?, recurrence=?, start_date=?,
                        todoist_project_name=?, sync_status=?, revision=?, updated_at=?
                    WHERE id=?
                """, (
                    task['block_id'], task['raw_text'], title, task['is_done'],
                    task['due_date'], due_timezone, task.get('priority'),
                    task.get('tags'), task.get('recurrence'),
                    task.get('start_date'), task.get('todoist_project_name'),
                    sync_status, next_rev, next_updated_at, old['id'],
                ))
                updated_count += 1
            else:
                await conn.execute("""
                    INSERT INTO tasks
                        (note_id, block_id, raw_text, title, is_done, due_date,
                         priority, tags, recurrence, start_date,
                         todolist_id, todoist_project_name, sync_status, revision, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local', 1, ?)
                """, (
                    note_id, task['block_id'], task['raw_text'], title,
                    task['is_done'], task['due_date'], task.get('priority'),
                    task.get('tags'), task.get('recurrence'),
                    task.get('start_date'), task.get('todoist_id'),
                    task.get('todoist_project_name'), now,
                ))
                inserted_count += 1
                any_sync_change = True

        # Soft-delete every previously active task row for this note that wasn't matched
        deleted_count = 0
        for row in existing_tasks:
            if row['id'] not in consumed_ids:
                await conn.execute("""
                    UPDATE tasks
                    SET is_deleted=1, sync_status='local',
                        revision=COALESCE(revision, 1) + 1, updated_at=?
                    WHERE id=?
                """, (now, row['id']))
                deleted_count += 1
                any_sync_change = True

        await conn.commit()
        print(f"--> [DB] Tasks for note {note_id}: "
              f"inserted={inserted_count}, updated={updated_count}, deleted={deleted_count}")
        if any_sync_change:
            # Deferred import to avoid circular dependency:
            # db/__init__ → tasks → sync_worker → db/__init__
            from src.ingestion.sync_worker import trigger_sync
            trigger_sync()
