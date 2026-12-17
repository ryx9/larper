from src.TUI.state.store import store


def test_normalize_journal_aliases():
    assert store.normalize_note_path("journals/2026-08-06", default_dir="pages") == "journals/2026-08-06.md"
    assert store.normalize_note_path("journal/2026-08-06", default_dir="pages") == "journals/2026-08-06.md"
    assert store.normalize_note_path("pages/journal/2026-08-06", default_dir="pages") == "journals/2026-08-06.md"
    assert store.normalize_note_path("pages/journals/2026-08-06", default_dir="pages") == "journals/2026-08-06.md"
    assert store.normalize_note_path("2026-08-06", default_dir="pages") == "pages/2026-08-06.md"
    assert store.normalize_note_path("pages/2026-08-06", default_dir="pages") == "pages/2026-08-06.md"


def test_workspace_excludes_repo_docs_and_non_vault_dirs(tmp_path):
    from src.services.workspace import (
        find_note_path,
        is_vault_note_path,
        iter_vault_markdown_files,
    )

    (tmp_path / "pages").mkdir()
    (tmp_path / "journals").mkdir()
    (tmp_path / "docs").mkdir()
    (tmp_path / "tui").mkdir()
    (tmp_path / "scripts").mkdir()
    (tmp_path / "mobile" / "node_modules" / "pkg").mkdir(parents=True)
    (tmp_path / ".github").mkdir()
    (tmp_path / "custom_repo_dir").mkdir()

    (tmp_path / "pages" / "arch.md").write_text("# Arch", encoding="utf-8")
    (tmp_path / "journals" / "2026-12-17.md").write_text("# Today", encoding="utf-8")
    (tmp_path / "README.md").write_text("# Repo", encoding="utf-8")
    (tmp_path / "CONTRIBUTING.md").write_text("# Contributing", encoding="utf-8")
    (tmp_path / "CODE_OF_CONDUCT.md").write_text("# CoC", encoding="utf-8")
    (tmp_path / "SECURITY.md").write_text("# Security", encoding="utf-8")
    (tmp_path / "docs" / "TUI.md").write_text("# TUI Docs", encoding="utf-8")
    (tmp_path / "tui" / "README.md").write_text("# Rust TUI", encoding="utf-8")
    (tmp_path / "scripts" / "guide.md").write_text("# Script", encoding="utf-8")
    (tmp_path / "mobile" / "node_modules" / "pkg" / "index.md").write_text("# Pkg", encoding="utf-8")
    (tmp_path / ".github" / "PULL_REQUEST_TEMPLATE.md").write_text("# PR", encoding="utf-8")
    (tmp_path / "custom_repo_dir" / "notes.md").write_text("# Repo Dir", encoding="utf-8")

    found = sorted(p.relative_to(tmp_path).as_posix() for p in iter_vault_markdown_files(tmp_path))
    assert found == ["journals/2026-12-17.md", "pages/arch.md"]

    assert not is_vault_note_path(tmp_path / "CONTRIBUTING.md", active_folder=tmp_path)
    assert not is_vault_note_path(tmp_path / "docs" / "TUI.md", active_folder=tmp_path)
    assert is_vault_note_path(tmp_path / "pages" / "arch.md", active_folder=tmp_path)

    # Resolving "CONTRIBUTING" or "README" should map into pages/, never the repo root doc.
    assert find_note_path("CONTRIBUTING", active_folder=tmp_path) == tmp_path / "pages" / "CONTRIBUTING.md"
    assert find_note_path("README.md", active_folder=tmp_path) == tmp_path / "pages" / "README.md"
    assert find_note_path("arch", active_folder=tmp_path) == tmp_path / "pages" / "arch.md"

