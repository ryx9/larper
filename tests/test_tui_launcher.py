import subprocess
from pathlib import Path

import pytest

import main as launcher


def test_find_rust_tui_binary_prefers_release_over_debug(tmp_path: Path):
    debug_bin = tmp_path / "tui" / "target" / "debug" / "larper-tui"
    release_bin = tmp_path / "tui" / "target" / "release" / "larper-tui"
    debug_bin.parent.mkdir(parents=True)
    debug_bin.write_text("", encoding="utf-8")

    assert launcher.find_rust_tui_binary(tmp_path) == debug_bin

    release_bin.parent.mkdir(parents=True)
    release_bin.write_text("", encoding="utf-8")
    assert launcher.find_rust_tui_binary(tmp_path) == release_bin


def test_should_use_textual_and_filter_args():
    assert not launcher.should_use_textual([])
    assert not launcher.should_use_textual(["--no-api"])
    assert launcher.should_use_textual(["--textual"])
    assert launcher.should_use_textual(["--legacy-textual", "--no-api"])
    assert launcher.filter_rust_cli_args(["--no-api", "--textual", "--with-api"]) == [
        "--no-api",
        "--with-api",
    ]


def test_main_invokes_rust_binary_when_present(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    bin_path = tmp_path / "tui" / "target" / "release" / "larper-tui"
    bin_path.parent.mkdir(parents=True)
    bin_path.write_text("", encoding="utf-8")

    seen: list[list[str]] = []

    def fake_run(cmd, cwd=None, check=False):
        seen.append(list(cmd))
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(launcher, "find_rust_tui_binary", lambda _root=None: bin_path)
    monkeypatch.setattr(subprocess, "run", fake_run)
    monkeypatch.setattr("sys.argv", ["main.py", "--no-api"])

    with pytest.raises(SystemExit) as exc:
        launcher.main()
    assert exc.value.code == 0
    assert seen == [[str(bin_path), "--no-api"]]


def test_main_module_imports_no_heavy_dependencies():
    import sys

    code = (
        "import sys, main; "
        "heavy = [m for m in ('textual', 'google.genai', 'sentence_transformers', 'faiss', 'fastapi', 'uvicorn', 'pydantic_settings') if m in sys.modules]; "
        "assert not heavy, f'unexpected heavy imports: {heavy}'"
    )
    proc = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(Path(launcher.__file__).resolve().parent),
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr or proc.stdout
