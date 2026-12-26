from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from config import settings
from src.ingestion.db.connection import get_connection
from src.ingestion.db.schema import init_db
from src.services import notifications_service as ns


def _local_dt(y: int, mo: int, d: int, h: int, mi: int = 0) -> datetime:
    local_tz = datetime.now().astimezone().tzinfo
    return datetime(y, mo, d, h, mi, tzinfo=local_tz)


def test_parse_due_datetime_handles_formats():
    now = _local_dt(2026, 12, 26, 8, 0)

    date_only = ns.parse_due_datetime("2026-12-26", default_hour=9, default_minute=30, now=now)
    assert date_only is not None
    assert date_only[1] is False
    assert (date_only[0].hour, date_only[0].minute) == (9, 30)

    naive = ns.parse_due_datetime("2026-12-26T14:15", now=now)
    assert naive is not None
    assert naive[1] is True
    assert (naive[0].hour, naive[0].minute) == (14, 15)

    spaced = ns.parse_due_datetime("2026-12-26 16:45", now=now)
    assert spaced is not None
    assert spaced[1] is True
    assert (spaced[0].hour, spaced[0].minute) == (16, 45)

    utc_dt = ns.parse_due_datetime("2026-12-26T12:00:00Z", now=now)
    assert utc_dt is not None
    assert utc_dt[1] is True
    assert utc_dt[0].astimezone(timezone.utc).hour == 12

    assert ns.parse_due_datetime("", now=now) is None
    assert ns.parse_due_datetime("not-a-date", now=now) is None


def test_evaluate_due_notifications_timing_lead_and_overdue():
    tasks = [
        {"id": 1, "title": "All-day task", "due_date": "2026-12-26", "priority": None, "is_done": 0, "is_deleted": 0},
        {"id": 2, "title": "Standup", "due_date": "2026-12-26T10:00", "priority": "high", "is_done": 0, "is_deleted": 0},
        {"id": 3, "title": "Old task A", "due_date": "2026-12-24", "priority": "low", "is_done": 0, "is_deleted": 0},
        {"id": 4, "title": "Old task B", "due_date": "2026-12-25", "priority": "high", "is_done": 0, "is_deleted": 0},
        {"id": 5, "title": "Done task", "due_date": "2026-12-26T08:00", "priority": "high", "is_done": 1, "is_deleted": 0},
        {"id": 6, "title": "Deleted task", "due_date": "2026-12-26T08:00", "priority": "high", "is_done": 0, "is_deleted": 1},
    ]

    # Before 9:00 AM: no all-day, no overdue digest yet
    early = ns.evaluate_due_notifications(
        tasks,
        now=_local_dt(2026, 12, 26, 8, 30),
        default_hour=9,
        lead_minutes=15,
        overdue_enabled=True,
        overdue_digest_hour=9,
    )
    assert early == []

    # At 9:50 AM with 15m lead: all-day due + Standup upcoming + grouped overdue digest
    mid = ns.evaluate_due_notifications(
        tasks,
        now=_local_dt(2026, 12, 26, 9, 50),
        default_hour=9,
        lead_minutes=15,
        overdue_enabled=True,
        overdue_digest_hour=9,
    )
    by_kind = {(p.task_id, p.kind): p for p in mid}
    assert (1, "due") in by_kind
    assert by_kind[(1, "due")].title == "Due today"
    assert (2, "upcoming") in by_kind
    assert by_kind[(2, "upcoming")].urgency == "critical"
    assert (0, "overdue") in by_kind
    assert by_kind[(0, "overdue")].title == "2 overdue tasks"
    assert by_kind[(0, "overdue")].urgency == "critical"

    # At 10:05 AM: Standup transitions to "due"
    after = ns.evaluate_due_notifications(
        tasks,
        now=_local_dt(2026, 12, 26, 10, 5),
        default_hour=9,
        lead_minutes=15,
        overdue_enabled=False,
    )
    kinds = {(p.task_id, p.kind) for p in after}
    assert (2, "due") in kinds
    assert (0, "overdue") not in kinds


@pytest.mark.asyncio
async def test_check_and_notify_dedups_coalesces_and_releases_on_failure(tmp_path, monkeypatch):
    db_file = tmp_path / "notify_test.db"
    monkeypatch.setattr(settings, "DB_PATH", str(db_file))
    monkeypatch.setattr(settings, "ACTIVE_FOLDER", str(tmp_path))
    monkeypatch.setattr(settings, "NOTIFICATIONS_ENABLED", True)
    monkeypatch.setattr(settings, "NOTIFICATION_DEFAULT_HOUR", 9)
    monkeypatch.setattr(settings, "NOTIFICATION_OVERDUE_ENABLED", False)

    await init_db()
    async with get_connection() as conn:
        await conn.execute(
            """
            INSERT INTO tasks (raw_text, title, is_done, is_deleted, due_date, priority)
            VALUES ('- [ ] Call dentist', 'Call dentist', 0, 0, '2026-12-26T10:00', 'high')
            """
        )
        await conn.commit()

    calls: list[tuple[str, str, str]] = []

    async def fail_notifier(title: str, body: str, urgency: str) -> bool:
        calls.append((title, body, urgency))
        return False

    async def ok_notifier(title: str, body: str, urgency: str) -> bool:
        calls.append((title, body, urgency))
        return True

    now = _local_dt(2026, 12, 26, 10, 5)
    # Failure releases claim so next poll retries
    sent_fail = await ns.check_and_notify_due_tasks(now=now, notifier=fail_notifier)
    assert sent_fail == []
    assert len(calls) == 1

    # Success notifies once and subsequent polls dedup
    sent_ok = await ns.check_and_notify_due_tasks(now=now, notifier=ok_notifier)
    assert len(sent_ok) == 1
    sent_dup = await ns.check_and_notify_due_tasks(now=now + timedelta(minutes=5), notifier=ok_notifier)
    assert sent_dup == []
    assert len(calls) == 2

    # Rescheduling due_date produces a new due_key and notifies again
    async with get_connection() as conn:
        await conn.execute("UPDATE tasks SET due_date='2026-12-26T14:00' WHERE title='Call dentist'")
        await conn.commit()
    sent_rescheduled = await ns.check_and_notify_due_tasks(
        now=_local_dt(2026, 12, 26, 14, 1), notifier=ok_notifier
    )
    assert len(sent_rescheduled) == 1
    assert len(calls) == 3

    # Coalesces >3 simultaneous due tasks into one digest
    async with get_connection() as conn:
        for i in range(4):
            await conn.execute(
                "INSERT INTO tasks (raw_text, title, is_done, is_deleted, due_date) VALUES (?, ?, 0, 0, '2026-12-27')",
                (f"- [ ] Batch {i}", f"Batch {i}"),
            )
        await conn.commit()
    calls.clear()
    sent_batch = await ns.check_and_notify_due_tasks(
        now=_local_dt(2026, 12, 27, 9, 1), notifier=ok_notifier
    )
    assert len(sent_batch) == 4
    assert len(calls) == 1
    assert calls[0][0] == "4 tasks due today"
