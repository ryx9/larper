import asyncio
import logging
import sys
from pathlib import Path

# ---------------------------------------------------------------------------
# sys.path patch — must happen before any src.* imports
# ---------------------------------------------------------------------------
tui_path = Path(__file__).parent / "src" / "TUI"
if str(tui_path) not in sys.path:
    sys.path.insert(0, str(tui_path))

# ---------------------------------------------------------------------------
# Lightweight imports only — heavy NLP/ML libs are deferred to background tasks
# ---------------------------------------------------------------------------
from src.ingestion.db import init_db          # pure aiosqlite, fast
from src.core.watchdog import start_watchdog  # watchdog observer, fast
from src.ingestion.worker import ingestion_worker
from src.ingestion.sync_worker import sync_worker
from src.TUI.app import DevWorkspaceApp

# NOTE: parser_worker and _preload_vector_db are intentionally NOT imported at
# the top level. Both drag in sentence-transformers + faiss which spend ~1-2 s
# at import time even before any model weights load. We import them inside
# background coroutines so that cost is paid off the critical path.

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Background bootstrap helpers
# ---------------------------------------------------------------------------

async def _start_parser_worker() -> None:
    """Import-then-run wrapper so sentence-transformers loads off the critical path."""
    from src.ingestion.parser import parser_worker  # deferred heavy import
    await parser_worker()


async def _start_preload() -> None:
    """
    Warm up the embedding model and FAISS index entirely off the event loop.
    SentenceTransformer.encode() is pure CPU — running it in an executor
    prevents it from blocking the TUI's asyncio event loop.
    """
    loop = asyncio.get_running_loop()
    try:
        # run_in_executor offloads to a ThreadPoolExecutor thread, freeing the
        # event loop to keep the TUI responsive while weights load.
        await loop.run_in_executor(None, _blocking_preload)
        logger.info("Vector DB preload complete.")
    except Exception:
        logger.exception("Vector DB preload failed — RAG will initialise lazily on first use.")


def _blocking_preload() -> None:
    """Pure-blocking model + index warm-up (runs in executor thread)."""
    from src.rag import _preload_vector_db  # deferred heavy import
    import asyncio as _asyncio
    # _preload_vector_db is itself async (calls run_in_executor internally),
    # so we spin up a fresh event loop inside this executor thread.
    _asyncio.run(_preload_vector_db())


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------

async def _start_api_server(host: str, port: int) -> None:
    """Run FastAPI/uvicorn alongside the TUI without starting duplicate workers."""
    import socket
    import uvicorn
    from src.api.app import create_app

    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind((host, port))
    except OSError as exc:
        logger.warning(
            "Companion API port %s:%d is already in use (%s); skipping embedded API server.",
            host,
            port,
            exc,
        )
        return
    finally:
        probe.close()

    api_app = create_app(enable_workers=False)
    config = uvicorn.Config(
        api_app,
        host=host,
        port=port,
        log_level="info",
        access_log=True,
        log_config=None,
    )
    server = uvicorn.Server(config)
    server.install_signal_handlers = lambda: None
    try:
        await server.serve()
    except SystemExit as exc:
        logger.warning("Embedded companion API exited early (code=%s)", exc.code)


async def async_main(*, with_api: bool | None = None) -> None:
    from config import settings

    # ------------------------------------------------------------------
    # 1. DB init — fast (just CREATE TABLE IF NOT EXISTS + indices).
    #    Keep this before the TUI so workers have a schema to write to,
    #    but it completes in <50 ms on a warm FS so startup is not blocked.
    # ------------------------------------------------------------------
    await init_db()

    # ------------------------------------------------------------------
    # 2. Lightweight workers — start immediately, no heavy imports needed.
    # ------------------------------------------------------------------
    watchdog_task  = asyncio.create_task(start_watchdog(),   name="watchdog")
    ingestion_task = asyncio.create_task(ingestion_worker(), name="ingestion")  # event_queue → processor → parser_queue
    sync_task = asyncio.create_task(sync_worker(), name="todoist-sync")
    # ------------------------------------------------------------------
    # 3. Heavy NLP workers — started as tasks so their deferred imports
    #    and model loading happen concurrently with the TUI rendering,
    #    not before it. The parser_queue will buffer events until
    #    parser_worker is ready to consume them.
    # ------------------------------------------------------------------
    parser_task  = asyncio.create_task(_start_parser_worker(), name="parser")
    preload_task = asyncio.create_task(_start_preload(),        name="preload")

    bg_tasks = [watchdog_task, ingestion_task, sync_task, parser_task, preload_task]
    enable_api = with_api if with_api is not None else getattr(settings, "API_ENABLED", True)
    if enable_api:
        bg_tasks.append(
            asyncio.create_task(
                _start_api_server(settings.API_HOST, settings.API_PORT),
                name="companion-api",
            )
        )

    # ------------------------------------------------------------------
    # 4. TUI — launches immediately; NLP warms up in the background.
    # ------------------------------------------------------------------
    app = DevWorkspaceApp(ansi_color=True)

    try:
        await app.run_async()
    finally:
        for task in bg_tasks:
            task.cancel()

        for task in bg_tasks:
            try:
                await task
            except asyncio.CancelledError:
                pass
            except Exception as exc:
                logger.error("Error shutting down task %s: %s", task.get_name(), exc)


def find_rust_tui_binary(project_root: Path | None = None) -> Path | None:
    """Locate the compiled Rust TUI binary (release preferred, then debug)."""
    root = project_root or Path(__file__).resolve().parent
    candidates = [
        root / "tui" / "target" / "release" / "larper-tui",
        root / "tui" / "target" / "debug" / "larper-tui",
    ]
    for path in candidates:
        if path.is_file():
            return path
    return None


def should_use_textual(argv: list[str]) -> bool:
    return "--textual" in argv or "--legacy-textual" in argv


def filter_rust_cli_args(argv: list[str]) -> list[str]:
    return [a for a in argv if a not in {"--textual", "--legacy-textual"}]


def _ensure_rust_tui_binary(project_root: Path) -> Path | None:
    existing = find_rust_tui_binary(project_root)
    if existing is not None:
        return existing
    import shutil
    import subprocess

    cargo = shutil.which("cargo")
    manifest = project_root / "tui" / "Cargo.toml"
    if not cargo or not manifest.is_file():
        return None
    res = subprocess.run(
        [cargo, "build", "--release", "--manifest-path", str(manifest)],
        cwd=str(project_root),
        check=False,
    )
    if res.returncode == 0:
        return find_rust_tui_binary(project_root)
    return None


def main() -> None:
    args = sys.argv[1:]
    if not should_use_textual(args):
        import subprocess

        root = Path(__file__).resolve().parent
        binary = _ensure_rust_tui_binary(root)
        if binary is not None:
            proc = subprocess.run(
                [str(binary), *filter_rust_cli_args(args)],
                cwd=str(root),
                check=False,
            )
            raise SystemExit(proc.returncode)
        logger.warning("Rust TUI binary unavailable; falling back to Textual TUI.")

    if "--no-api" in args:
        with_api: bool | None = False
    elif "--with-api" in args:
        with_api = True
    else:
        with_api = None
    asyncio.run(async_main(with_api=with_api))


if __name__ == "__main__":
    main()
