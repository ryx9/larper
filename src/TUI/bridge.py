"""Headless NDJSON stdio bridge connecting the Rust TUI to LARPer's Python backend."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
import threading
from pathlib import Path
from typing import Any

# Ensure project root & src are importable even when invoked as module
_PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))

# Reserve real stdout exclusively for NDJSON protocol frames so stray library
# prints never corrupt messages read by the Rust TUI.
_PROTOCOL_OUT = sys.stdout
sys.stdout = sys.stderr

log = logging.getLogger("larper.tui.bridge")


def emit_event(payload: dict[str, Any]) -> None:
    line = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    _PROTOCOL_OUT.write(line + "\n")
    _PROTOCOL_OUT.flush()


def _build_agent_sync():
    from src.agent import PersonalManagerAgent

    return PersonalManagerAgent()


class BridgeRuntime:
    """Dispatches NDJSON commands to LARPer services and streams events back."""

    def __init__(
        self,
        *,
        start_agent: bool = True,
        db_task: asyncio.Task | None = None,
    ):
        self._agent = None
        self._agent_task: asyncio.Task | None = None
        self._db_task = db_task
        if start_agent:
            self._agent = _build_agent_sync()

    def start_agent_warmup(self) -> asyncio.Task | None:
        if self._agent is not None:
            return None
        if self._agent_task is None:
            from main import run_in_daemon_thread

            async def _warm():
                agent = await run_in_daemon_thread(_build_agent_sync)
                self._agent = agent
                return agent

            self._agent_task = asyncio.create_task(_warm(), name="agent-warmup")
        return self._agent_task

    async def _await_db(self) -> None:
        if self._db_task is not None:
            await self._db_task

    async def _ensure_agent(self):
        if self._agent is not None:
            return self._agent
        if self._agent_task is not None:
            self._agent = await self._agent_task
            return self._agent
        from main import run_in_daemon_thread

        self._agent = await run_in_daemon_thread(_build_agent_sync)
        return self._agent

    async def handle_request(self, req: dict[str, Any]) -> bool:
        """Handle a single decoded request. Return False to request shutdown."""
        op = (req.get("op") or "").strip().lower()

        if op == "shutdown":
            return False

        if op == "ping":
            from config import settings

            has_claude = bool((getattr(settings, "ANTHROPIC_API_KEY", "") or "").strip())
            has_gemini = bool((getattr(settings, "GEMINI_API_KEY", "") or "").strip())
            has_or = bool((getattr(settings, "OPENROUTER_API_KEY", "") or "").strip())
            if has_claude:
                label = "claude"
            elif has_gemini:
                label = "gemini"
            elif has_or:
                label = "openrouter"
            else:
                label = "local"
            emit_event(
                {
                    "event": "ready",
                    "llm_label": label,
                    "has_llm_key": has_claude or has_gemini or has_or,
                    "api_running": bool(getattr(settings, "API_ENABLED", True)),
                    "todoist_enabled": bool(getattr(settings, "TODOIST_ENABLED", False)),
                }
            )
            return True

        if op == "ask":
            await self._handle_ask((req.get("query") or "").strip())
            return True

        if op == "hybrid_search":
            await self._handle_search(
                (req.get("query") or "").strip(),
                int(req.get("limit") or 12),
            )
            return True

        if op == "task_create":
            await self._handle_task_create(req)
            return True

        if op == "task_update":
            await self._handle_task_update(req)
            return True

        if op == "task_delete":
            await self._handle_task_delete(req)
            return True

        if op == "note_delete":
            await self._handle_note_delete(req)
            return True

        if op == "note_parse":
            await self._handle_note_parse(req)
            return True

        if op == "todoist_sync":
            await self._handle_todoist_sync()
            return True

        emit_event({"event": "error", "message": f"unknown op: {op}"})
        return True

    async def _handle_ask(self, query: str) -> None:
        if not query:
            return
        emit_event({"event": "agent_thinking"})
        await self._await_db()
        agent = await self._ensure_agent()
        streamed = False
        streamed_tools = False

        async def _on_chunk(chunk: str) -> None:
            nonlocal streamed
            if chunk:
                streamed = True
                emit_event({"event": "agent_chunk", "text": chunk})

        async def _on_tool(phase: str, tool_name: str, ok: bool | None) -> None:
            nonlocal streamed_tools
            streamed_tools = True
            if phase == "call":
                emit_event({"event": "agent_tool_call", "tool": str(tool_name or "?")})
            elif phase == "result":
                emit_event(
                    {
                        "event": "agent_tool_result",
                        "tool": str(tool_name or "?"),
                        "ok": bool(ok) if ok is not None else True,
                    }
                )

        try:
            import inspect

            sig = inspect.signature(agent.run)
            kwargs: dict[str, Any] = {"stream_callback": _on_chunk}
            if "tool_callback" in sig.parameters:
                kwargs["tool_callback"] = _on_tool
            result = await agent.run(query, **kwargs)
        except Exception as exc:
            emit_event({"event": "error", "message": f"agent error: {exc}"})
            return

        tool_names: list[str] = []
        for tc in getattr(result, "tool_calls", None) or []:
            name = str(tc.get("tool") or "?")
            tool_names.append(name)
            if not streamed_tools:
                emit_event({"event": "agent_tool_call", "tool": name})
                emit_event({"event": "agent_tool_result", "tool": name, "ok": True})

        action = result.action
        reply = result.reply or ""
        if not streamed and reply:
            emit_event({"event": "agent_chunk", "text": reply})

        references = list(getattr(result, "references", None) or [])
        emit_event(
            {
                "event": "agent_done",
                "reply": reply,
                "intent": str(action.intent),
                "action_text": action.text or "",
                "action_date": action.date,
                "action_time": action.time,
                "action_tags": list(action.tags or []),
                "tool_calls": tool_names,
                "references": references,
            }
        )

    async def _handle_search(self, query: str, limit: int) -> None:
        if not query:
            emit_event({"event": "search_results", "query": query, "results": []})
            return
        try:
            await self._await_db()
            from src.rag.search_tools import fzf_search, hybrid_search

            raw = await fzf_search(query, limit)
            if not raw:
                raw = await hybrid_search(query, limit)
            hits = []
            for item in raw or []:
                title = (
                    item.get("title")
                    or item.get("target_title")
                    or item.get("file_path")
                    or "untitled"
                )
                fp = item.get("file_path") or item.get("file") or ""
                snippet = (item.get("content") or "")[:120].replace("\n", " ").strip()
                score = float(
                    item.get("hybrid_score") or item.get("similarity_score") or 0.0
                )
                hits.append(
                    {
                        "title": title,
                        "file_path": fp,
                        "snippet": snippet,
                        "score": score,
                    }
                )
            emit_event({"event": "search_results", "query": query, "results": hits})
        except Exception as exc:
            emit_event({"event": "error", "message": f"search error: {exc}"})

    async def _handle_task_create(self, req: dict[str, Any]) -> None:
        await self._await_db()
        from src.services.tasks_service import create_task

        try:
            await create_task(
                title=(req.get("title") or "").strip(),
                due_date=req.get("due_date"),
                priority=req.get("priority"),
                tags=req.get("tags") or [],
                recurrence=req.get("recurrence"),
                file_path=req.get("file_path"),
            )
            emit_event(
                {"event": "task_applied", "op": "create", "ok": True, "error": None}
            )
            emit_event({"event": "vault_changed", "path": req.get("file_path")})
        except Exception as exc:
            emit_event(
                {
                    "event": "task_applied",
                    "op": "create",
                    "ok": False,
                    "error": str(exc),
                }
            )

    async def _handle_task_update(self, req: dict[str, Any]) -> None:
        await self._await_db()
        from src.services.tasks_service import update_task

        task_id = int(req.get("id") or 0)
        kwargs: dict[str, Any] = {}
        if req.get("title") is not None:
            kwargs["title"] = req["title"]
        if req.get("is_done") is not None:
            kwargs["is_done"] = bool(req["is_done"])
        if req.get("clear_due"):
            kwargs["due_date"] = None
        elif req.get("due_date") is not None:
            kwargs["due_date"] = req["due_date"]
        if req.get("clear_priority"):
            kwargs["priority"] = None
        elif req.get("priority") is not None:
            kwargs["priority"] = req["priority"]
        if req.get("tags") is not None:
            kwargs["tags"] = req["tags"]
        if req.get("clear_recurrence"):
            kwargs["recurrence"] = None
        elif req.get("recurrence") is not None:
            kwargs["recurrence"] = req["recurrence"]

        try:
            await update_task(task_id, **kwargs)
            emit_event(
                {"event": "task_applied", "op": "update", "ok": True, "error": None}
            )
            emit_event({"event": "vault_changed", "path": None})
        except Exception as exc:
            emit_event(
                {
                    "event": "task_applied",
                    "op": "update",
                    "ok": False,
                    "error": str(exc),
                }
            )

    async def _handle_task_delete(self, req: dict[str, Any]) -> None:
        await self._await_db()
        from src.services.tasks_service import delete_task

        task_id = int(req.get("id") or 0)
        try:
            await delete_task(task_id)
            emit_event(
                {"event": "task_applied", "op": "delete", "ok": True, "error": None}
            )
            emit_event({"event": "vault_changed", "path": None})
        except Exception as exc:
            emit_event(
                {
                    "event": "task_applied",
                    "op": "delete",
                    "ok": False,
                    "error": str(exc),
                }
            )

    async def _handle_note_delete(self, req: dict[str, Any]) -> None:
        await self._await_db()
        from src.services.notes_service import delete_note_by_path

        fp = (req.get("file_path") or "").strip()
        try:
            await delete_note_by_path(fp)
            emit_event(
                {
                    "event": "note_applied",
                    "op": "delete",
                    "file_path": fp,
                    "ok": True,
                    "error": None,
                }
            )
            emit_event({"event": "vault_changed", "path": fp})
        except Exception as exc:
            emit_event(
                {
                    "event": "note_applied",
                    "op": "delete",
                    "file_path": fp,
                    "ok": False,
                    "error": str(exc),
                }
            )

    async def _handle_note_parse(self, req: dict[str, Any]) -> None:
        await self._await_db()
        from src.services.notes_service import parse_and_persist_note
        from src.services.workspace import find_note_path

        fp = (req.get("file_path") or "").strip()
        try:
            path = find_note_path(fp)
            await parse_and_persist_note(path, schedule_embeddings=False)
            emit_event(
                {
                    "event": "note_applied",
                    "op": "parse",
                    "file_path": fp,
                    "ok": True,
                    "error": None,
                }
            )
            emit_event({"event": "vault_changed", "path": fp})
        except Exception as exc:
            emit_event(
                {
                    "event": "note_applied",
                    "op": "parse",
                    "file_path": fp,
                    "ok": False,
                    "error": str(exc),
                }
            )

    async def _handle_todoist_sync(self) -> None:
        await self._await_db()
        from config import settings
        from src.ingestion.sync_worker import sync_once

        if not getattr(settings, "TODOIST_ENABLED", False) or not getattr(
            settings, "TODOIST_API_KEY", ""
        ):
            emit_event({"event": "status", "message": "todoist sync disabled"})
            emit_event({"event": "vault_changed", "path": None})
            return
        try:
            await sync_once()
            emit_event({"event": "status", "message": "todoist synced"})
            emit_event({"event": "vault_changed", "path": None})
        except Exception as exc:
            emit_event({"event": "status", "message": f"todoist sync err: {exc}"})
            emit_event({"event": "vault_changed", "path": None})


async def _watch_ui_queue() -> None:
    from src.core.events import SyncEvent
    from src.core.queue import ui_update_queue

    while True:
        try:
            event = await asyncio.wait_for(ui_update_queue.get(), timeout=1.0)
            path = getattr(event, "path", None)
            if isinstance(event, SyncEvent):
                emit_event(
                    {"event": "vault_changed", "path": str(path) if path else None}
                )
            elif path and str(path).endswith(".md"):
                emit_event({"event": "vault_changed", "path": str(path)})
            elif path is None:
                emit_event({"event": "vault_changed", "path": None})
        except asyncio.TimeoutError:
            continue
        except asyncio.CancelledError:
            raise
        except Exception:
            await asyncio.sleep(0.5)


async def _run_bridge(*, with_api: bool | None = None) -> None:
    from config import settings
    from main import _start_api_server, _start_parser_worker, _start_preload
    from src.ingestion.db import init_db

    db_task = asyncio.create_task(init_db(), name="init-db")
    runtime = BridgeRuntime(start_agent=False, db_task=db_task)

    # Emit ready immediately so the TUI telemetry badge updates without waiting
    # on DB migration, agent LLM SDK imports, FAISS index loading, or ML weights.
    await runtime.handle_request({"op": "ping"})

    loop = asyncio.get_running_loop()
    in_queue: asyncio.Queue[str | None] = asyncio.Queue()

    def _stdin_reader() -> None:
        try:
            for line in sys.stdin:
                loop.call_soon_threadsafe(in_queue.put_nowait, line)
        finally:
            loop.call_soon_threadsafe(in_queue.put_nowait, None)

    reader_thread = threading.Thread(target=_stdin_reader, daemon=True)
    reader_thread.start()

    async def _after_db(coro_fn, *args):
        await db_task
        await coro_fn(*args)

    async def _start_watchdog_bg():
        from src.core.watchdog import start_watchdog

        await start_watchdog()

    async def _start_ingestion_bg():
        from src.ingestion.worker import ingestion_worker

        await db_task
        await ingestion_worker()

    async def _start_sync_bg():
        from src.ingestion.sync_worker import sync_worker

        await db_task
        await sync_worker()

    async def _start_notifications_bg():
        from src.services.notifications_service import notification_worker

        await db_task
        await notification_worker()

    bg_tasks = [
        db_task,
        asyncio.create_task(_start_watchdog_bg(), name="watchdog"),
        asyncio.create_task(_start_ingestion_bg(), name="ingestion"),
        asyncio.create_task(_start_sync_bg(), name="todoist-sync"),
        asyncio.create_task(_start_notifications_bg(), name="notifications"),
        asyncio.create_task(_after_db(_start_parser_worker), name="parser"),
        asyncio.create_task(_start_preload(), name="preload"),
        asyncio.create_task(_watch_ui_queue(), name="ui-queue-watch"),
    ]
    if (agent_task := runtime.start_agent_warmup()) is not None:
        bg_tasks.append(agent_task)

    enable_api = (
        with_api if with_api is not None else bool(getattr(settings, "API_ENABLED", True))
    )
    if enable_api:
        bg_tasks.append(
            asyncio.create_task(
                _after_db(_start_api_server, settings.API_HOST, settings.API_PORT),
                name="companion-api",
            )
        )

    try:
        while True:
            raw = await in_queue.get()
            if raw is None:
                break
            trimmed = raw.strip()
            if not trimmed:
                continue
            try:
                req = json.loads(trimmed)
            except json.JSONDecodeError as exc:
                emit_event({"event": "error", "message": f"invalid json: {exc}"})
                continue
            keep_going = await runtime.handle_request(req)
            if not keep_going:
                break
    finally:
        for task in bg_tasks:
            task.cancel()
        for task in bg_tasks:
            try:
                await task
            except asyncio.CancelledError:
                pass
            except Exception as exc:
                log.debug("bridge shutdown task error: %s", exc)


def main() -> None:
    logging.basicConfig(
        level=logging.WARNING,
        stream=sys.stderr,
        format="%(asctime)s %(name)s %(levelname)s: %(message)s",
    )
    args = sys.argv[1:]
    with_api: bool | None = None
    if "--no-api" in args:
        with_api = False
    elif "--with-api" in args:
        with_api = True
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    asyncio.run(_run_bridge(with_api=with_api))


if __name__ == "__main__":
    main()
