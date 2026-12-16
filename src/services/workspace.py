from __future__ import annotations

from pathlib import Path
import re

from config import settings


def get_active_folder() -> Path:
    """Resolve the active workspace root dynamically from settings."""
    return Path(settings.ACTIVE_FOLDER).resolve()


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
        return resolved

    rel = path if path.suffix.lower() == ".md" else path.with_suffix(".md")
    direct = (base / rel).resolve()
    if direct.exists():
        return direct

    candidates: list[Path] = []
    for fp in base.rglob(rel.name):
        if not fp.is_file() or fp.suffix.lower() != ".md":
            continue
        try:
            rel_parts = fp.relative_to(base).parts
        except ValueError:
            continue
        if any(part.startswith(".") for part in rel_parts):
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
        for fp in root.rglob("*.md"):
            try:
                rel_parts = fp.relative_to(base).parts
            except ValueError:
                continue
            if any(part.startswith(".") for part in rel_parts):
                continue
            if fp.is_file():
                try:
                    files.append((fp.stat().st_mtime, fp))
                except OSError:
                    continue
    files.sort(key=lambda item: item[0], reverse=True)
    return [fp for _, fp in files]
