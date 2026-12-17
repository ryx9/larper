import asyncio

import pytest
from datetime import date, datetime, timedelta
from pathlib import Path

from config import settings
from src.ingestion.db.connection import get_connection
from src.ingestion.db.notes import upsert_note
from src.ingestion.db.schema import init_db
from src.ingestion.db.tasks import insert_tasks
from src.TUI.state.store import Item
from src.TUI.widgets.todos import TodoItem, TodosPanel, format_due_date


@pytest.mark.asyncio
async def test_insert_tasks_preserves_completed_and_open(tmp_path):
    settings.ACTIVE_FOLDER = str(tmp_path)
    settings.DB_PATH = "notes.db"
    await init_db()

    note_path = tmp_path / "task_note.md"
    note_path.write_text("- [ ] Open task\n- [x] Done task @due 2020-01-01\n", encoding="utf-8")

    note_id = await upsert_note(
        str(note_path),
        "task_note",
        "page",
        note_path.read_text(encoding="utf-8"),
        "created",
    )

    tasks = [
        {
            "block_id": None,
            "raw_text": "- [ ] Open task",
            "title": "Open task",
            "is_done": 0,
            "due_date": None,
            "priority": None,
            "tags": None,
            "recurrence": None,
            "start_date": None,
        },
        {
            "block_id": None,
            "raw_text": "- [x] Done task @due 2020-01-01",
            "title": "Done task",
            "is_done": 1,
            "due_date": "2020-01-01",
            "priority": None,
            "tags": None,
            "recurrence": None,
            "start_date": None,
        },
    ]

    await insert_tasks(note_id, tasks)

    async with get_connection() as conn:
        cursor = await conn.execute(
            "SELECT title, is_done, is_deleted, due_date FROM tasks ORDER BY title"
        )
        rows = await cursor.fetchall()

    assert len(rows) == 2
    assert rows[0]["title"] == "Done task"
    assert rows[0]["is_done"] == 1
    assert rows[0]["is_deleted"] == 0
    assert rows[0]["due_date"] == "2020-01-01"
    assert rows[1]["title"] == "Open task"
    assert rows[1]["is_done"] == 0
    assert rows[1]["is_deleted"] == 0


@pytest.mark.asyncio
async def test_todos_panel_hides_completed_tasks(tmp_path):
    settings.ACTIVE_FOLDER = str(tmp_path)
    settings.DB_PATH = "notes.db"
    await init_db()

    note_path = tmp_path / "task_note.md"
    note_path.write_text("- [ ] Open task\n- [x] Done task @due 2020-01-01\n", encoding="utf-8")

    note_id = await upsert_note(
        str(note_path),
        "task_note",
        "page",
        note_path.read_text(encoding="utf-8"),
        "created",
    )

    tasks = [
        {
            "block_id": None,
            "raw_text": "- [ ] Open task",
            "title": "Open task",
            "is_done": 0,
            "due_date": None,
            "priority": None,
            "tags": None,
            "recurrence": None,
            "start_date": None,
        },
        {
            "block_id": None,
            "raw_text": "- [x] Done task @due 2020-01-01",
            "title": "Done task",
            "is_done": 1,
            "due_date": "2020-01-01",
            "priority": None,
            "tags": None,
            "recurrence": None,
            "start_date": None,
        },
    ]

    await insert_tasks(note_id, tasks)

    panel = TodosPanel()
    entries = await panel._get_tasks_with_ids()

    assert len(entries) == 1
    assert entries[0][0].text == "Open task"
    assert entries[0][2] == 0


def test_todo_item_marks_overdue_for_past_due_date():
    yesterday = (datetime.utcnow().date() - timedelta(days=1)).isoformat()
    item = Item(
        id="1",
        text="Past due task",
        file=str(Path("task_note.md")),
        created_at=datetime.utcnow(),
        date=yesterday,
    )

    todo_item = TodoItem(item, task_id=1, raw_text="- [ ] Past due task", is_done=False)

    assert todo_item._is_overdue is True


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("2026-09-29", "Today"),
        ("2026-09-29T09:30:00", "Today at 9:30 AM"),
        ("2026-09-30T14:05:00", "Tomorrow at 2:05 PM"),
        ("2026-10-03", "Saturday"),
    ],
)
def test_due_dates_are_displayed_naturally(value, expected):
    assert format_due_date(value, today=date(2026, 9, 29)) == expected


@pytest.mark.asyncio
async def test_completed_todo_removal_is_deferred_until_after_refresh(monkeypatch):
    todo_item = TodoItem(
        Item(
            id="1",
            text="Complete this",
            file="missing.md",
            created_at=datetime.now(),
            date=None,
        ),
        task_id=0,
    )
    scheduled = []
    removed = []

    async def fake_remove():
        removed.append(True)

    monkeypatch.setattr(todo_item, "remove", fake_remove)
    monkeypatch.setattr(
        todo_item, "call_after_refresh", lambda callback: scheduled.append(callback)
    )

    await todo_item.toggle_done()

    assert todo_item._is_done is True
    assert len(scheduled) == 1
    assert removed == []
    await scheduled[0]()
    assert removed == [True]


@pytest.mark.asyncio
async def test_update_task_updates_markdown_note_content_and_prevents_duplicates(tmp_path):
    from src.services import notes_service
    from src.services.tasks_service import update_task

    settings.ACTIVE_FOLDER = str(tmp_path)
    settings.DB_PATH = "notes.db"
    await init_db()

    note_path = tmp_path / "journals" / "2026-12-17.md"
    note_path.parent.mkdir(parents=True, exist_ok=True)
    note_path.write_text(
        "# Ship v1.0.8\n\n"
        '- [ ] Ship v1.0.8 @due 2026-12-17 #None proj:"Work" <!-- todoist:998877 -->\n'
        '- [ ] Ship v1.0.8 @due 2026-12-17 #None proj:"Work" <!-- todoist:998877 -->\n',
        encoding="utf-8",
    )

    note = await notes_service.parse_and_persist_note(
        note_path, event_type="created", schedule_embeddings=False
    )
    assert note is not None

    async with get_connection() as conn:
        cursor = await conn.execute(
            "SELECT id FROM tasks WHERE note_id = ? AND is_deleted = 0", (note["id"],)
        )
        rows = await cursor.fetchall()
    assert len(rows) == 1
    task_id = rows[0]["id"]

    updated = await update_task(
        task_id,
        title="Ship v1.0.8 release",
        due_date="2026-12-20",
        priority="high",
        tags=["release", "None", "mobile", "release"],
        recurrence="every week",
    )
    assert updated["title"] == "Ship v1.0.8 release"
    assert updated["due_date"] == "2026-12-20"
    assert updated["priority"] == "high"
    assert updated["tags"] == ["release", "mobile"]

    disk_text = note_path.read_text(encoding="utf-8")
    # Heading untouched
    assert disk_text.startswith("# Ship v1.0.8\n\n")
    # Preserves project & todoist marker, removes bogus #None, deduplicates lines
    assert disk_text.count("<!-- todoist:998877 -->") == 1
    assert 'proj:"Work"' in disk_text
    assert "@due 2026-12-20" in disk_text
    assert "#None" not in disk_text
    assert "#release" in disk_text and "#mobile" in disk_text

    # notes.raw_content in SQLite is immediately in sync with disk
    async with get_connection() as conn:
        cursor = await conn.execute(
            "SELECT raw_content FROM notes WHERE id = ?", (note["id"],)
        )
        note_row = await cursor.fetchone()
    assert note_row["raw_content"] == disk_text

    # Re-parsing via watchdog leaves exact same task ID and zero duplicates
    await notes_service.parse_and_persist_note(
        note_path, event_type="modified", schedule_embeddings=False
    )
    async with get_connection() as conn:
        cursor = await conn.execute(
            "SELECT id, title, due_date FROM tasks WHERE note_id = ? AND is_deleted = 0",
            (note["id"],),
        )
        after_rows = await cursor.fetchall()
    assert len(after_rows) == 1
    assert after_rows[0]["id"] == task_id
    assert after_rows[0]["title"] == "Ship v1.0.8 release"
    assert after_rows[0]["due_date"] == "2026-12-20"


@pytest.mark.asyncio
async def test_create_task_is_idempotent_for_exact_duplicate(tmp_path):
    from src.services.tasks_service import create_task

    settings.ACTIVE_FOLDER = str(tmp_path)
    settings.DB_PATH = "notes.db"
    await init_db()

    t1 = await create_task(
        title="Review quarterly roadmap",
        due_date="2026-12-22",
        priority="medium",
        tags=["planning"],
        schedule_embeddings=False,
    )
    t2 = await create_task(
        title="Review quarterly roadmap",
        due_date="2026-12-22",
        priority="medium",
        tags=["planning"],
        schedule_embeddings=False,
    )
    assert t1["id"] == t2["id"]

    note_file = tmp_path / t1["file_path"]
    lines = [l for l in note_file.read_text(encoding="utf-8").splitlines() if "Review quarterly roadmap" in l]
    assert len(lines) == 1


@pytest.mark.asyncio
async def test_insert_tasks_cleans_up_duplicate_titles_without_orphans(tmp_path):
    settings.ACTIVE_FOLDER = str(tmp_path)
    settings.DB_PATH = "notes.db"
    await init_db()

    note_path = tmp_path / "dupes.md"
    note_path.write_text("- [ ] Follow up\n- [ ] Follow up\n", encoding="utf-8")
    note_id = await upsert_note(
        str(note_path), "dupes", "page", note_path.read_text(encoding="utf-8"), "created"
    )

    two_tasks = [
        {
            "block_id": None,
            "raw_text": "- [ ] Follow up",
            "title": "Follow up",
            "is_done": 0,
            "due_date": "2026-12-18",
            "priority": None,
            "tags": None,
            "recurrence": None,
            "start_date": None,
        },
        {
            "block_id": None,
            "raw_text": "- [ ] Follow up @due 2026-12-19",
            "title": "Follow up",
            "is_done": 0,
            "due_date": "2026-12-19",
            "priority": None,
            "tags": None,
            "recurrence": None,
            "start_date": None,
        },
    ]
    await insert_tasks(note_id, two_tasks)

    # Now remove one of the two same-title tasks and re-sync
    await insert_tasks(note_id, [two_tasks[1]])

    async with get_connection() as conn:
        cursor = await conn.execute(
            "SELECT id, due_date FROM tasks WHERE note_id = ? AND is_deleted = 0",
            (note_id,),
        )
        active = await cursor.fetchall()
    assert len(active) == 1
    assert active[0]["due_date"] == "2026-12-19"


def test_tui_calendar_helpers():
    from src.TUI.widgets.todos import parse_iso_day, render_mini_calendar_markup, shift_month

    assert parse_iso_day("2026-12-17T09:00:00") == date(2026, 12, 17)
    assert parse_iso_day("invalid") is None
    assert shift_month(2026, 12, 1) == (2027, 1)
    assert shift_month(2026, 1, -1) == (2025, 12)
    markup = render_mini_calendar_markup(
        2026, 12, selected_day=date(2026, 12, 20), today=date(2026, 12, 17)
    )
    assert "December 2026" in markup
    assert "[bold reverse #7aa2f7]20[/bold reverse #7aa2f7]" in markup
    assert "[bold #9ece6a]17[/bold #9ece6a]" in markup

