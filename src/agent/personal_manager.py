"""
PersonalManagerAgent
=====================
Conversational personal knowledge collaborator backed by Gemini & OpenRouter
with an agentic multi-tool RAG loop and rolling conversational working memory.

Key behaviours
──────────────
1. Searches and reads the user's knowledge base proactively before answering
   questions about their notes, journals, tasks, projects, or research.

2. Truly conversational across turns: retains dialogue history plus working
   memory of recently inspected notes/sources so follow-ups ("the second one",
   "how does that compare to October?", "why did we exclude it?") resolve
   naturally without starting cold.

3. Multi-provider resilience: tries configured Gemini model (with fast fail on
   503/404), falls back through healthy Gemini models, then OpenRouter
   tool-calling if configured, and finally an enhanced local multi-source
   synthesizer when offline.

4. Chat messages typed into the input bar are NEVER saved as notes unless the
   user explicitly asks to save a note/task/event.

5. Full multi-tool set exposed to the model:
     search_notes      – hybrid RAG (embedding + keyword + temporal + graph)
     list_notes        – browse vault notes by folder or keyword
     tag_search        – search by #tag
     fuzzy_search      – substring / fuzzy match
     reference_search  – [[wikilink]] lookup
     graph_expansion   – expand from block IDs through graph edges
     get_note          – read a note file (smart path/wikilink resolution + line range)
     backtrack         – which notes reference this note / block
     get_todos         – fetch tasks with full metadata understanding
"""

from __future__ import annotations

import inspect
import json
import logging
import os
import re
import time
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Callable, Literal

from dotenv import load_dotenv
from google import genai
from google.genai import types

from config import settings
from src.rag.enhanced_retrieval import search_and_enrich_blocks

load_dotenv()

log = logging.getLogger(__name__)

# ── Constants ─────────────────────────────────────────────────────────────────

_THINKING_RE = re.compile(r"<thinking>.*?</thinking>", re.DOTALL | re.IGNORECASE)
_INTENT_RE = re.compile(r"\[intent:(task|event|note|question|chat)\]", re.IGNORECASE)
_NOTE_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_/:])((?:pages|journals)/[A-Za-z0-9_./-]+\.md)\b"
)
_IDONTKNOW_RE = re.compile(
    r"\b(i (don'?t|do not|couldn'?t|could not) (know|find|locate|see)|"
    r"no (relevant|matching|related) (notes?|results?|information|content)|"
    r"nothing (found|relevant|matching)|"
    r"couldn'?t find (any|anything|relevant))\b",
    re.IGNORECASE,
)

GEMINI_MODEL = getattr(settings, "GEMINI_MODEL", "gemini-2.0-flash")
GEMINI_FALLBACK_MODELS = (
    "gemini-flash-lite-latest",
    "gemini-flash-latest",
)
MAX_HISTORY = 24  # conversation messages to keep (12 user+assistant exchanges)
MAX_WORKING_MEMORY_TURNS = 6
MAX_TOOL_ROUNDS = 6  # max agentic search iterations per user message
MAX_OUTPUT_TOKENS = 4096
MAX_CONTINUATIONS = 2
MAX_NOTE_CHARS = 12000

Intent = Literal["task", "event", "note", "question", "chat"]


# ── Data classes ──────────────────────────────────────────────────────────────


@dataclass
class AgentAction:
    intent: Intent
    text: str
    date: str | None = None
    time: str | None = None
    tags: list[str] = field(default_factory=list)


@dataclass
class AgentResult:
    action: AgentAction
    reply: str
    context: list[dict[str, Any]] = field(default_factory=list)
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    references: list[str] = field(default_factory=list)


# ── Canonical Tool Definitions ────────────────────────────────────────────────

_TOOL_SPECS: list[dict[str, Any]] = [
    {
        "name": "search_notes",
        "description": (
            "Search the user's personal knowledge base (notes, journals, tasks) "
            "using hybrid semantic + lexical + temporal + graph retrieval. "
            "Use this to find relevant information across the vault before answering "
            "questions about the user's notes, projects, meetings, research, or ideas."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Natural language search query",
                },
                "k": {
                    "type": "integer",
                    "description": "Number of results (default 6, max 12)",
                },
            },
            "required": ["query"],
        },
    },
    {
        "name": "list_notes",
        "description": (
            "List markdown notes in the vault, optionally filtered by folder prefix "
            "(e.g. 'pages/fyp', 'pages/haft', 'pages/school', 'journals') or a "
            "filename/title keyword. Useful when the user asks what notes exist on "
            "a topic or when browsing folders."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "folder": {
                    "type": "string",
                    "description": "Optional relative folder prefix such as 'pages/fyp' or 'journals'",
                },
                "query": {
                    "type": "string",
                    "description": "Optional keyword filter against title or file path",
                },
                "limit": {
                    "type": "integer",
                    "description": "Max notes to return (default 30)",
                },
            },
        },
    },
    {
        "name": "tag_search",
        "description": (
            "Search notes by a specific #tag. Use when the user mentions a hashtag "
            "or asks about a tagged category/topic."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "tag": {
                    "type": "string",
                    "description": "Tag name (with or without #)",
                },
                "k": {
                    "type": "integer",
                    "description": "Number of results (default 6)",
                },
            },
            "required": ["tag"],
        },
    },
    {
        "name": "fuzzy_search",
        "description": (
            "Fuzzy / exact substring search across note titles, file names, and block "
            "content. Great for specific names, acronyms (e.g. SeCap, BAMBI, YOLOMG), "
            "or exact phrases."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Exact term or phrase for substring matching",
                },
                "k": {
                    "type": "integer",
                    "description": "Number of results (default 6)",
                },
            },
            "required": ["query"],
        },
    },
    {
        "name": "reference_search",
        "description": (
            "Search for notes that reference other notes via [[wikilinks]]. "
            "Use when exploring links or a specific linked note title."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "reference": {
                    "type": "string",
                    "description": "Reference text or note title",
                },
                "k": {
                    "type": "integer",
                    "description": "Number of results (default 6)",
                },
            },
            "required": ["reference"],
        },
    },
    {
        "name": "graph_expansion",
        "description": (
            "Expand from known block IDs through the knowledge graph "
            "(parent/child blocks, [[wikilinks]], shared #tags, file-path proximity). "
            "Use when initial search results are thin or you want connected notes."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "note_ids": {
                    "type": "array",
                    "description": "List of integer block IDs from previous search results",
                    "items": {"type": "integer"},
                },
                "k": {
                    "type": "integer",
                    "description": "Number of related blocks (default 6)",
                },
            },
            "required": ["note_ids"],
        },
    },
    {
        "name": "get_note",
        "description": (
            "Read the full raw content of a specific note file (or a 1-indexed line range). "
            "Supports vault paths like 'pages/fyp/meeting4aug.md', relative links like "
            "'./proposaltohec.md', or note names. Prefer calling get_note whenever a "
            "search snippet is truncated, or when comparing/synthesizing whole notes."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "file_path": {
                    "type": "string",
                    "description": "Note path or name, e.g. 'pages/fyp/Droneresearch.md'",
                },
                "start_line": {
                    "type": "integer",
                    "description": "First line to return (1-indexed, inclusive)",
                },
                "end_line": {
                    "type": "integer",
                    "description": "Last line to return (1-indexed, inclusive)",
                },
            },
            "required": ["file_path"],
        },
    },
    {
        "name": "backtrack",
        "description": (
            "Find all notes that link back to a given note or block via [[wikilinks]]. "
            "Use when the user asks what references or links to X."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "file_path": {
                    "type": "string",
                    "description": "Relative path of the note, e.g. 'pages/fyp/Droneresearch.md'",
                },
                "block_id": {
                    "type": "integer",
                    "description": "Block ID to find back-links for",
                },
                "k": {
                    "type": "integer",
                    "description": "Max back-links (default 6)",
                },
            },
        },
    },
    {
        "name": "get_todos",
        "description": (
            "Fetch tasks / to-dos from the database with due dates, priorities, tags, "
            "and recurrence. Prefer this over search_notes for any question about pending "
            "work, completed tasks, deadlines, or priorities."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "filter_done": {
                    "type": "boolean",
                    "description": "true -> completed, false -> pending, omit -> both",
                },
                "tag": {
                    "type": "string",
                    "description": "Filter by tag (without #)",
                },
                "due_before": {
                    "type": "string",
                    "description": "ISO date YYYY-MM-DD",
                },
                "due_after": {
                    "type": "string",
                    "description": "ISO date YYYY-MM-DD",
                },
                "priority": {
                    "type": "string",
                    "description": "'high', 'medium', or 'low'",
                },
                "file_path": {
                    "type": "string",
                    "description": "Restrict to tasks from a specific file",
                },
                "k": {
                    "type": "integer",
                    "description": "Max results (default 10)",
                },
            },
        },
    },
]


def _build_gemini_tools() -> list[types.Tool]:
    def _schema_from_dict(spec: dict[str, Any]) -> types.Schema:
        t_map = {
            "object": types.Type.OBJECT,
            "string": types.Type.STRING,
            "integer": types.Type.INTEGER,
            "boolean": types.Type.BOOLEAN,
            "array": types.Type.ARRAY,
        }
        kind = t_map.get(spec.get("type", "string"), types.Type.STRING)
        kwargs: dict[str, Any] = {
            "type": kind,
            "description": spec.get("description"),
        }
        if kind == types.Type.OBJECT:
            kwargs["properties"] = {
                k: _schema_from_dict(v)
                for k, v in (spec.get("properties") or {}).items()
            }
            if spec.get("required"):
                kwargs["required"] = list(spec["required"])
        elif kind == types.Type.ARRAY and spec.get("items"):
            kwargs["items"] = _schema_from_dict(spec["items"])
        return types.Schema(**kwargs)

    declarations = [
        types.FunctionDeclaration(
            name=tool["name"],
            description=tool["description"],
            parameters=_schema_from_dict(tool["parameters"]),
        )
        for tool in _TOOL_SPECS
    ]
    return [types.Tool(function_declarations=declarations)]


def _build_openai_tools() -> list[dict[str, Any]]:
    return [{"type": "function", "function": tool} for tool in _TOOL_SPECS]


_TOOLS = _build_gemini_tools()
_OPENAI_TOOLS = _build_openai_tools()


# ── System prompt ─────────────────────────────────────────────────────────────

_SYSTEM_PROMPT = """\
You are LARPer, a sharp, thoughtful personal knowledge collaborator inside the user's terminal note-taking workspace.
Today is {date}.

# HOW TO CONVERSE NATURALLY
Treat this as a real multi-turn conversation, not one-shot search-and-dump:
• Resolve references from earlier turns naturally ("the second one", "that bug", "his feedback", "compare with the earlier meeting").
• If the user asks a follow-up about evidence already retrieved in earlier turns (clarifying, comparing, brainstorming, simplifying, drafting), you can build directly on prior context—and call `get_note` when you need deeper exact lines or details not yet read.
• If the user asks something ambiguous or broad (e.g. "what should I prepare next?" across multiple projects), briefly give what stands out from their notes and ask a crisp clarifying follow-up, or offer concrete angles to explore.
• Don't dump raw note lines verbatim or add robotic closing boilerplate ("Let me know if you need anything else!"). Synthesize, connect timelines and ideas across notes, explain *why* things matter, and keep answers clear and scannable.

# GROUNDING & TOOL STRATEGY
• Never invent facts about the user's notes, people, dates, papers, tasks, or meetings.
• Check the notes BEFORE answering any factual question about the user's life, work, plans, research, or ideas.
• When search excerpts look partial—or when a question compares multiple notes (e.g. August vs October meetings, or multiple datasets/methods)—call `get_note` on the key files so you have the complete picture!
• Use `list_notes` when asked what notes exist in a folder/topic (`pages/fyp`, `pages/haft`, `pages/school`, `journals`). When asked to summarize or explain notes in a topic/folder, call `get_note` on the top files found by `list_notes` to read and synthesize their actual contents—do not merely list filenames or ask which file to read.
• Use `get_todos` for pending/completed tasks, deadlines, or priorities.
• Use `fuzzy_search` for exact names/acronyms (`SeCap`, `YOLOMG`, `BAMBI`, `TransVisDrone`, `Dr. Waqas`).
• If after checking you truly find nothing relevant, say so honestly ("I couldn't find anything about that in your notes") and, if close notes turned up, mention them.

# CITATIONS & CLICKABLE PATHS
• Whenever you draw on a note, mention its exact vault-relative path inline (e.g. `pages/fyp/meeting4aug.md` or `journals/2026-11-13.md`) so the TUI makes every reference clickable.

# WHAT NOT TO CAPTURE
Chat conversation, questions, brainstorming, and follow-ups are NEVER saved as notes.
Only emit `[intent:note]`, `[intent:task]`, or `[intent:event]` when the user explicitly asks to save/add/schedule something.

# INTENT MARKER (required, silent)
End every reply with EXACTLY one of these on its own final line — no explanation:
  [intent:task]      user explicitly wants to create a to-do / reminder
  [intent:event]     user explicitly wants to log a meeting, appointment, or event
  [intent:question]  user asked a question or follow-up about notes/info (never auto-save)
  [intent:note]      user explicitly wants to save a note or thought
  [intent:chat]      general conversation, brainstorming, clarification (never auto-save)
"""


# ── Agent ─────────────────────────────────────────────────────────────────────


class PersonalManagerAgent:
    """
    Conversational agent with multi-turn working memory and agentic RAG loop.
    • Uses Gemini with fast failover across healthy Gemini models.
    • Falls back to OpenRouter (OpenAI-compatible tool-calling) when configured.
    • Falls back to an enhanced local synthesizer when offline or without keys.
    • Maintains multi-turn history (MAX_HISTORY messages) + recent file memory.
    """

    def __init__(self) -> None:
        self._history: list[dict[str, Any]] = []
        self._working_memory: list[dict[str, Any]] = []
        self._api_key: str = self._find_api_key()
        self._openrouter_key: str = self._find_openrouter_key()
        self._openrouter_model: str = self._find_openrouter_model()
        self._openrouter_base: str = (
            os.environ.get("OPENROUTER_API_BASE", "")
            or getattr(settings, "OPENROUTER_API_BASE", "")
            or "https://openrouter.ai/api/v1"
        ).rstrip("/")
        self._last_error: str = ""
        self._unhealthy_gemini_models: dict[str, float] = {}
        self._gemini_client: genai.Client | None = None

    def _find_api_key(self) -> str:
        return (
            os.environ.get("GEMINI_API_KEY", "")
            or getattr(settings, "GEMINI_API_KEY", "")
            or ""
        ).strip()

    def _find_openrouter_key(self) -> str:
        return (
            os.environ.get("OPENROUTER_API_KEY", "")
            or getattr(settings, "OPENROUTER_API_KEY", "")
            or ""
        ).strip()

    def _find_openrouter_model(self) -> str:
        return (
            os.environ.get("OPENROUTER_MODEL", "")
            or getattr(settings, "OPENROUTER_MODEL", "")
            or os.environ.get("MODEL", "")
            or getattr(settings, "MODEL", "")
            or "openai/gpt-4.1-mini"
        ).strip()

    def _get_gemini_client(self) -> genai.Client:
        if self._gemini_client is None:
            http_opts = types.HttpOptions(
                timeout=15_000,
                retry_options=types.HttpRetryOptions(
                    attempts=1 if self._openrouter_key else 2,
                    initial_delay=0.3,
                    max_delay=1.0,
                ),
            )
            self._gemini_client = genai.Client(
                api_key=self._api_key,
                http_options=http_opts,
            )
        return self._gemini_client

    def _candidate_gemini_models(self) -> list[str]:
        configured = (
            os.environ.get("GEMINI_MODEL", "")
            or getattr(settings, "GEMINI_MODEL", "")
            or GEMINI_MODEL
            or "gemini-flash-lite-latest"
        ).strip()
        now_mono = time.monotonic()
        # Cooldown window (300s) avoids burning 15-40s per turn retrying 503 models
        self._unhealthy_gemini_models = {
            m: until
            for m, until in self._unhealthy_gemini_models.items()
            if until > now_mono
        }
        ordered: list[str] = []
        for m in (configured, *GEMINI_FALLBACK_MODELS):
            if m and m not in ordered and m not in self._unhealthy_gemini_models:
                ordered.append(m)
        if not ordered and not self._openrouter_key:
            # No OpenRouter backup configured — clear cooldown and retry once
            self._unhealthy_gemini_models.clear()
            for m in (configured, *GEMINI_FALLBACK_MODELS):
                if m and m not in ordered:
                    ordered.append(m)
        return ordered

    def _build_system_instruction(self, now: datetime) -> str:
        base = _SYSTEM_PROMPT.format(date=now.date().isoformat())
        if not self._working_memory:
            return base
        lines = ["\n# RECENT CONVERSATION WORKING MEMORY"]
        lines.append(
            "Notes already surfaced in recent turns (use for resolving pronouns/follow-ups; "
            "do NOT append a '[Referenced notes:]' footer in your reply—just mention file paths naturally):"
        )
        for item in self._working_memory[-MAX_WORKING_MEMORY_TURNS:]:
            q = item.get("query", "")
            srcs = ", ".join(item.get("sources", [])[:6]) or "none"
            lines.append(f"- Turn query: {q!r} -> notes touched: [{srcs}]")
        return base + "\n".join(lines) + "\n"

    def _record_turn(
        self,
        user_message: str,
        assistant_reply: str,
        sources: list[str],
    ) -> None:
        self._history.append(
            {
                "role": "user",
                "text": user_message,
                "parts": [types.Part.from_text(text=user_message)],
            }
        )
        self._history.append(
            {
                "role": "model",
                "text": assistant_reply,
                "sources": list(sources),
                "parts": [types.Part.from_text(text=assistant_reply)],
            }
        )
        if len(self._history) > MAX_HISTORY:
            self._history = self._history[-MAX_HISTORY:]

        self._working_memory.append(
            {
                "query": user_message[:140],
                "sources": list(sources[:8]),
            }
        )
        if len(self._working_memory) > MAX_WORKING_MEMORY_TURNS:
            self._working_memory = self._working_memory[-MAX_WORKING_MEMORY_TURNS:]

    def _gemini_history_contents(self, current_message: str) -> list[types.Content]:
        contents: list[types.Content] = []
        for m in self._history:
            role = m.get("role", "user")
            parts = m.get("parts")
            if not parts:
                text = m.get("text", "")
                parts = [types.Part.from_text(text=text)]
            contents.append(types.Content(role=role, parts=parts))
        contents.append(
            types.Content(
                role="user",
                parts=[types.Part.from_text(text=current_message)],
            )
        )
        return contents

    def _openrouter_history_messages(
        self, system: str, current_message: str
    ) -> list[dict[str, Any]]:
        msgs: list[dict[str, Any]] = [{"role": "system", "content": system}]
        for m in self._history:
            role = "assistant" if m.get("role") == "model" else "user"
            text = m.get("text")
            if text is None and m.get("parts"):
                text = "".join(
                    getattr(p, "text", "") or "" for p in m["parts"]
                )
            msgs.append({"role": role, "content": text or ""})
        msgs.append({"role": "user", "content": current_message})
        return msgs

    # ── Public ────────────────────────────────────────────────────────────────

    async def run(
        self,
        message: str,
        *,
        now: datetime | None = None,
        stream_callback=None,
        tool_callback: Callable[[str, str, bool | None], Any] | None = None,
    ) -> AgentResult:
        """Run the agent.

        Args:
            message: User message text.
            now: Override the current datetime (useful for tests).
            stream_callback: Optional async/sync callable(str) receiving output text.
            tool_callback: Optional async/sync callable(phase, tool_name, ok) where
                phase is ``"call"`` or ``"result"``.
        """
        now = now or datetime.now()
        self._last_error = ""

        if self._api_key:
            result = await self._run_gemini(
                message,
                now=now,
                stream_callback=stream_callback,
                tool_callback=tool_callback,
            )
            if result:
                return result

        if self._openrouter_key:
            result = await self._run_openrouter(
                message,
                now=now,
                stream_callback=stream_callback,
                tool_callback=tool_callback,
            )
            if result:
                return result

        return await self._run_local(
            message,
            now=now,
            stream_callback=stream_callback,
        )

    @staticmethod
    async def _emit(cb, *args) -> None:
        if cb is None:
            return
        res = cb(*args)
        if inspect.isawaitable(res):
            await res

    @staticmethod
    def _collect_refs_from_text(text: str) -> list[str]:
        found: list[str] = []
        for match in _NOTE_PATH_RE.findall(text or ""):
            if match not in found:
                found.append(match)
        return found

    @staticmethod
    def _merge_refs(tool_sources: list[str], reply_text: str) -> list[str]:
        merged: list[str] = []
        for path in PersonalManagerAgent._collect_refs_from_text(reply_text):
            if path not in merged:
                merged.append(path)
        for path in tool_sources:
            if path and path not in merged:
                merged.append(path)
        return merged

    def _finalize_result(
        self,
        message: str,
        raw_reply: str,
        now: datetime,
        tool_log: list[dict[str, Any]],
        tool_sources: list[str],
    ) -> AgentResult:
        intent: Intent | None = None
        m = _INTENT_RE.search(raw_reply)
        final_text = raw_reply
        if m:
            intent = m.group(1).lower()  # type: ignore[assignment]
            final_text = _INTENT_RE.sub("", final_text).rstrip()

        refs = self._merge_refs(tool_sources, final_text)
        self._record_turn(message, final_text, refs)

        action = self._infer_action(message, now)
        if intent:
            action.intent = intent

        return AgentResult(
            action=action,
            reply=final_text,
            tool_calls=tool_log,
            references=refs,
        )

    # ── Gemini agentic loop ───────────────────────────────────────────────────

    async def _run_gemini(
        self,
        message: str,
        *,
        now: datetime,
        stream_callback=None,
        tool_callback=None,
    ) -> AgentResult | None:
        system = self._build_system_instruction(now)
        client = self._get_gemini_client()

        for model_name in self._candidate_gemini_models():
            tool_log: list[dict[str, Any]] = []
            tool_sources: list[str] = []
            final_text = ""
            contents = self._gemini_history_contents(message)
            exhausted_with_pending_calls = False
            failed_this_model = False

            try:
                for _round in range(MAX_TOOL_ROUNDS):
                    config = types.GenerateContentConfig(
                        system_instruction=system,
                        tools=_TOOLS,
                        temperature=0.45,
                        max_output_tokens=MAX_OUTPUT_TOKENS,
                    )

                    round_text_chunks: list[str] = []
                    fn_call_parts: list = []
                    candidate = None
                    finish_reason = ""

                    stream = await client.aio.models.generate_content_stream(
                        model=model_name,
                        contents=contents,
                        config=config,
                    )
                    async for chunk in stream:
                        if not chunk.candidates:
                            continue
                        candidate = chunk.candidates[0]
                        finish_reason = str(getattr(candidate, "finish_reason", "") or "")
                        for p in (candidate.content.parts if candidate.content else None) or []:
                            if getattr(p, "thought", False):
                                continue
                            if p.function_call:
                                fn_call_parts.append(p)
                            elif p.text:
                                cleaned = _THINKING_RE.sub("", p.text)
                                if cleaned:
                                    round_text_chunks.append(cleaned)

                    if candidate is None:
                        log.warning(
                            "Gemini (%s) returned no candidates (round %d)",
                            model_name,
                            _round,
                        )
                        self._last_error = f"{model_name}: returned no candidates."
                        failed_this_model = True
                        break

                    if round_text_chunks:
                        round_text = "".join(round_text_chunks).strip()
                        if round_text:
                            final_text = round_text

                    if "MAX_TOKENS" in finish_reason.upper() and not fn_call_parts:
                        final_text = await self._continue_truncated_reply(
                            client,
                            model_name,
                            system,
                            contents,
                            candidate,
                            final_text,
                            stream_callback=stream_callback,
                        )

                    if not fn_call_parts:
                        clean_stream_text = _INTENT_RE.sub("", final_text).rstrip()
                        if stream_callback and clean_stream_text:
                            await self._emit(stream_callback, clean_stream_text)
                        exhausted_with_pending_calls = False
                        break

                    model_parts = []
                    if round_text_chunks:
                        model_parts.append(
                            types.Part.from_text(text="".join(round_text_chunks))
                        )
                    model_parts.extend(fn_call_parts)
                    contents.append(types.Content(role="model", parts=model_parts))

                    tool_result_parts = []
                    for p in fn_call_parts:
                        fc = p.function_call
                        name = fc.name
                        args = self._coerce_args(fc.args)
                        tool_log.append({"tool": name, "args": args})
                        await self._emit(tool_callback, "call", name, None)

                        result_data, discovered_paths = await self._execute_tool_with_sources(
                            name, args
                        )
                        ok = not (
                            isinstance(result_data, dict) and "error" in result_data
                        )
                        await self._emit(tool_callback, "result", name, ok)
                        for path in discovered_paths:
                            if path not in tool_sources:
                                tool_sources.append(path)

                        tool_result_parts.append(
                            types.Part.from_function_response(
                                name=name,
                                response={"result": result_data},
                            )
                        )

                    contents.append(types.Content(role="user", parts=tool_result_parts))
                    exhausted_with_pending_calls = True

                if failed_this_model:
                    continue

                if exhausted_with_pending_calls or not final_text:
                    contents.append(
                        types.Content(
                            role="user",
                            parts=[
                                types.Part.from_text(
                                    text=(
                                        "Stop calling tools now. Using only the results "
                                        "already gathered above, give a clear, conversational "
                                        "answer to my question, citing exact file paths. "
                                        "End with the required [intent:...] marker."
                                    )
                                )
                            ],
                        )
                    )
                    final_config = types.GenerateContentConfig(
                        system_instruction=system,
                        temperature=0.45,
                        max_output_tokens=MAX_OUTPUT_TOKENS,
                    )
                    streamed_chunks: list[str] = []
                    fin_candidate = None
                    fin_stream = await client.aio.models.generate_content_stream(
                        model=model_name,
                        contents=contents,
                        config=final_config,
                    )
                    async for chunk in fin_stream:
                        if not chunk.candidates:
                            continue
                        fin_candidate = chunk.candidates[0]
                        for p in (fin_candidate.content.parts if fin_candidate.content else None) or []:
                            if getattr(p, "thought", False):
                                continue
                            if p.text:
                                cleaned = _THINKING_RE.sub("", p.text)
                                if cleaned:
                                    streamed_chunks.append(cleaned)
                                    visible = _INTENT_RE.sub("", cleaned)
                                    if stream_callback and visible:
                                        await self._emit(stream_callback, visible)

                    if streamed_chunks:
                        final_text = "".join(streamed_chunks).strip()

                    if fin_candidate is not None and (
                        "MAX_TOKENS"
                        in str(getattr(fin_candidate, "finish_reason", "") or "").upper()
                    ):
                        final_text = await self._continue_truncated_reply(
                            client,
                            model_name,
                            system,
                            contents,
                            fin_candidate,
                            final_text,
                            stream_callback=stream_callback,
                        )

            except Exception as exc:
                msg = f"{type(exc).__name__}: {exc}"
                log.warning("Gemini model %s failed: %s", model_name, msg)
                self._last_error = msg
                if any(
                    code in msg
                    for code in ("404", "NOT_FOUND", "503", "UNAVAILABLE", "429", "Timeout")
                ):
                    self._unhealthy_gemini_models[model_name] = time.monotonic() + 300.0
                continue

            if final_text:
                return self._finalize_result(
                    message, final_text, now, tool_log, tool_sources
                )

            self._last_error = f"{model_name} produced no final text."

        return None

    # ── OpenRouter fallback agentic loop ──────────────────────────────────────

    async def _run_openrouter(
        self,
        message: str,
        *,
        now: datetime,
        stream_callback=None,
        tool_callback=None,
    ) -> AgentResult | None:
        import httpx

        system = self._build_system_instruction(now)
        messages = self._openrouter_history_messages(system, message)
        tool_log: list[dict[str, Any]] = []
        tool_sources: list[str] = []
        final_text = ""

        headers = {
            "Authorization": f"Bearer {self._openrouter_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": "https://github.com/ryx9/larper",
            "X-Title": "LARPer",
        }
        url = f"{self._openrouter_base}/chat/completions"

        try:
            async with httpx.AsyncClient(timeout=45.0) as client:
                exhausted = False
                for _round in range(MAX_TOOL_ROUNDS):
                    payload = {
                        "model": self._openrouter_model,
                        "messages": messages,
                        "tools": _OPENAI_TOOLS,
                        "tool_choice": "auto",
                        "temperature": 0.45,
                        "max_tokens": MAX_OUTPUT_TOKENS,
                    }
                    resp = await client.post(url, headers=headers, json=payload)
                    if resp.status_code >= 400:
                        self._last_error = (
                            f"OpenRouter HTTP {resp.status_code}: {resp.text[:200]}"
                        )
                        return None
                    data = resp.json()
                    choices = data.get("choices") or []
                    if not choices:
                        self._last_error = "OpenRouter returned no choices."
                        return None
                    msg = choices[0].get("message") or {}
                    content = _THINKING_RE.sub("", msg.get("content") or "").strip()
                    tool_calls = msg.get("tool_calls") or []

                    if not tool_calls:
                        final_text = content
                        visible = _INTENT_RE.sub("", final_text).rstrip()
                        if stream_callback and visible:
                            await self._emit(stream_callback, visible)
                        exhausted = False
                        break

                    messages.append(
                        {
                            "role": "assistant",
                            "content": msg.get("content") or "",
                            "tool_calls": tool_calls,
                        }
                    )

                    for tc in tool_calls:
                        fn = tc.get("function") or {}
                        name = fn.get("name") or ""
                        raw_args = fn.get("arguments") or "{}"
                        try:
                            args = (
                                json.loads(raw_args)
                                if isinstance(raw_args, str)
                                else dict(raw_args)
                            )
                        except Exception:
                            args = {}
                        tool_log.append({"tool": name, "args": args})
                        await self._emit(tool_callback, "call", name, None)

                        result_data, discovered_paths = await self._execute_tool_with_sources(
                            name, args
                        )
                        ok = not (
                            isinstance(result_data, dict) and "error" in result_data
                        )
                        await self._emit(tool_callback, "result", name, ok)
                        for path in discovered_paths:
                            if path not in tool_sources:
                                tool_sources.append(path)

                        messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": tc.get("id") or name,
                                "content": json.dumps(result_data, ensure_ascii=False),
                            }
                        )
                    exhausted = True

                if exhausted or not final_text:
                    messages.append(
                        {
                            "role": "user",
                            "content": (
                                "Stop calling tools now. Using only the results gathered above, "
                                "give a clear, conversational answer citing exact file paths, "
                                "and end with the required [intent:...] marker."
                            ),
                        }
                    )
                    resp = await client.post(
                        url,
                        headers=headers,
                        json={
                            "model": self._openrouter_model,
                            "messages": messages,
                            "temperature": 0.45,
                            "max_tokens": MAX_OUTPUT_TOKENS,
                        },
                    )
                    if resp.status_code < 400:
                        data = resp.json()
                        choices = data.get("choices") or []
                        if choices:
                            final_text = _THINKING_RE.sub(
                                "",
                                (choices[0].get("message") or {}).get("content") or "",
                            ).strip()
                            visible = _INTENT_RE.sub("", final_text).rstrip()
                            if stream_callback and visible:
                                await self._emit(stream_callback, visible)

        except Exception as exc:
            log.exception("OpenRouter call failed")
            self._last_error = f"{type(exc).__name__}: {exc}"
            return None

        if not final_text:
            self._last_error = "OpenRouter produced no final text."
            return None

        return self._finalize_result(
            message, final_text, now, tool_log, tool_sources
        )

    # ── Truncation recovery ───────────────────────────────────────────────────

    async def _continue_truncated_reply(
        self,
        client: "genai.Client",
        model_name: str,
        system: str,
        contents: list,
        candidate,
        partial_text: str,
        *,
        stream_callback=None,
    ) -> str:
        accumulated = partial_text
        convo = list(contents) + [candidate.content]

        for _ in range(MAX_CONTINUATIONS):
            convo.append(
                types.Content(
                    role="user",
                    parts=[
                        types.Part.from_text(
                            text=(
                                "Your previous reply was cut off before it finished. "
                                "Continue exactly where you left off — do not repeat "
                                "anything already said, do not restart the answer. "
                                "End with the required [intent:...] marker once complete."
                            )
                        )
                    ],
                )
            )
            cont_candidate = None
            streamed_chunks: list[str] = []
            try:
                cont_stream = await client.aio.models.generate_content_stream(
                    model=model_name,
                    contents=convo,
                    config=types.GenerateContentConfig(
                        system_instruction=system,
                        temperature=0.45,
                        max_output_tokens=MAX_OUTPUT_TOKENS,
                    ),
                )
                async for chunk in cont_stream:
                    if not chunk.candidates:
                        continue
                    cont_candidate = chunk.candidates[0]
                    for p in (cont_candidate.content.parts if cont_candidate.content else None) or []:
                        if getattr(p, "thought", False):
                            continue
                        if p.text:
                            cleaned = _THINKING_RE.sub("", p.text)
                            if cleaned:
                                streamed_chunks.append(cleaned)
                                visible = _INTENT_RE.sub("", cleaned)
                                if stream_callback and visible:
                                    await self._emit(stream_callback, visible)
            except Exception:
                log.exception("Continuation call failed")
                break

            chunk_text = "".join(streamed_chunks).strip()
            if chunk_text:
                accumulated = f"{accumulated}\n{chunk_text}"

            if cont_candidate is not None:
                convo.append(
                    types.Content(
                        role="model",
                        parts=[types.Part.from_text(text=chunk_text)],
                    )
                )
                if (
                    "MAX_TOKENS"
                    not in str(
                        getattr(cont_candidate, "finish_reason", "") or ""
                    ).upper()
                ):
                    break
            else:
                break

        return accumulated

    # ── Tool execution ────────────────────────────────────────────────────────

    @staticmethod
    def _coerce_args(raw) -> dict:
        """Normalise tool args object to a plain dict."""
        if isinstance(raw, dict):
            return raw
        try:
            return dict(raw)
        except Exception:
            return {}

    async def _execute_tool(self, name: str, args: dict) -> Any:
        result, _ = await self._execute_tool_with_sources(name, args)
        return result

    async def _execute_tool_with_sources(
        self, name: str, args: dict
    ) -> tuple[Any, list[str]]:
        discovered: list[str] = []

        def _add_path(p: str | None) -> None:
            if p and isinstance(p, str) and p not in discovered:
                discovered.append(p)

        try:
            from src.rag import search_tools

            if name == "search_notes":
                results = await search_tools.hybrid_search(
                    args.get("query", ""), k=int(args.get("k", 6))
                )
                formatted = self._format_results(results)
                for item in formatted:
                    _add_path(item.get("file_path"))
                return formatted, discovered

            elif name == "list_notes":
                results = await search_tools.list_notes(
                    folder=args.get("folder"),
                    query=args.get("query"),
                    limit=int(args.get("limit", 30)),
                )
                return results, discovered

            elif name == "tag_search":
                results = await search_tools.tag_search(
                    args.get("tag", ""), k=int(args.get("k", 6))
                )
                formatted = self._format_results(results)
                for item in formatted:
                    _add_path(item.get("file_path"))
                return formatted, discovered

            elif name == "fuzzy_search":
                results = await search_tools.fzf_search(
                    args.get("query", ""), k=int(args.get("k", 6))
                )
                formatted = self._format_results(results)
                for item in formatted:
                    _add_path(item.get("file_path"))
                return formatted, discovered

            elif name == "reference_search":
                results = await search_tools.ref_search(
                    args.get("reference", ""), k=int(args.get("k", 6))
                )
                formatted = self._format_results(results, extra_key="target_title")
                for item in formatted:
                    _add_path(item.get("file_path"))
                return formatted, discovered

            elif name == "graph_expansion":
                ids = args.get("note_ids", [])
                if isinstance(ids, list) and ids:
                    results = await search_tools.graph_expand(
                        set(int(i) for i in ids),
                        k=int(args.get("k", 6)),
                    )
                    formatted = self._format_results(results)
                    for item in formatted:
                        _add_path(item.get("file_path"))
                    return formatted, discovered
                return [], discovered

            elif name == "get_note":
                result = await search_tools.get_note(
                    file_path=args.get("file_path", ""),
                    start_line=args.get("start_line"),
                    end_line=args.get("end_line"),
                )
                if isinstance(result, dict) and not result.get("error"):
                    _add_path(result.get("file_path"))
                    content = result.get("content") or ""
                    if len(content) > MAX_NOTE_CHARS:
                        result = dict(result)
                        result["content"] = (
                            content[:MAX_NOTE_CHARS]
                            + f"\n... [truncated at {MAX_NOTE_CHARS} chars; use start_line/end_line to inspect later sections]"
                        )
                return result, discovered

            elif name == "backtrack":
                results = await search_tools.backtrack(
                    file_path=args.get("file_path"),
                    block_id=args.get("block_id"),
                    k=int(args.get("k", 6)),
                )
                for item in results:
                    if isinstance(item, dict):
                        _add_path(item.get("source_file"))
                return results, discovered

            elif name == "get_todos":
                filter_done = args.get("filter_done")
                if isinstance(filter_done, str):
                    filter_done = filter_done.lower() == "true"
                results = await search_tools.get_todos(
                    filter_done=filter_done,
                    tag=args.get("tag"),
                    due_before=args.get("due_before"),
                    due_after=args.get("due_after"),
                    priority=args.get("priority"),
                    file_path=args.get("file_path"),
                    k=int(args.get("k", 10)),
                )
                for item in results:
                    if isinstance(item, dict):
                        _add_path(item.get("file_path"))
                return results, discovered

        except Exception as exc:
            log.warning("Tool %s failed: %s", name, exc)
            return {"error": str(exc)}, discovered

        return {"error": f"unknown tool: {name}"}, discovered

    @staticmethod
    def _format_results(
        results: list[dict],
        extra_key: str | None = None,
    ) -> list[dict]:
        out = []
        for r in results[:8]:
            item: dict[str, Any] = {
                "id": r.get("id", ""),
                "title": r.get("title", ""),
                "file": r.get("file_path", ""),
                "file_path": r.get("file_path", ""),
                "excerpt": (r.get("content") or "")[:900],
            }
            rel = r.get("related_blocks")
            if isinstance(rel, dict):
                if rel.get("parent_content"):
                    item["parent_context"] = str(rel["parent_content"])[:220]
                if rel.get("children_content"):
                    item["children"] = [
                        str(c)[:160] for c in rel["children_content"][:4]
                    ]
                if rel.get("tags"):
                    item["tags"] = list(rel["tags"])
                if rel.get("references"):
                    item["links_to"] = list(rel["references"])[:5]
            hctx = r.get("hierarchical_context")
            if isinstance(hctx, dict) and hctx.get("section_heading"):
                item["section"] = hctx["section_heading"]
            if extra_key and r.get(extra_key):
                item[extra_key] = r[extra_key]
            out.append(item)
        return out

    # ── Local fallback (no API key or all remote backends unavailable) ────────

    async def _run_local(
        self,
        message: str,
        *,
        now: datetime,
        stream_callback=None,
    ) -> AgentResult:
        context: list[dict] = []
        refs: list[str] = []
        try:
            from src.rag import search_tools

            context = await search_tools.hybrid_search(message, k=5)
            for item in context:
                fp = item.get("file_path") or item.get("file")
                if fp and fp not in refs:
                    refs.append(fp)
        except Exception:
            pass

        action = self._infer_action(message, now)

        if (self._api_key or self._openrouter_key) and self._last_error:
            ai_note = f"(LLM unavailable: {self._last_error})"
        elif self._api_key or self._openrouter_key:
            ai_note = "(LLM mode unavailable right now.)"
        else:
            ai_note = "(Set GEMINI_API_KEY or OPENROUTER_API_KEY in .env for full AI synthesis.)"

        if action.intent == "question":
            if context:
                parts: list[str] = []
                seen_files: set[str] = set()
                for item in context:
                    fp = item.get("file_path") or item.get("title") or "note"
                    if fp in seen_files:
                        continue
                    seen_files.add(fp)
                    snippet = (item.get("content") or "").strip().replace("\n", " ")
                    parts.append(f"- `{fp}` — {snippet[:260]}")
                    if len(parts) >= 3:
                        break
                reply = (
                    "Here are the closest matches from your notes:\n"
                    + "\n".join(parts)
                    + f"\n\n{ai_note}"
                )
            else:
                reply = f"I couldn't find anything about that in your notes. {ai_note}"
        elif action.intent == "task":
            due = f" due {action.date}" if action.date else ""
            reply = f"Task captured: {action.text}{due}"
        elif action.intent == "event":
            when = " ".join(p for p in [action.date, action.time] if p)
            reply = f"Event noted: {action.text}" + (f" at {when}" if when else "")
        elif action.intent == "note":
            reply = "Note saved."
        else:
            if context:
                fp = context[0].get("file_path") or "note"
                snippet = (context[0].get("content") or "").strip()[:220]
                reply = f"Related note `{fp}`: {snippet}\n\n{ai_note}"
            else:
                reply = f"Got it. {ai_note}"

        self._record_turn(message, reply, refs)
        if stream_callback and reply:
            await self._emit(stream_callback, reply)

        return AgentResult(
            action=action,
            reply=reply,
            context=context,
            references=refs,
        )

    # ── Intent inference ──────────────────────────────────────────────────────

    _task_re = re.compile(
        r"^(?:add\s+)?(?:todo|task|remind me to|remember to|i need to)\s+(.+)$",
        re.IGNORECASE,
    )
    _event_re = re.compile(
        r"^(?:add\s+)?(?:event|meeting|appointment|call)\s+(.+)$",
        re.IGNORECASE,
    )
    _question_re = re.compile(
        r"^(?:\?|ask|search|find|what|when|where|who|why|how|which|compare|summarize|explain|list|show|tell|can|could|did|do|does|is|are|was|were)\b",
        re.IGNORECASE,
    )
    _note_re = re.compile(
        r"^(?:note|save|write|log|record|capture)\b",
        re.IGNORECASE,
    )
    _time_re = re.compile(r"\b(\d{1,2})(?:(:(\d{2}))?)\s*(am|pm)?\b", re.IGNORECASE)

    def _infer_action(self, message: str, now: datetime) -> AgentAction:
        text = message.strip()
        tags = re.findall(r"(?<![\[`])#([\w-]+)", text)
        date, time = self._extract_datetime(text, now)

        task_m = self._task_re.match(text)
        event_m = self._event_re.match(text)

        if self._question_re.match(text) or text.endswith("?"):
            intent: Intent = "question"
            body = text
        elif event_m or (
            time
            and any(w in text.lower() for w in ("meet", "call", "appointment", "event"))
        ):
            intent = "event"
            body = event_m.group(1).strip() if event_m else text
        elif task_m or any(
            w in text.lower() for w in ("todo", "remind", "due ", "need to")
        ):
            intent = "task"
            body = task_m.group(1).strip() if task_m else text
        elif self._note_re.match(text):
            intent = "note"
            body = text
        else:
            intent = "chat"
            body = text

        return AgentAction(
            intent=intent,
            text=self._clean(body),
            date=date,
            time=time,
            tags=tags,
        )

    def _extract_datetime(
        self, text: str, now: datetime
    ) -> tuple[str | None, str | None]:
        from datetime import timedelta
        from src.ingestion.parser.extractors import _normalize_natural_phrase

        normalized = _normalize_natural_phrase(text)
        lower = normalized.lower()
        t = self._extract_time(normalized)
        if "day after tomorrow" in lower:
            return (now.date() + timedelta(days=2)).isoformat(), t
        if "tomorrow" in lower:
            return (now.date() + timedelta(days=1)).isoformat(), t
        if "today" in lower or "tonight" in lower:
            return now.date().isoformat(), t
        if "yesterday" in lower:
            return (now.date() - timedelta(days=1)).isoformat(), t
        try:
            from dateparser.search import search_dates

            matches = search_dates(
                normalized,
                settings={"RELATIVE_BASE": now, "PREFER_DATES_FROM": "future"},
            )
            if matches:
                _, parsed = matches[0]
                return (
                    parsed.date().isoformat(),
                    t
                    or (
                        parsed.strftime("%H:%M") if self._time_re.search(normalized) else None
                    ),
                )
        except Exception:
            pass
        return None, t

    def _extract_time(self, text: str) -> str | None:
        m = self._time_re.search(text)
        if not m:
            return None
        h, mi = int(m.group(1)), int(m.group(3) or "0")
        mer = (m.group(4) or "").lower()
        if mer == "pm" and h < 12:
            h += 12
        if mer == "am" and h == 12:
            h = 0
        return f"{h:02d}:{mi:02d}" if h <= 23 and mi <= 59 else None

    def _clean(self, text: str) -> str:
        text = re.sub(
            r"\b(today|tomorrow|tonight|next week|next month)\b", "", text, flags=re.I
        )
        text = re.sub(
            r"\b(?:at|on|by|due)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b",
            "",
            text,
            flags=re.I,
        )
        text = re.sub(r"(?<![\[`])#[\w-]+", "", text)
        return re.sub(r"\s{2,}", " ", text).strip(" ,.-")

    # ── Backward-compat ───────────────────────────────────────────────────────

    def _parse_locally(self, message: str, now: datetime) -> AgentAction:
        return self._infer_action(message, now)
