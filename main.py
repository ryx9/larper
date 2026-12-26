import asyncio
import logging
import sys
import threading
from pathlib import Path

# ---------------------------------------------------------------------------
# sys.path patch — must happen before any src.* imports
# ---------------------------------------------------------------------------
tui_path = Path(__file__).parent / "src" / "TUI"
if str(tui_path) not in sys.path:
    sys.path.insert(0, str(tui_path))

# NOTE: Keep module top-level strictly limited to Python stdlib imports so that:
#   1. `python main.py` hands off to `larper-tui` in ~15 ms instead of importing
#      Textual + Pydantic + Watchdog + aiosqlite first (~3.1 s).
#   2. `src/TUI/bridge.py` importing helpers from `main` never drags in Textual.

logger = logging.getLogger(__name__)


async def run_in_daemon_thread(fn, *args):
    """Run a blocking callable in a daemon thread so process exit never stalls."""
    loop = asyncio.get_running_loop()
    fut = loop.create_future()

    def _worker() -> None:
        try:
            res = fn(*args)
        except BaseException as exc:
            if not loop.is_closed():
                loop.call_soon_threadsafe(
                    lambda: fut.done() or fut.set_exception(exc)
                )
        else:
            if not loop.is_closed():
                loop.call_soon_threadsafe(
                    lambda: fut.done() or fut.set_result(res)
                )

    threading.Thread(target=_worker, daemon=True).start()
    return await fut


# ---------------------------------------------------------------------------
# Background bootstrap helpers
# ---------------------------------------------------------------------------

async def _start_parser_worker() -> None:
    """Import-then-run wrapper so sentence-transformers loads off the critical path."""
    from src.ingestion.parser import parser_worker  # deferred heavy import
    await parser_worker()


async def _start_preload() -> None:
    """
    Warm up the embedding model, flat FAISS index, and hierarchical FAISS indexes
    in a daemon thread so the first view renders immediately and shutdown never blocks.
    """
    try:
        from src.rag.vector_db import preload_all_rag_sync

        await run_in_daemon_thread(preload_all_rag_sync)
        logger.info("Vector DB & embedding model preload complete.")
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.exception("Vector DB preload failed — RAG will initialise lazily on first use.")


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------

def _build_api_server(host: str, port: int):
    """Import FastAPI/uvicorn and construct Server off the event loop."""
    import uvicorn
    from src.api.app import create_app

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
    return server


async def _start_api_server(host: str, port: int) -> None:
    """Run FastAPI/uvicorn alongside the TUI without starting duplicate workers."""
    import socket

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

    server = await run_in_daemon_thread(_build_api_server, host, port)
    try:
        await server.serve()
    except SystemExit as exc:
        logger.warning("Embedded companion API exited early (code=%s)", exc.code)


async def async_main(*, with_api: bool | None = None) -> None:
    from config import settings
    from src.core.watchdog import start_watchdog
    from src.ingestion.db import init_db
    from src.ingestion.sync_worker import sync_worker
    from src.ingestion.worker import ingestion_worker
    from src.services.notifications_service import notification_worker
    from src.TUI.app import DevWorkspaceApp

    # ------------------------------------------------------------------
    # 1. Run DB schema init concurrently while launching the UI;
    #    workers/API wait on init_task before touching SQLite.
    # ------------------------------------------------------------------
    init_task = asyncio.create_task(init_db(), name="init-db")

    async def _after_db(coro_fn, *args):
        await init_task
        await coro_fn(*args)

    # ------------------------------------------------------------------
    # 2. Background workers (lightweight + heavy NLP warmup off critical path)
    # ------------------------------------------------------------------
    watchdog_task = asyncio.create_task(start_watchdog(), name="watchdog")
    ingestion_task = asyncio.create_task(_after_db(ingestion_worker), name="ingestion")
    sync_task = asyncio.create_task(_after_db(sync_worker), name="todoist-sync")
    notify_task = asyncio.create_task(_after_db(notification_worker), name="notifications")
    parser_task = asyncio.create_task(_after_db(_start_parser_worker), name="parser")
    preload_task = asyncio.create_task(_start_preload(), name="preload")

    bg_tasks = [init_task, watchdog_task, ingestion_task, sync_task, notify_task, parser_task, preload_task]
    enable_api = with_api if with_api is not None else getattr(settings, "API_ENABLED", True)
    if enable_api:
        bg_tasks.append(
            asyncio.create_task(
                _after_db(_start_api_server, settings.API_HOST, settings.API_PORT),
                name="companion-api",
            )
        )

    # ------------------------------------------------------------------
    # 3. Legacy Textual TUI — launches immediately; NLP warms up in background.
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
