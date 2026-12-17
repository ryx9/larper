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
        async def run(self, query: str, stream_callback=None):
            if stream_callback:
                await stream_callback("Hello ")
                await stream_callback("world")
            return _DummyResult(
                action=_DummyAction(intent="chat", text=query),
                reply="Hello world",
                tool_calls=[{"tool": "search_notes", "args": {"query": query}}],
            )

    rt = bridge.BridgeRuntime(start_agent=False)
    rt._agent = _FakeAgent()
    await rt.handle_request({"op": "ask", "query": "hi"})

    events = [e["event"] for e in captured]
    assert events == [
        "agent_thinking",
        "agent_chunk",
        "agent_chunk",
        "agent_tool_call",
        "agent_tool_result",
        "agent_done",
    ]
    assert json.loads(json.dumps(captured[-1]))["reply"] == "Hello world"
