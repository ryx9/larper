from __future__ import annotations
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Optional
import sys
import os
import uuid

# Load ACTIVE_FOLDER from config.py
_root = Path(__file__).resolve().parents[3]
if str(_root) not in sys.path:
    sys.path.insert(0, str(_root))

from config import settings
ACTIVE_FOLDER = Path(settings.ACTIVE_FOLDER).resolve()

# Import database connection for task loading
from src.ingestion.db.connection import get_connection


@dataclass
class Item:
    id: str
    text: str
    file: str
    created_at: datetime
    date: Optional[str] = None
    time: Optional[str] = None

    def is_event(self) -> bool:
        return self.time is not None or self.date is not None


@dataclass
class NoteContent:
    id: str
    text: str
    file: str
    created_at: datetime


class Store:
    def __init__(self):
        self._items: dict[str, Item] = {}
        self._note_contents: dict[str, list[NoteContent]] = {}
        self._files: dict[str, list[str]] = {}
        self._current_file: Optional[str] = None
        self._notes: list[str] = []

    def get_current_file(self) -> Optional[str]:
        return self._current_file

    def normalize_note_path(self, filepath: str | Path, *, default_dir: str = "pages") -> str:
        """Return a safe, active-folder-relative markdown path."""
        from src.services.workspace import normalize_note_path as _normalize

        return _normalize(
            filepath,
            default_dir=default_dir,
            active_folder=self.get_active_folder(),
        )

    def resolve_note_path(self, filepath: str | Path, *, default_dir: str = "pages") -> Path:
        from src.services.workspace import resolve_note_path as _resolve

        return _resolve(
            filepath,
            default_dir=default_dir,
            active_folder=self.get_active_folder(),
        )

    def find_note_path(self, reference: str | Path) -> Path:
        """Resolve a note reference from agent/UI text to an existing path if possible."""
        from src.services.workspace import find_note_path as _find

        return _find(reference, active_folder=self.get_active_folder())

    def set_current_file(self, filename: str):
        if not filename:
            self._current_file = None
            return
        self._current_file = self.normalize_note_path(filename, default_dir="")
        if self._current_file not in self._files:
            self._files[self._current_file] = []
        if self._current_file not in self._notes:
            self._notes.append(self._current_file)

    def clear_current_file(self):
        self._current_file = None

    def add_item(
        self,
        text: str,
        time: Optional[str] = None,
        date: Optional[str] = None,
    ) -> Optional[Item]:
        if not self._current_file:
            return None
        item = Item(
            id=str(uuid.uuid4())[:8],
            text=text,
            file=self._current_file,
            created_at=datetime.now(),
            date=date,
            time=time,
        )
        self._items[item.id] = item
        self._files.setdefault(self._current_file, []).append(item.id)
        return item

    def add_note_content(self, text: str) -> Optional[NoteContent]:
        if not self._current_file:
            return None
        nc = NoteContent(
            id=str(uuid.uuid4())[:8],
            text=text,
            file=self._current_file,
            created_at=datetime.now(),
        )
        self._note_contents.setdefault(self._current_file, []).append(nc)
        return nc

    async def get_all_tasks_from_db(self) -> list[Item]:
        """Load all incomplete tasks from database."""
        try:
            from src.services.tasks_service import list_tasks

            rows = await list_tasks(status="active")
            return [
                Item(
                    id=str(row["id"]),
                    text=row["title"],
                    file=row["file_path"] or "Todoist",
                    created_at=datetime.now(),
                    date=row["due_date"],
                )
                for row in rows
            ]
        except Exception:
            return []

    def get_todos(self) -> list[Item]:
        """Get tasks from current file (compatibility)."""
        if not self._current_file:
            return []
        return [
            self._items[iid]
            for iid in self._files.get(self._current_file, [])
            if not self._items[iid].is_event()
        ]

    def get_events(self) -> list[Item]:
        if not self._current_file:
            return []
        return [
            self._items[iid]
            for iid in self._files.get(self._current_file, [])
            if self._items[iid].is_event()
        ]

    def get_notes(self) -> list[str]:
        return list(self._notes)

    def get_note_contents(self, filename: str) -> list[NoteContent]:
        return self._note_contents.get(filename, [])

    def get_file_content(self, filename: str) -> list[Item]:
        return [self._items[iid] for iid in self._files.get(filename, [])]

    def add_note_file(self, filename: str):
        filename = self.normalize_note_path(filename, default_dir="")
        if filename not in self._notes:
            self._notes.append(filename)
        if filename not in self._files:
            self._files[filename] = []

    def remove_note_file(self, filename: str):
        try:
            filename = self.normalize_note_path(filename, default_dir="")
        except ValueError:
            filename = str(filename)
        if filename in self._notes:
            self._notes.remove(filename)
        self._files.pop(filename, None)
        self._note_contents.pop(filename, None)
        if self._current_file == filename:
            self._current_file = None

    # ─── Disk Save ────────────────────────────────────────────────────────────

    def _ensure_dir(self, subdir: str) -> Path:
        target = ACTIVE_FOLDER / subdir
        target.mkdir(parents=True, exist_ok=True)
        return target

    def save_note_to_disk(self, content: str, subdir: str, filename: str) -> Path:
        target_dir = self._ensure_dir(subdir)
        filepath = target_dir / filename
        filepath.write_text(content, encoding="utf-8")
        self.add_note_file(str(Path(subdir) / filename))
        return filepath

    def append_line_to_current_file(self, line: str, subdir: str = "journals") -> Optional[Path]:
        if not self._current_file:
            return None
        filepath = self.get_active_folder() / self._current_file
        filepath.parent.mkdir(parents=True, exist_ok=True)
        existing = filepath.read_text(encoding="utf-8") if filepath.exists() else ""
        separator = "" if existing.endswith("\n") or not existing else "\n"
        filepath.write_text(f"{existing}{separator}{line}\n", encoding="utf-8")
        self.add_note_file(str(filepath.relative_to(self.get_active_folder())))
        return filepath

    def get_active_folder(self) -> Path:
        return ACTIVE_FOLDER


store = Store()
