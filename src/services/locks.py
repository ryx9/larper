from __future__ import annotations

import asyncio
from pathlib import Path

# Keyed by (event_loop_id, resolved_abs_path) so locks never bind across
# separate asyncio.run() loops (for example in pytest test cases).
_NOTE_LOCKS: dict[tuple[int, str], asyncio.Lock] = {}


def get_note_lock(file_path: str | Path) -> asyncio.Lock:
    """Return an asyncio.Lock scoped to the current event loop and resolved file path."""
    loop_id = id(asyncio.get_running_loop())
    try:
        key_path = str(Path(file_path).resolve())
    except OSError:
        key_path = str(file_path)
    key = (loop_id, key_path)
    lock = _NOTE_LOCKS.get(key)
    if lock is None:
        lock = asyncio.Lock()
        _NOTE_LOCKS[key] = lock
    return lock
