from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import logging
import shutil
import sys
from typing import Any, Awaitable, Callable

from config import settings
from src.ingestion.db.connection import get_connection
from src.services.tasks_service import format_due_date

log = logging.getLogger(__name__)

NotifierFn = Callable[[str, str, str], Awaitable[bool]]


@dataclass(frozen=True)
class NotificationPayload:
    task_id: int
    due_key: str
    kind: str  # "upcoming" | "due" | "overdue"
    title: str
    body: str
    urgency: str  # "low" | "normal" | "critical"


def parse_due_datetime(
    raw_value: str | None,
    *,
    default_hour: int = 9,
    default_minute: int = 0,
    now: datetime | None = None,
) -> tuple[datetime, bool] | None:
    """Parse a stored task due_date into (local_aware_datetime, has_explicit_time).

    Handles:
      - Date-only: 'YYYY-MM-DD' -> local default_hour:default_minute
      - Naive datetime: 'YYYY-MM-DDTHH:MM', 'YYYY-MM-DD HH:MM', 'YYYY-MM-DDTHH:MM:SS'
      - Timezone-aware ISO datetime: '...Z', '...+05:00'
    """
    if not raw_value:
        return None
    text = str(raw_value).strip()
    if not text:
        return None

    ref = now.astimezone() if (now and now.tzinfo is not None) else (now or datetime.now()).astimezone()
    local_tz = ref.tzinfo

    # Date-only string
    if len(text) == 10 and text[4] == "-" and text[7] == "-":
        try:
            year, month, day = int(text[0:4]), int(text[5:7]), int(text[8:10])
            dt = datetime(year, month, day, default_hour, default_minute, tzinfo=local_tz)
            return dt, False
        except ValueError:
            return None

    # Full ISO datetime
    normalized = text.replace("Z", "+00:00").replace(" ", "T", 1)
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        # Fallback to leading YYYY-MM-DD if present
        if len(text) >= 10 and text[4] == "-" and text[7] == "-":
            try:
                year, month, day = int(text[0:4]), int(text[5:7]), int(text[8:10])
                dt = datetime(year, month, day, default_hour, default_minute, tzinfo=local_tz)
                return dt, False
            except ValueError:
                return None
        return None

    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=local_tz)
    else:
        parsed = parsed.astimezone(local_tz)
    return parsed, True


def _priority_urgency(priority: str | None) -> str:
    return "critical" if (priority or "").strip().lower() in {"high", "p1"} else "normal"


def _format_task_line(title: str, due_label: str, priority: str | None) -> str:
    prio = (priority or "").strip().lower()
    prefix = "[High] " if prio in {"high", "p1"} else ""
    if due_label:
        return f"{prefix}{title} ({due_label})"
    return f"{prefix}{title}"


def evaluate_due_notifications(
    tasks: list[dict[str, Any]],
    *,
    now: datetime | None = None,
    default_hour: int | None = None,
    default_minute: int | None = None,
    lead_minutes: int | None = None,
    overdue_enabled: bool | None = None,
    overdue_digest_hour: int | None = None,
) -> list[NotificationPayload]:
    """Compute due, upcoming, and daily overdue digest notifications for active tasks."""
    current = (
        now.astimezone()
        if (now is not None and now.tzinfo is not None)
        else (now or datetime.now()).astimezone()
    )
    def_h = settings.NOTIFICATION_DEFAULT_HOUR if default_hour is None else max(0, min(23, int(default_hour)))
    def_m = settings.NOTIFICATION_DEFAULT_MINUTE if default_minute is None else max(0, min(59, int(default_minute)))
    lead_min = settings.NOTIFICATION_LEAD_MINUTES if lead_minutes is None else max(0, int(lead_minutes))
    include_overdue = settings.NOTIFICATION_OVERDUE_ENABLED if overdue_enabled is None else bool(overdue_enabled)
    overdue_h = settings.NOTIFICATION_OVERDUE_DIGEST_HOUR if overdue_digest_hour is None else max(0, min(23, int(overdue_digest_hour)))

    today = current.date()
    today_iso = today.isoformat()
    payloads: list[NotificationPayload] = []
    overdue_tasks: list[tuple[dict[str, Any], datetime]] = []

    for task in tasks:
        if task.get("is_done") or task.get("is_deleted"):
            continue
        raw_due = task.get("due_date")
        if not raw_due:
            continue
        parsed = parse_due_datetime(
            raw_due, default_hour=def_h, default_minute=def_m, now=current
        )
        if parsed is None:
            continue
        due_dt, has_time = parsed
        due_day = due_dt.date()
        task_id = int(task["id"])
        title = str(task.get("title") or "Untitled task").strip()
        priority = task.get("priority")
        due_label = format_due_date(str(raw_due), today=today)
        due_key = due_dt.strftime("%Y-%m-%dT%H:%M") if has_time else due_day.isoformat()

        # Tasks whose due date is strictly before today belong in the daily overdue digest
        if due_day < today:
            overdue_tasks.append((task, due_dt))
            continue

        # Upcoming lead-time reminder for timed tasks due today or soon
        if has_time and lead_min > 0:
            upcoming_at = due_dt - timedelta(minutes=lead_min)
            if upcoming_at <= current < due_dt:
                payloads.append(
                    NotificationPayload(
                        task_id=task_id,
                        due_key=f"{due_key}|lead={lead_min}",
                        kind="upcoming",
                        title=f"Due in {lead_min}m",
                        body=_format_task_line(title, due_label, priority),
                        urgency=_priority_urgency(priority),
                    )
                )
                continue

        # Due now (same day once due_dt has arrived)
        if due_day == today and due_dt <= current:
            payloads.append(
                NotificationPayload(
                    task_id=task_id,
                    due_key=due_key,
                    kind="due",
                    title="Task due" if has_time else "Due today",
                    body=_format_task_line(title, due_label, priority),
                    urgency=_priority_urgency(priority),
                )
            )

    if include_overdue and overdue_tasks:
        overdue_gate = datetime(today.year, today.month, today.day, overdue_h, 0, tzinfo=current.tzinfo)
        if current >= overdue_gate:
            overdue_tasks.sort(key=lambda pair: pair[1])
            count = len(overdue_tasks)
            preview_lines = [
                f"• {str(t.get('title') or 'Untitled task').strip()}"
                for t, _ in overdue_tasks[:3]
            ]
            if count > 3:
                preview_lines.append(f"• +{count - 3} more")
            has_high = any(
                (t.get("priority") or "").strip().lower() in {"high", "p1"}
                for t, _ in overdue_tasks
            )
            payloads.append(
                NotificationPayload(
                    task_id=0,
                    due_key=today_iso,
                    kind="overdue",
                    title=f"{count} overdue task" if count == 1 else f"{count} overdue tasks",
                    body="\n".join(preview_lines),
                    urgency="critical" if has_high else "normal",
                )
            )

    return payloads


async def send_desktop_notification(
    title: str,
    body: str,
    urgency: str = "normal",
) -> bool:
    """Deliver a native desktop notification using OS tools without shell expansion."""
    clean_urgency = urgency if urgency in {"low", "normal", "critical"} else "normal"

    if sys.platform.startswith("linux"):
        notify_send = shutil.which("notify-send")
        if not notify_send:
            log.debug("notify-send not found; skipping desktop notification: %s", title)
            return False
        try:
            proc = await asyncio.create_subprocess_exec(
                notify_send,
                "--app-name=LARPer",
                f"--urgency={clean_urgency}",
                "--expire-time=12000",
                "--category=im.received",
                title,
                body,
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
            rc = await asyncio.wait_for(proc.wait(), timeout=5.0)
            return rc == 0
        except Exception as exc:
            log.warning("notify-send failed: %s", exc)
            return False

    if sys.platform == "darwin":
        osascript = shutil.which("osascript")
        if not osascript:
            return False
        safe_title = title.replace("\\", "\\\\").replace('"', '\\"')
        safe_body = body.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " | ")
        script = f'display notification "{safe_body}" with title "{safe_title}"'
        try:
            proc = await asyncio.create_subprocess_exec(
                osascript,
                "-e",
                script,
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
            rc = await asyncio.wait_for(proc.wait(), timeout=5.0)
            return rc == 0
        except Exception as exc:
            log.warning("osascript notification failed: %s", exc)
            return False

    log.debug("Desktop notifications not implemented on platform %s", sys.platform)
    return False


async def _ensure_notifications_table(conn) -> None:
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS task_notifications (
            task_id INTEGER NOT NULL,
            due_key TEXT NOT NULL,
            kind TEXT NOT NULL,
            notified_at DATETIME NOT NULL,
            PRIMARY KEY (task_id, due_key, kind)
        )
    """)


async def _claim_notification(payload: NotificationPayload, now_iso: str) -> bool:
    """Atomically claim a notification slot so multiple processes never double-notify."""
    async with get_connection() as conn:
        await _ensure_notifications_table(conn)
        cur = await conn.execute(
            """
            INSERT OR IGNORE INTO task_notifications (task_id, due_key, kind, notified_at)
            VALUES (?, ?, ?, ?)
            """,
            (payload.task_id, payload.due_key, payload.kind, now_iso),
        )
        await conn.commit()
        return (cur.rowcount or 0) == 1


async def _release_notification_claim(payload: NotificationPayload) -> None:
    async with get_connection() as conn:
        await conn.execute(
            """
            DELETE FROM task_notifications
            WHERE task_id = ? AND due_key = ? AND kind = ?
            """,
            (payload.task_id, payload.due_key, payload.kind),
        )
        await conn.commit()


async def _cleanup_old_notification_records(conn, retention_days: int = 30) -> None:
    cutoff = (datetime.now(timezone.utc) - timedelta(days=retention_days)).isoformat()
    await conn.execute(
        "DELETE FROM task_notifications WHERE notified_at < ?",
        (cutoff,),
    )


async def list_candidate_tasks() -> list[dict[str, Any]]:
    async with get_connection() as conn:
        cur = await conn.execute(
            """
            SELECT id, title, due_date, priority, is_done, is_deleted
            FROM tasks
            WHERE COALESCE(is_done, 0) = 0
              AND COALESCE(is_deleted, 0) = 0
              AND due_date IS NOT NULL
              AND TRIM(due_date) != ''
            """
        )
        rows = await cur.fetchall()
        return [dict(row) for row in rows]


async def check_and_notify_due_tasks(
    *,
    now: datetime | None = None,
    notifier: NotifierFn | None = None,
    force_enabled: bool = False,
) -> list[NotificationPayload]:
    """Check active tasks for due/upcoming/overdue reminders and send desktop alerts."""
    if not force_enabled and not settings.NOTIFICATIONS_ENABLED:
        return []

    current = (
        now.astimezone()
        if (now is not None and now.tzinfo is not None)
        else (now or datetime.now()).astimezone()
    )
    tasks = await list_candidate_tasks()
    candidates = evaluate_due_notifications(tasks, now=current)
    if not candidates:
        return []

    send_fn = notifier or send_desktop_notification
    now_iso = current.astimezone(timezone.utc).isoformat()
    sent: list[NotificationPayload] = []

    # Coalesce if more than 3 individual "due" tasks trigger at once (e.g. at 09:00)
    due_items = [p for p in candidates if p.kind == "due"]
    other_items = [p for p in candidates if p.kind != "due"]

    claimed_due: list[NotificationPayload] = []
    for item in due_items:
        if await _claim_notification(item, now_iso):
            claimed_due.append(item)

    if len(claimed_due) > 3:
        lines = [f"• {item.body}" for item in claimed_due[:4]]
        if len(claimed_due) > 4:
            lines.append(f"• +{len(claimed_due) - 4} more")
        urgency = "critical" if any(i.urgency == "critical" for i in claimed_due) else "normal"
        digest = NotificationPayload(
            task_id=0,
            due_key=current.date().isoformat(),
            kind="due",
            title=f"{len(claimed_due)} tasks due today",
            body="\n".join(lines),
            urgency=urgency,
        )
        ok = await send_fn(digest.title, digest.body, digest.urgency)
        if ok:
            sent.extend(claimed_due)
        else:
            for item in claimed_due:
                await _release_notification_claim(item)
    else:
        for item in claimed_due:
            ok = await send_fn(item.title, item.body, item.urgency)
            if ok:
                sent.append(item)
            else:
                await _release_notification_claim(item)

    for item in other_items:
        if not await _claim_notification(item, now_iso):
            continue
        ok = await send_fn(item.title, item.body, item.urgency)
        if ok:
            sent.append(item)
        else:
            await _release_notification_claim(item)

    async with get_connection() as conn:
        await _ensure_notifications_table(conn)
        await _cleanup_old_notification_records(conn)
        await conn.commit()

    return sent


async def notification_worker() -> None:
    """Periodic background task that checks due tasks and emits desktop notifications."""
    await asyncio.sleep(3.0)
    while True:
        try:
            await check_and_notify_due_tasks()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.warning("notification worker error: %s", exc)
        interval = max(15, int(getattr(settings, "NOTIFICATION_CHECK_INTERVAL_SECONDS", 60)))
        await asyncio.sleep(interval)
