import pytest
from src.ingestion.parser.patterns import TASK_PATTERN, DUE_DATE_PATTERN, TAG_PATTERN

def test_task_pattern():
    # Valid done tasks
    assert TASK_PATTERN.match("- [x] text").group('status_char') == "x"
    assert TASK_PATTERN.match("* [X] text").group('status_char') == "X"
    assert TASK_PATTERN.match("[v] text").group('status_char') == "v"
    assert TASK_PATTERN.match("[V] Some task").group('status_char') == "V"
    assert TASK_PATTERN.match("[-] In progress").group('status_char') == "-"
    assert TASK_PATTERN.match("[~] cancelled").group('status_char') == "~"
    
    # Valid open tasks
    m = TASK_PATTERN.match("[ ] Open task")
    assert m is not None
    assert m.group('status_char') == "" or m.group('status_char').isspace()

    # Weird spacing
    assert TASK_PATTERN.match("[  ] Open task").group('status_char') == ""
    assert TASK_PATTERN.match("[ x ] text").group('status_char') == "x"

    # TODOs
    assert TASK_PATTERN.match("TODO Buy milk").group('todo_text') == "Buy milk"
    assert TASK_PATTERN.match("Todo: Buy milk").group('todo_text') == "Buy milk"
    assert TASK_PATTERN.match("TODO : Buy milk").group('todo_text') == "Buy milk"

    # Negative test
    assert not TASK_PATTERN.match("Just normal text")
    assert not TASK_PATTERN.match("-[ ] Not at start")

def test_due_date_pattern():
    assert DUE_DATE_PATTERN.search("Task due: 2026-04-22").group(1) == "2026-04-22"
    assert DUE_DATE_PATTERN.search("Task @due 2026/04/22").group(1) == "2026/04/22"

def test_tag_pattern():
    assert TAG_PATTERN.findall("Hello #world and #python-3") == ["world", "python-3"]
    # Should not match hashtags in standard markdown links or wikilinks if they start right after [
    assert TAG_PATTERN.findall("See [[#Reference]] or [#1](url)") == []

from src.ingestion.parser.extractors import _extract_task_meta

def test_extract_task_meta():
    res1 = _extract_task_meta("content", "Buy milk @due 2026-04-22 [!]", "x", 1)
    assert res1['is_done'] == 1
    assert res1['due_date'] == "2026-04-22"
    assert res1['priority'] == "high"
    assert res1['title'] == "Buy milk"

    res2 = _extract_task_meta("content", "Watch movie TODO: get popcorn #fun", None, 2)
    assert res2['is_done'] == 0
    assert res2['tags'] == "fun"
    assert res2['title'] == "Watch movie TODO: get popcorn"

def test_extract_task_meta_preserves_natural_due_times():
    from datetime import datetime
    from src.ingestion.parser.extractors import _resolve_natural_date

    base = datetime(2026, 9, 30, 9, 0)
    assert _resolve_natural_date("today 4pm", base) == "2026-09-30T16:00"
    assert _resolve_natural_date("tomorrow 12:10pm", base) == "2026-10-01T12:10"

    task = _extract_task_meta(
        "done: call home @due today 4pm",
        "call home @due today 4pm",
        "done",
        1,
    )
    assert task["due_date"].endswith("T16:00")


def test_extract_task_meta_handles_due_colon_typos_and_explicit_times():
    from datetime import datetime, timedelta
    from src.ingestion.parser.extractors import _resolve_natural_date

    # Fixed base time that is deliberately NOT 10:00 or 21:30
    evening = datetime(2026, 12, 24, 22, 51)
    morning = datetime(2026, 12, 24, 8, 0)

    assert _resolve_natural_date("tomrrow 10AM", evening) == "2026-12-25T10:00"
    assert _resolve_natural_date("tomorrow 10AM", evening) == "2026-12-25T10:00"
    assert _resolve_natural_date("tmrw 9:30pm", evening) == "2026-12-25T21:30"
    assert _resolve_natural_date("10AM tomorrow", evening) == "2026-12-25T10:00"
    assert _resolve_natural_date("10am", morning) == "2026-12-24T10:00"
    assert _resolve_natural_date("10am", evening) == "2026-12-25T10:00"
    assert _resolve_natural_date("tomorrow noon", evening) == "2026-12-25T12:00"
    assert _resolve_natural_date("noon", morning) == "2026-12-24T12:00"
    assert _resolve_natural_date("noon", evening) == "2026-12-25T12:00"
    assert _resolve_natural_date("in 2 hours", evening) == "2026-12-25T00:51"
    assert _resolve_natural_date("day after tomorrow 8:15am", evening) == "2026-12-26T08:15"

    # Full task extraction with `@due:` colon and typo
    tomorrow = (datetime.now() + timedelta(days=1)).date().isoformat()
    task_typo = _extract_task_meta(
        "- [ ] call mom @due: tomrrow 10AM",
        "call mom @due: tomrrow 10AM",
        "",
        1,
    )
    assert task_typo["title"] == "call mom"
    assert task_typo["due_date"] == f"{tomorrow}T10:00"

    task_exact = _extract_task_meta(
        "- [ ] call mom @due: tomorrow 10AM",
        "call mom @due: tomorrow 10AM",
        "",
        2,
    )
    assert task_exact["title"] == "call mom"
    assert task_exact["due_date"] == f"{tomorrow}T10:00"

    task_due_colon = _extract_task_meta(
        "- [ ] review PR due: tmrw 9:30pm #dev",
        "review PR due: tmrw 9:30pm #dev",
        "",
        3,
    )
    assert task_due_colon["title"] == "review PR"
    assert task_due_colon["tags"] == "dev"
    assert task_due_colon["due_date"] == f"{tomorrow}T21:30"

    task_pure_time = _extract_task_meta(
        "- [ ] standup @due: 10am",
        "standup @due: 10am",
        "",
        4,
    )
    assert task_pure_time["title"] == "standup"
    assert task_pure_time["due_date"].endswith("T10:00")

    task_noon = _extract_task_meta(
        "- [ ] lunch @due: noon",
        "lunch @due: noon",
        "",
        5,
    )
    assert task_noon["title"] == "lunch"
    assert task_noon["due_date"].endswith("T12:00")

    # Ambiguous 3-letter words must not be mangled into weekdays
    ambiguous = _extract_task_meta(
        "- [ ] sat on chair wed to the floor",
        "sat on chair wed to the floor",
        "",
        6,
    )
    assert ambiguous["title"] == "sat on chair wed to the floor"
    assert ambiguous["due_date"] is None

    # Span-based stripping should only remove the matched token, not duplicate text in title
    repeated = _extract_task_meta(
        "- [ ] update due: 2026-12-30 notes about 2026-12-30",
        "update due: 2026-12-30 notes about 2026-12-30",
        "",
        7,
    )
    assert repeated["due_date"] == "2026-12-30"
    assert "2026-12-30" in repeated["title"]


if __name__ == "__main__":
    test_task_pattern()
    test_due_date_pattern()
    test_tag_pattern()
    test_extract_task_meta()
    test_extract_task_meta_preserves_natural_due_times()
    print("ALL TESTS PASSED")

