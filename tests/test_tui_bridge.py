import json
from dataclasses import dataclass, field
from pathlib import Path

import pytest

from config import settings
from src.TUI import bridge
from src.ingestion.db.schema import init_db
from src.services.tasks_service import list_tasks


@dataclass
class _DummyAction:
    intent: str = "question"
    text: str = "test"
    date: str | None = None
    time: str | None = None
    tags: list[str] = field(default_factory=list)


@dataclass
class _DummyResult:
    action: _DummyAction
    reply: str
    tool_calls: list[dict] = field(default_factory=list)
    references: list[str] = field(default_factory=list)


@pytest.mark.asyncio
async def test_bridge_ping_and_task_lifecycle(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(settings, "ACTIVE_FOLDER", str(tmp_path))
    monkeypatch.setattr(settings, "DB_PATH", str(tmp_path / "notes.db"))
    await init_db()

    captured: list[dict] = []
    monkeypatch.setattr(bridge, "emit_event", lambda payload: captured.append(payload))

    rt = bridge.BridgeRuntime(start_agent=False)
    assert await rt.handle_request({"op": "ping"}) is True
    assert captured[-1]["event"] == "ready"

    assert (
        await rt.handle_request(
            {
                "op": "task_create",
                "title": "Rust bridge task",
                "due_date": "2026-12-20",
                "priority": "high",
                "tags": ["dev"],
            }
        )
        is True
    )
    assert any(e["event"] == "task_applied" and e["ok"] for e in captured)

    rows = await list_tasks(status="active")
    assert len(rows) == 1
    task_id = rows[0]["id"]

    assert (
        await rt.handle_request(
            {
                "op": "task_update",
                "id": task_id,
                "is_done": True,
                "clear_due": True,
            }
        )
        is True
    )
    done_rows = await list_tasks(status="completed")
    assert len(done_rows) == 1
    assert done_rows[0]["due_date"] is None

    assert await rt.handle_request({"op": "task_delete", "id": task_id}) is True
    assert await list_tasks(status="all") == []

    assert await rt.handle_request({"op": "shutdown"}) is False


@pytest.mark.asyncio
async def test_bridge_ask_streams_chunks_and_done(monkeypatch):
    captured: list[dict] = []
    monkeypatch.setattr(bridge, "emit_event", lambda payload: captured.append(payload))

    class _FakeAgent:
        async def run(self, query: str, stream_callback=None, tool_callback=None):
            if tool_callback:
                await tool_callback("call", "search_notes", None)
                await tool_callback("result", "search_notes", True)
            if stream_callback:
                await stream_callback("Hello ")
                await stream_callback("world")
            return _DummyResult(
                action=_DummyAction(intent="chat", text=query),
                reply="Hello world",
                tool_calls=[{"tool": "search_notes", "args": {"query": query}}],
                references=["pages/architecture.md"],
            )

    rt = bridge.BridgeRuntime(start_agent=False)
    rt._agent = _FakeAgent()
    await rt.handle_request({"op": "ask", "query": "hi"})

    events = [e["event"] for e in captured]
    assert events == [
        "agent_thinking",
        "agent_tool_call",
        "agent_tool_result",
        "agent_chunk",
        "agent_chunk",
        "agent_done",
    ]
    done = json.loads(json.dumps(captured[-1]))
    assert done["reply"] == "Hello world"
    assert done["references"] == ["pages/architecture.md"]


@pytest.mark.asyncio
async def test_bridge_background_agent_warmup_and_db_barrier(monkeypatch):
    import asyncio

    captured: list[dict] = []
    monkeypatch.setattr(bridge, "emit_event", lambda payload: captured.append(payload))

    db_ran = False

    async def fake_init_db():
        nonlocal db_ran
        await asyncio.sleep(0.02)
        db_ran = True

    class _WarmAgent:
        async def run(self, query: str, stream_callback=None):
            return _DummyResult(
                action=_DummyAction(intent="chat", text=query),
                reply=f"warm:{query}",
            )

    monkeypatch.setattr(bridge, "_build_agent_sync", lambda: _WarmAgent())

    db_task = asyncio.create_task(fake_init_db())
    rt = bridge.BridgeRuntime(start_agent=False, db_task=db_task)
    warm_task = rt.start_agent_warmup()
    assert warm_task is not None

    # Ready ping succeeds immediately before DB init finishes
    assert await rt.handle_request({"op": "ping"}) is True
    assert captured[-1]["event"] == "ready"
    assert not db_ran

    # Ask awaits both DB task and warmed agent cleanly
    assert await rt.handle_request({"op": "ask", "query": "status"}) is True
    assert db_ran
    assert captured[-1]["event"] == "agent_done"
    assert captured[-1]["reply"] == "warm:status"


@pytest.mark.asyncio
async def test_bridge_todoist_sync_op_and_sync_event_watch(monkeypatch):
    import asyncio
    from src.core.events import SyncEvent
    from src.core.queue import ui_update_queue

    captured: list[dict] = []
    monkeypatch.setattr(bridge, "emit_event", lambda payload: captured.append(payload))
    monkeypatch.setattr(settings, "TODOIST_ENABLED", True)
    monkeypatch.setattr(settings, "TODOIST_API_KEY", "test-token")

    sync_calls = []

    async def fake_sync_once():
        sync_calls.append(True)

    monkeypatch.setattr("src.ingestion.sync_worker.sync_once", fake_sync_once)

    rt = bridge.BridgeRuntime(start_agent=False)
    assert await rt.handle_request({"op": "todoist_sync"}) is True
    assert sync_calls == [True]
    assert any(e["event"] == "status" and e["message"] == "todoist synced" for e in captured)
    assert any(e["event"] == "vault_changed" and e["path"] is None for e in captured)

    # _watch_ui_queue forwards pathless SyncEvent
    captured.clear()
    while not ui_update_queue.empty():
        ui_update_queue.get_nowait()
    watcher = asyncio.create_task(bridge._watch_ui_queue())
    try:
        await ui_update_queue.put(SyncEvent(path=None, source="todoist"))
        await asyncio.sleep(0.05)
    finally:
        watcher.cancel()
        with pytest.raises(asyncio.CancelledError):
            await watcher

    assert captured == [{"event": "vault_changed", "path": None}]

