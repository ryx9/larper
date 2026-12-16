from __future__ import annotations

import logging
import re
from typing import Any

from config import settings
from src.ingestion.db.connection import get_connection
from src.rag import search_tools
from src.services.workspace import display_path

log = logging.getLogger(__name__)

_MD_LINK_RE = re.compile(r"([\w./-]+\.md)\b")


async def search(
    query: str,
    *,
    mode: str = "hybrid",
    tag: str | None = None,
    k: int = 12,
) -> list[dict[str, Any]]:
    """Run LARPer retrieval across hybrid, keyword, fuzzy, semantic, or tag modes."""
    clean_q = (query or "").strip()
    clean_tag = (tag or "").strip().lstrip("#").lower() or None

    if mode == "tag" or (clean_tag and not clean_q):
        if not clean_tag and clean_q:
            clean_tag = clean_q.lstrip("#").lower()
        results = await search_tools.tag_search(clean_tag or "", k=k)
        return await _attach_note_ids(results)

    if mode == "fuzzy":
        results = await search_tools.fzf_search(clean_q, k=k)
    elif mode == "keyword":
        results = await search_tools.fzf_search(clean_q, k=k)
        if not results:
            results = await search_tools.filesystem_search(clean_q, k=k)
    elif mode == "semantic":
        from src.rag.enhanced_retrieval import search_and_enrich_blocks

        raw = await search_and_enrich_blocks(clean_q, k=k)
        results = search_tools.normalize_result_paths(raw)
    else:
        results = await search_tools.hybrid_search(clean_q, k=k)

    if clean_tag:
        filtered: list[dict[str, Any]] = []
        for item in results:
            tags = [
                t.lower()
                for t in (item.get("related_blocks", {}).get("tags") or [])
            ]
            content_lower = (item.get("content") or "").lower()
            if clean_tag in tags or f"#{clean_tag}" in content_lower:
                filtered.append(item)
        results = filtered

    return await _attach_note_ids(results[:k])


async def _attach_note_ids(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not results:
        return []

    async with get_connection() as conn:
        cursor = await conn.execute(
            "SELECT id, file_path, title FROM notes WHERE deleted_at IS NULL"
        )
        rows = await cursor.fetchall()

    path_to_note: dict[str, dict[str, Any]] = {}
    for r in rows:
        rel = display_path(r["file_path"])
        path_to_note[rel] = {"id": r["id"], "title": r["title"], "file_path": rel}

    enriched: list[dict[str, Any]] = []
    for item in results:
        fp = display_path(item.get("file_path") or item.get("file") or "")
        note_meta = path_to_note.get(fp)
        score = item.get("hybrid_score") or item.get("similarity_score") or 0.0
        content = item.get("content") or ""
        enriched.append(
            {
                "id": item.get("id"),
                "note_id": note_meta["id"] if note_meta else None,
                "title": item.get("title")
                or (note_meta["title"] if note_meta else "")
                or fp,
                "file_path": fp,
                "excerpt": content[:260].replace("\n", " ").strip(),
                "content": content,
                "score": float(score) if score else 0.0,
                "tags": item.get("related_blocks", {}).get("tags") or [],
            }
        )
    return enriched


async def ask_knowledge_base(
    query: str,
    *,
    history: list[dict[str, str]] | None = None,
    k: int = 6,
) -> dict[str, Any]:
    """Answer a question using PersonalManagerAgent + hybrid retrieval."""
    clean_q = (query or "").strip()
    if not clean_q:
        return {
            "answer": "Please enter a question.",
            "sources": [],
            "tool_calls": [],
            "mode": "local_retrieval",
        }

    from src.agent.personal_manager import PersonalManagerAgent
    from google.genai import types

    captured_results: list[dict[str, Any]] = []

    class _CapturingAgent(PersonalManagerAgent):
        async def _execute_tool(self, name: str, args: dict) -> Any:
            res = await super()._execute_tool(name, args)
            if isinstance(res, list):
                for entry in res:
                    if isinstance(entry, dict) and (
                        entry.get("file_path") or entry.get("file") or entry.get("source_file")
                    ):
                        captured_results.append(
                            {
                                "title": entry.get("title") or entry.get("source_title") or "",
                                "file_path": entry.get("file_path")
                                or entry.get("file")
                                or entry.get("source_file")
                                or "",
                                "content": entry.get("excerpt")
                                or entry.get("content")
                                or entry.get("source_block_content")
                                or "",
                            }
                        )
            elif isinstance(res, dict) and res.get("file_path"):
                captured_results.append(
                    {
                        "title": res.get("title") or "",
                        "file_path": res.get("file_path") or "",
                        "content": (res.get("content") or "")[:300],
                    }
                )
            return res

    agent = _CapturingAgent()
    if history:
        for turn in history[-10:]:
            role = "model" if turn.get("role") == "assistant" else "user"
            text = (turn.get("content") or "").strip()
            if text:
                agent._history.append(
                    {"role": role, "parts": [types.Part.from_text(text=text)]}
                )

    used_ai = bool(agent._api_key)
    result = await agent.run(clean_q)
    mode = "ai" if (used_ai and not agent._last_error) else "local_retrieval"

    raw_sources: list[dict[str, Any]] = []
    if captured_results:
        raw_sources.extend(captured_results)
    if result.context:
        raw_sources.extend(result.context)

    # Also detect explicit .md citations in reply
    for match in _MD_LINK_RE.findall(result.reply or ""):
        raw_sources.append({"title": match, "file_path": match, "content": ""})

    # If local fallback or no tool results were collected, run a quick hybrid search for sources
    if not raw_sources:
        try:
            raw_sources = await search(clean_q, mode="hybrid", k=k)
        except Exception:
            raw_sources = []

    attached = await _attach_note_ids(raw_sources)
    deduped: list[dict[str, Any]] = []
    seen_paths: set[str] = set()
    for src in attached:
        fp = src.get("file_path") or ""
        if not fp or fp in seen_paths:
            continue
        seen_paths.add(fp)
        deduped.append(src)
        if len(deduped) >= k:
            break

    return {
        "answer": result.reply,
        "sources": deduped,
        "tool_calls": result.tool_calls,
        "mode": mode,
    }
