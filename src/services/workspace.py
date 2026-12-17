from __future__ import annotations

import os
from pathlib import Path
import re

from config import settings

ALWAYS_EXCLUDED_DIRS = frozenset(
    {
        "node_modules",
        "target",
        "dist",
        "build",
        "__pycache__",
        "venv",
        "vendor",
    }
)
ROOT_REPO_DIRS = frozenset(
    {
        "mobile",
        "tui",
        "src",
        "tests",
        "docs",
        "scripts",
        "vector_db",
        "assets",
        "examples",
        "screenshots",
    }
)
ROOT_REPO_DOCS = frozenset(
    {
        "readme.md",
        "contributing.md",
        "code_of_conduct.md",
        "security.md",
        "changelog.md",
        "license.md",
        "agents.md",
        "claude.md",
        "support.md",
        "authors.md",
    }
)


def get_active_folder() -> Path:
    """Resolve the active workspace root dynamically from settings."""
    return Path(settings.ACTIVE_FOLDER).resolve()


def _has_structured_vault(base: Path) -> bool:
    return (base / "pages").is_dir() or (base / "journals").is_dir()


def is_vault_note_path(
    path: str | Path,
    *,
    active_folder: Path | None = None,
) -> bool:
    """Return True if *path* belongs to the note vault rather than repo/build files."""
    base = (active_folder or get_active_folder()).resolve()
    try:
        rel = Path(path).resolve().relative_to(base)
    except (ValueError, OSError):
        return False

    if not rel.parts or rel.suffix.lower() != ".md":
        return False

    if any(
        part.startswith(".") or part.lower() in ALWAYS_EXCLUDED_DIRS
        for part in rel.parts
    ):
        return False

    if _has_structured_vault(base):
        return len(rel.parts) >= 2 and rel.parts[0].lower() in ("pages", "journals")

    if len(rel.parts) == 1 and rel.name.lower() in ROOT_REPO_DOCS:
        return False
    if len(rel.parts) >= 2 and rel.parts[0].lower() in ROOT_REPO_DIRS:
        return False
    return True


def iter_vault_markdown_files(active_folder: Path | None = None) -> list[Path]:
    """Yield markdown note files under active_folder, excluding repo docs and build dirs."""
    base = (active_folder or get_active_folder()).resolve()
    if not base.exists():
        return []

    roots = (
        [d for d in (base / "pages", base / "journals") if d.is_dir()]
        if _has_structured_vault(base)
        else [base]
    )
    found: list[Path] = []
    for scan_root in roots:
        for dirpath, dirnames, filenames in os.walk(scan_root):
            cur = Path(dirpath)
            dirnames[:] = [
                d
                for d in dirnames
                if not d.startswith(".")
                and d.lower() not in ALWAYS_EXCLUDED_DIRS
                and not (cur == base and d.lower() in ROOT_REPO_DIRS)
            ]
            for fname in filenames:
                if not fname.lower().endswith(".md") or fname.startswith("."):
                    continue
                if cur == base and fname.lower() in ROOT_REPO_DOCS:
                    continue
                fp = cur / fname
                if fp.is_file():
                    found.append(fp)
    return found


def normalize_note_path(
    filepath: str | Path,
    *,
    default_dir: str = "pages",
    active_folder: Path | None = None,
) -> str:
    """Return a safe, active-folder-relative markdown path."""
    raw = str(filepath).strip().strip("\"'")
    if not raw:
        raise ValueError("empty note path")

    base = (active_folder or get_active_folder()).resolve()
    path = Path(raw).expanduser()
    if path.is_absolute():
        try:
            rel = path.resolve().relative_to(base)
        except ValueError as exc:
            raise ValueError(f"note path is outside active folder: {path}") from exc
    else:
        rel = path

    if rel.suffix.lower() != ".md":
        rel = rel.with_suffix(".md")

    # Normalize journal directory aliases to canonical journals/ namespace.
    if rel.parts:
        first = rel.parts[0].lower()
        second = rel.parts[1].lower() if len(rel.parts) > 1 else ""
        if first == "journal":
            rel = Path("journals", *rel.parts[1:])
        elif first == "pages" and second in ("journal", "journals"):
            rel = Path("journals", *rel.parts[2:])

    if default_dir == "pages" and (
        len(rel.parts) == 1 or rel.parts[0] not in ("pages", "journals")
    ):
        rel = Path("pages") / rel
    elif len(rel.parts) == 1 and default_dir:
        rel = Path(default_dir) / rel

    if any(part in ("", ".", "..") for part in rel.parts):
        raise ValueError(f"invalid note path: {filepath}")

    return rel.as_posix()


def resolve_note_path(
    filepath: str | Path,
    *,
    default_dir: str = "pages",
    active_folder: Path | None = None,
) -> Path:
    base = (active_folder or get_active_folder()).resolve()
    return base / normalize_note_path(
        filepath, default_dir=default_dir, active_folder=base
    )


def find_note_path(
    reference: str | Path,
    *,
    active_folder: Path | None = None,
) -> Path:
    """Resolve a note reference to an existing path inside active_folder if possible."""
    raw = str(reference).strip().strip("\"'")
    if not raw:
        raise ValueError("empty note reference")

    base = (active_folder or get_active_folder()).resolve()
    path = Path(raw).expanduser()

    if path.is_absolute():
        resolved = path.resolve()
        try:
            resolved.relative_to(base)
        except ValueError:
            # Preserve TUI compatibility if caller passed an absolute path
            return resolved
        if is_vault_note_path(resolved, active_folder=base) or not resolved.exists():
            return resolved
        path = Path(resolved.name)

    rel = path if path.suffix.lower() == ".md" else path.with_suffix(".md")
    direct = (base / rel).resolve()
    if direct.exists() and is_vault_note_path(direct, active_folder=base):
        return direct

    candidates: list[Path] = []
    for fp in iter_vault_markdown_files(base):
        if fp.name != rel.name:
            continue
        if len(rel.parts) == 1 or fp.as_posix().endswith(rel.as_posix()):
            candidates.append(fp)

    if candidates:
        candidates.sort(
            key=lambda fp: (len(fp.relative_to(base).parts), str(fp))
        )
        return candidates[0]

    return base / normalize_note_path(rel, default_dir="pages", active_folder=base)


def display_path(file_path: str | Path, *, active_folder: Path | None = None) -> str:
    """Convert an absolute or relative path into a clean active-folder-relative POSIX path."""
    base = (active_folder or get_active_folder()).resolve()
    path = Path(str(file_path).strip("\"'"))
    try:
        return path.resolve().relative_to(base).as_posix()
    except (ValueError, OSError):
        return path.as_posix()


def slugify_title(title: str) -> str:
    slug = re.sub(r"[^\w\s-]", "", title.strip()).strip()
    slug = re.sub(r"[-\s]+", "-", slug)
    return slug or "untitled"


def iter_markdown_files(active_folder: Path | None = None) -> list[Path]:
    """List all non-hidden markdown files in pages/ and journals/ sorted by mtime desc."""
    base = (active_folder or get_active_folder()).resolve()
    files: list[tuple[float, Path]] = []
    if not base.exists():
        return []

    roots = [d for d in (base / "pages", base / "journals") if d.is_dir()]
    for root in roots:
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [
                d
                for d in dirnames
                if not d.startswith(".") and d.lower() not in ALWAYS_EXCLUDED_DIRS
            ]
            cur = Path(dirpath)
            for fname in filenames:
                if not fname.lower().endswith(".md") or fname.startswith("."):
                    continue
                fp = cur / fname
                if fp.is_file():
                    try:
                        files.append((fp.stat().st_mtime, fp))
                    except OSError:
                        continue
    files.sort(key=lambda item: item[0], reverse=True)
    return [fp for _, fp in files]
