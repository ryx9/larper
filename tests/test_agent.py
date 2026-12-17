import json
from datetime import datetime

import pytest

from src.agent import PersonalManagerAgent


def test_local_agent_parses_relative_task_date():
    agent = PersonalManagerAgent()
    action = agent._parse_locally(
        "remind me to renew passport tomorrow #admin",
        datetime(2026, 8, 3, 9, 0),
    )

    assert action.intent == "task"
    assert action.text == "renew passport"
    assert action.date == "2026-08-04"
    assert action.tags == ["admin"]


def test_local_agent_parses_event_time():
    agent = PersonalManagerAgent()
    action = agent._parse_locally(
        "meeting with Sam tomorrow at 14:30 #work",
        datetime(2026, 8, 3, 9, 0),
    )

    assert action.intent == "event"
    assert action.date == "2026-08-04"
    assert action.time == "14:30"
    assert action.tags == ["work"]


def test_working_memory_and_finalize_collects_references():
    agent = PersonalManagerAgent()
    now = datetime(2026, 8, 4, 10, 0)

    res1 = agent._finalize_result(
        "What did Dr. Waqas say on Aug 4?",
        "We targeted `pages/fyp/meeting4aug.md` and journals/2026-08-04.md.\n[intent:question]",
        now,
        tool_log=[{"tool": "get_note", "args": {"file_path": "pages/fyp/meeting4aug.md"}}],
        tool_sources=["pages/fyp/meeting4aug.md"],
    )

    assert res1.action.intent == "question"
    assert "[intent:" not in res1.reply
    assert "[Referenced notes:" not in res1.reply
    assert "pages/fyp/meeting4aug.md" in res1.references
    assert "journals/2026-08-04.md" in res1.references

    sys_prompt = agent._build_system_instruction(now)
    assert "RECENT CONVERSATION WORKING MEMORY" in sys_prompt
    assert "pages/fyp/meeting4aug.md" in sys_prompt


@pytest.mark.asyncio
async def test_gemini_503_cooldown_and_openrouter_multi_turn_tool_loop(monkeypatch):
    import httpx
    from src.rag import search_tools

    agent = PersonalManagerAgent()
    agent._api_key = "fake-gemini-key"
    agent._openrouter_key = "fake-or-key"
    agent._openrouter_model = "openai/gpt-4.1-mini"

    # Simulate Gemini returning 503 UNAVAILABLE via _get_gemini_client()
    class _FailingModels:
        async def generate_content_stream(self, **kwargs):
            raise RuntimeError("503 UNAVAILABLE")

    class _FailingAio:
        models = _FailingModels()

    class _FailingClient:
        aio = _FailingAio()

    monkeypatch.setattr(agent, "_get_gemini_client", lambda: _FailingClient())

    async def fake_list_notes(folder=None, query=None, limit=30):
        return [{"file_path": "pages/haft/roadmap.md", "title": "Haft Roadmap"}]

    async def fake_get_note(file_path="", start_line=None, end_line=None):
        return {
            "file_path": "pages/haft/roadmap.md",
            "title": "Haft Roadmap",
            "content": "# Haft\nShip offline agent chat.",
            "total_lines": 2,
        }

    monkeypatch.setattr(search_tools, "list_notes", fake_list_notes)
    monkeypatch.setattr(search_tools, "get_note", fake_get_note)

    call_log: list[dict] = []

    class _FakeResp:
        def __init__(self, payload: dict):
            self.status_code = 200
            self._payload = payload
            self.text = json.dumps(payload)

        def json(self):
            return self._payload

    class _FakeHttpClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url, headers=None, json=None):
            call_log.append(json)
            msgs = json["messages"]
            if len(msgs) == 2:
                return _FakeResp(
                    {
                        "choices": [
                            {
                                "message": {
                                    "content": "",
                                    "tool_calls": [
                                        {
                                            "id": "tc1",
                                            "function": {
                                                "name": "list_notes",
                                                "arguments": '{"folder":"pages/haft"}',
                                            },
                                        }
                                    ],
                                }
                            }
                        ]
                    }
                )
            if len(msgs) == 4:
                return _FakeResp(
                    {
                        "choices": [
                            {
                                "message": {
                                    "content": "",
                                    "tool_calls": [
                                        {
                                            "id": "tc2",
                                            "function": {
                                                "name": "get_note",
                                                "arguments": '{"file_path":"pages/haft/roadmap.md"}',
                                            },
                                        }
                                    ],
                                }
                            }
                        ]
                    }
                )
            return _FakeResp(
                {
                    "choices": [
                        {
                            "message": {
                                "content": (
                                    "Your Haft focus in pages/haft/roadmap.md is offline agent chat.\n"
                                    "[intent:question]"
                                )
                            }
                        }
                    ]
                }
            )

    monkeypatch.setattr(httpx, "AsyncClient", _FakeHttpClient)

    tool_events: list[tuple] = []
    res = await agent.run(
        "Summarize my Haft notes",
        tool_callback=lambda phase, name, ok: tool_events.append((phase, name, ok)),
    )

    assert "offline agent chat" in res.reply
    assert res.references == ["pages/haft/roadmap.md"]
    assert ("call", "list_notes", None) in tool_events
    assert ("result", "get_note", True) in tool_events
    assert len(agent._unhealthy_gemini_models) >= 1
    assert agent._candidate_gemini_models() == []


@pytest.mark.asyncio
async def test_search_tools_list_notes_get_note_and_skip_node_modules(tmp_path, monkeypatch):
    from config import settings
    from src.ingestion.db.schema import init_db
    from src.rag import search_tools

    pages = tmp_path / "pages"
    fyp = pages / "fyp"
    node_mod = tmp_path / "mobile" / "node_modules" / "pkg"
    fyp.mkdir(parents=True)
    node_mod.mkdir(parents=True)

    (fyp / "proposaltohec.md").write_text("# HEC Proposal\nUAV surveillance\n", encoding="utf-8")
    (node_mod / "README.md").write_text("# Ignore Me\nnode_modules noise\n", encoding="utf-8")
    (tmp_path / "README.md").write_text("# Repo Readme\nApache 2.0\n", encoding="utf-8")
    (tmp_path / "CONTRIBUTING.md").write_text("# Contributing\nPull request rules\n", encoding="utf-8")
    (tmp_path / "CODE_OF_CONDUCT.md").write_text("# Code of Conduct\n", encoding="utf-8")
    (tmp_path / "SECURITY.md").write_text("# Security\n", encoding="utf-8")
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs" / "TUI.md").write_text("# Rust TUI\nApache 2.0\n", encoding="utf-8")

    monkeypatch.setattr(settings, "ACTIVE_FOLDER", str(tmp_path))
    monkeypatch.setattr(settings, "DB_PATH", str(tmp_path / "notes.db"))
    await init_db()

    # Ingest the valid note into SQLite directly
    from src.ingestion.db.connection import get_connection

    async with get_connection() as db:
        await db.execute(
            "INSERT INTO notes (file_path, title, note_type, raw_content, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, '2026-08-04', '2026-08-04')",
            ("pages/fyp/proposaltohec.md", "HEC Proposal", "page", "# HEC Proposal\nUAV surveillance\n"),
        )
        await db.commit()

    listed = await search_tools.list_notes(folder="pages/fyp")
    assert [n["file_path"] for n in listed] == ["pages/fyp/proposaltohec.md"]

    all_listed = await search_tools.list_notes()
    assert [n["file_path"] for n in all_listed] == ["pages/fyp/proposaltohec.md"]

    fs_hits = await search_tools.filesystem_search("Apache")
    assert fs_hits == []

    blocked_readme = await search_tools.get_note("README.md")
    assert "error" in blocked_readme
    blocked_doc = await search_tools.get_note("docs/TUI.md")
    assert "error" in blocked_doc

    resolved = await search_tools.get_note("./proposaltohec.md")
    assert resolved["file_path"] == "pages/fyp/proposaltohec.md"
    assert "UAV surveillance" in resolved["content"]

    scanned = [p.as_posix() for p in search_tools._iter_vault_notes(tmp_path)]
    assert all("node_modules" not in p for p in scanned)
    assert all("CONTRIBUTING.md" not in p and "docs/TUI.md" not in p for p in scanned)

