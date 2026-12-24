import re
from datetime import datetime
from typing import Dict, Any, Optional
from config import settings
from src.ingestion.parser.patterns import (
    DATE_RANGE,
    DATE_ISO,
    DATE_SLASH,
    DATE_ENGLISH,
    TIME_RANGE,
    TIME_PATTERN,
    DUE_DATE_PATTERN,
    START_DATE_PATTERN,
    NATURAL_DATE_PATTERN,
    PRIORITY_PATTERN,
    TAG_PATTERN,
    RECURRENCE_PATTERN,
)


import calendar
from datetime import timedelta


_TYPO_REPLACEMENTS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:tomrrow|tomorow|tommorow|tomorw|tomrw|tmrw|tmr|2morrow|2mrw)\b", re.I), "tomorrow"),
    (re.compile(r"\b(?:yestarday|yesterdy|yday)\b", re.I), "yesterday"),
    (re.compile(r"\b(?:2day)\b", re.I), "today"),
    (re.compile(r"\b(?:tonite)\b", re.I), "tonight"),
    (re.compile(r"\b(?:tuesdy|tues)\b", re.I), "tuesday"),
    (re.compile(r"\b(?:wednsday|wensday)\b", re.I), "wednesday"),
    (re.compile(r"\b(?:thursdy|thurs)\b", re.I), "thursday"),
    (re.compile(r"\b(?:saturdy)\b", re.I), "saturday"),
    (re.compile(r"\b(?:sundy)\b", re.I), "sunday"),
    (re.compile(r"\b(?:mondy)\b", re.I), "monday"),
    (re.compile(r"\b(?:fridy)\b", re.I), "friday"),
)

_NAMED_TIMES: dict[str, tuple[int, int]] = {
    "noon": (12, 0),
    "midnight": (0, 0),
    "morning": (9, 0),
    "afternoon": (15, 0),
    "evening": (19, 0),
    "eod": (17, 0),
}

_EXPLICIT_TIME_RE = re.compile(
    r"""(?ix)
    (?<!\d[-/])
    (?:
        \b(?:at\s+)?(?P<h24>\d{1,2}):(?P<m24>\d{2})(?::\d{2})?\s*(?P<mer24>am|pm)?\b
        |
        \b(?:at\s+)?(?P<h12>\d{1,2})\s*(?P<mer12>am|pm)\b
        |
        \b(?:at\s+)?(?P<named>noon|midnight|morning|afternoon|evening|eod)\b
    )
    """
)

_RELATIVE_TIME_RE = re.compile(
    r"\bin\s+(\d+)\s+(hours?|hrs?|minutes?|mins?)\b",
    re.IGNORECASE,
)

_RELATIVE_DATE_RE = re.compile(
    r"\bin\s+(\d+)\s+(days?|weeks?|months?|years?)\b",
    re.IGNORECASE,
)


def _normalize_natural_phrase(candidate: str) -> str:
    """Clean leading punctuation/colons and normalize common date typos."""
    text = candidate.strip().lstrip(":,-").strip()
    text = text.rstrip(".,;")
    text = re.sub(r"\s+", " ", text)
    for pattern, replacement in _TYPO_REPLACEMENTS:
        text = pattern.sub(replacement, text)
    return text.strip()


def _extract_explicit_time(text: str) -> tuple[Optional[tuple[int, int]], str]:
    """Extract an explicit (hour, minute) tuple and return (time, remaining_text)."""
    match = _EXPLICIT_TIME_RE.search(text)
    if not match:
        return None, text

    named = match.group("named")
    if named:
        hm = _NAMED_TIMES[named.lower()]
    elif match.group("h24") is not None:
        hour = int(match.group("h24"))
        minute = int(match.group("m24"))
        mer = (match.group("mer24") or "").lower()
        if minute > 59:
            return None, text
        if mer:
            if not (1 <= hour <= 12):
                return None, text
            if mer == "pm" and hour < 12:
                hour += 12
            elif mer == "am" and hour == 12:
                hour = 0
        elif hour > 23:
            return None, text
        hm = (hour, minute)
    else:
        hour = int(match.group("h12"))
        mer = (match.group("mer12") or "").lower()
        if not (1 <= hour <= 12):
            return None, text
        if mer == "pm" and hour < 12:
            hour += 12
        elif mer == "am" and hour == 12:
            hour = 0
        hm = (hour, 0)

    remaining = (text[:match.start()] + " " + text[match.end():]).strip()
    remaining = re.sub(r"\b(?:at|by|on)\s*$", "", remaining, flags=re.I).strip()
    remaining = re.sub(r"^\s*(?:at|by|on)\b", "", remaining, flags=re.I).strip()
    remaining = re.sub(r"\s{2,}", " ", remaining).strip()
    return hm, remaining


def _add_months(dt: datetime, months: int) -> datetime:
    month_index = dt.month - 1 + months
    year = dt.year + month_index // 12
    month = month_index % 12 + 1
    day = min(dt.day, calendar.monthrange(year, month)[1])
    return dt.replace(year=year, month=month, day=day)


def _resolve_simple_date(date_text: str, base: datetime) -> Optional[datetime]:
    lower = re.sub(r"^\s*(?:on|by)\s+", "", date_text.strip(), flags=re.I).lower()
    if lower in {"today", "tod", "tonight"}:
        return base
    if lower == "tomorrow":
        return base + timedelta(days=1)
    if lower == "day after tomorrow":
        return base + timedelta(days=2)
    if lower == "yesterday":
        return base - timedelta(days=1)
    if lower == "next week":
        return base + timedelta(days=7)
    if lower == "next month":
        return _add_months(base, 1)
    if lower == "next year":
        return _add_months(base, 12)
    rel = _RELATIVE_DATE_RE.fullmatch(lower)
    if rel:
        amount = int(rel.group(1))
        unit = rel.group(2).lower()
        if unit.startswith("day"):
            return base + timedelta(days=amount)
        if unit.startswith("week"):
            return base + timedelta(weeks=amount)
        if unit.startswith("month"):
            return _add_months(base, amount)
        if unit.startswith("year"):
            return _add_months(base, amount * 12)
    return None


def _resolve_natural_date(
    candidate: str, base: Optional[datetime] = None
) -> Optional[str]:
    """Resolve a natural-language date/time phrase (e.g. 'tomorrow', 'tomrrow 10AM',
    'next friday at 3pm', 'in 2 hours') to an ISO date or datetime string.
    Explicit times are applied deterministically and never degrade to current time.
    """
    if not candidate or not candidate.strip():
        return None
    base = base or datetime.now()
    normalized = _normalize_natural_phrase(candidate)
    if not normalized:
        return None

    # Handle relative time offsets directly (e.g. "in 2 hours", "in 30 mins")
    rel_time = _RELATIVE_TIME_RE.fullmatch(normalized)
    if rel_time:
        amount = int(rel_time.group(1))
        unit = rel_time.group(2).lower()
        delta = (
            timedelta(hours=amount)
            if unit.startswith("h")
            else timedelta(minutes=amount)
        )
        return (base + delta).replace(second=0, microsecond=0).isoformat(timespec="minutes")

    explicit_hm, date_part = _extract_explicit_time(normalized)

    # Pure time phrase (e.g. "@due: 10am", "@due: 14:30", "@due: noon")
    if explicit_hm is not None and not date_part:
        hour, minute = explicit_hm
        target = base.replace(hour=hour, minute=minute, second=0, microsecond=0)
        if target <= base:
            target += timedelta(days=1)
        return target.isoformat(timespec="minutes")

    resolved_dt = _resolve_simple_date(date_part, base)
    if resolved_dt is None and date_part:
        parse_settings = {"PREFER_DATES_FROM": "future", "RELATIVE_BASE": base}
        try:
            import dateparser

            resolved_dt = dateparser.parse(
                date_part, settings=parse_settings, languages=["en"]
            )
            if not resolved_dt:
                from dateparser.search import search_dates

                found = search_dates(
                    date_part, settings=parse_settings, languages=["en"]
                )
                if found:
                    resolved_dt = found[0][1]
        except Exception:
            resolved_dt = None

    if resolved_dt is None:
        return None

    if explicit_hm is not None:
        hour, minute = explicit_hm
        return resolved_dt.replace(
            hour=hour, minute=minute, second=0, microsecond=0
        ).isoformat(timespec="minutes")
    return resolved_dt.date().isoformat()


def _normalize_explicit_due(value: str) -> str:
    value = value.strip().replace("/", "-")
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return value
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).isoformat()
    except ValueError:
        hm, date_part = _extract_explicit_time(value)
        if hm is not None and re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_part):
            dt = datetime.fromisoformat(date_part)
            return dt.replace(
                hour=hm[0], minute=hm[1], second=0, microsecond=0
            ).isoformat(timespec="minutes")
        try:
            import dateparser

            parsed = dateparser.parse(value, languages=["en"])
            if parsed:
                if hm is not None:
                    parsed = parsed.replace(
                        hour=hm[0], minute=hm[1], second=0, microsecond=0
                    )
                return parsed.isoformat(timespec="minutes")
        except Exception:
            pass
    return value


def _extract_heading_level(tag: str) -> Optional[int]:
    """Extract numeric heading level from tag like 'h1', 'h2', etc."""
    if tag and tag.startswith("h") and len(tag) == 2 and tag[1].isdigit():
        return int(tag[1])
    return None


def _detect_event(content: str) -> Optional[Dict[str, Any]]:
    """Check if content contains event-like patterns. Returns metadata or None."""
    meta: Dict[str, Any] = {}

    dr = DATE_RANGE.search(content)
    if dr:
        meta["date_start"] = dr.group(1).replace("/", "-")
        meta["date_end"] = dr.group(2).replace("/", "-")
    else:
        dates = DATE_ISO.findall(content) or DATE_SLASH.findall(content)
        en = DATE_ENGLISH.findall(content)
        if dates:
            meta["date"] = dates[0].replace("/", "-")
        elif en:
            meta["date"] = en[0]

    tr = TIME_RANGE.search(content)
    if tr:
        meta["time_start"] = tr.group(1).strip()
        meta["time_end"] = tr.group(2).strip()
    else:
        ts = TIME_PATTERN.findall(content)
        if ts:
            meta["time"] = ts[0].strip()

    return meta if meta else None


def _strip_span(text: str, match: re.Match[str]) -> str:
    return (text[:match.start()] + " " + text[match.end():]).strip()


def _extract_task_meta(
    content: str, task_text: str, status_val: Optional[str], block_id: int
) -> Dict[str, Any]:
    """Build a task dict with all extracted metadata."""
    todoist_marker = re.search(r"<!--\s*todoist:([^\s>]+)\s*-->", content)
    todoist_id = todoist_marker.group(1) if todoist_marker else None
    task_text = re.sub(r"<!--\s*todoist:[^\s>]+\s*-->", "", task_text).strip()

    project_match = re.search(
        r"(?:^|\s)proj:(?:\"([^\"]+)\"|'([^']+)'|(.+?))(?=\s+(?:#|@|\[|<!--)|$)",
        task_text,
        re.IGNORECASE,
    )
    project_name = next(
        (value.strip() for value in project_match.groups() if value), None
    ) if project_match else None
    if project_match:
        task_text = _strip_span(task_text, project_match)

    is_done = 0
    if status_val:
        normalized = status_val.strip().lower()
        if normalized in {"done", "x", "v"}:
            is_done = 1

    # Due date
    due_date = None

    # 1) Explicit ISO due marker: "due: 2026-04-22" / "@due: 2026/04/22" (exact, no parsing needed)
    due_match = DUE_DATE_PATTERN.search(task_text)
    if due_match:
        due_date = _normalize_explicit_due(due_match.group(1))
        task_text = _strip_span(task_text, due_match)
    else:
        # 2) Explicit due marker with a natural-language phrase: "due: tomorrow",
        #    "@due: tomrrow 10AM", "@due next friday at 3pm"
        due_marker = re.search(
            r"(?:due:|@due:?)\s*(.+?)(?=\s+(?:@|#|\[|<!--|proj:)|$)",
            task_text,
            re.IGNORECASE,
        )
        if due_marker:
            due_date = _resolve_natural_date(due_marker.group(1))
            if due_date:
                task_text = _strip_span(task_text, due_marker)

        # 3) Bare natural-language date phrase anywhere in the task text, with no
        #    marker at all: "Buy milk tomorrow", "Call mom tomrrow 10AM"
        if not due_date:
            nat_match = NATURAL_DATE_PATTERN.search(task_text)
            if nat_match:
                resolved = _resolve_natural_date(nat_match.group(0))
                if resolved:
                    due_date = resolved
                    task_text = _strip_span(task_text, nat_match)

    # Start date
    start_match = START_DATE_PATTERN.search(task_text)
    start_date = start_match.group(1).replace("/", "-") if start_match else None

    # Priority
    pri_match = PRIORITY_PATTERN.search(task_text)
    priority = None
    if pri_match:
        val = pri_match.group(1)
        priority = "high" if "!" in val else "low" if val.count("?") > 1 else "medium"

    # Tags
    tags_list = TAG_PATTERN.findall(task_text)
    tags = ",".join(tags_list) if tags_list else None

    # Recurrence
    rec_match = RECURRENCE_PATTERN.search(task_text)
    recurrence = rec_match.group(1).lower() if rec_match else None

    # Clean title — strip metadata markers
    clean = task_text
    for pat in (
        DUE_DATE_PATTERN,
        START_DATE_PATTERN,
        PRIORITY_PATTERN,
        RECURRENCE_PATTERN,
    ):
        clean = pat.sub("", clean)
    # Remove tags from title
    clean = TAG_PATTERN.sub("", clean).strip()
    # Collapse whitespace
    clean = re.sub(r"\s{2,}", " ", clean).strip()

    return {
        "raw_text": content,
        "title": clean,
        "is_done": is_done,
        "due_date": due_date,
        "start_date": start_date,
        "priority": priority,
        "tags": tags,
        "todoist_id": todoist_id,
        "todoist_project_name": project_name,
        "recurrence": recurrence,
        "block_id": block_id,
    }
