from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import logging
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from src.api.routes import router
from src.ingestion.db import init_db
from src.services.notes_service import sync_workspace_files

log = logging.getLogger(__name__)


async def _start_background_workers() -> list[asyncio.Task]:
    from src.core.watchdog import start_watchdog
    from src.ingestion.sync_worker import sync_worker
    from src.ingestion.worker import ingestion_worker
    from src.services.notifications_service import notification_worker

    async def _parser_runner() -> None:
        from src.ingestion.parser import parser_worker

        await parser_worker()

    async def _preload_runner() -> None:
        try:
            loop = asyncio.get_running_loop()

            def _blocking() -> None:
                import asyncio as _asyncio
                from src.rag import _preload_vector_db

                _asyncio.run(_preload_vector_db())

            await loop.run_in_executor(None, _blocking)
            log.info("Vector DB preload complete.")
        except Exception:
            log.exception("Vector DB preload failed — RAG will initialize lazily.")

    return [
        asyncio.create_task(start_watchdog(), name="api-watchdog"),
        asyncio.create_task(ingestion_worker(), name="api-ingestion"),
        asyncio.create_task(sync_worker(), name="api-todoist-sync"),
        asyncio.create_task(notification_worker(), name="api-notifications"),
        asyncio.create_task(_parser_runner(), name="api-parser"),
        asyncio.create_task(_preload_runner(), name="api-preload"),
    ]


def create_app(*, enable_workers: bool = True) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        await init_db()
        try:
            indexed = await sync_workspace_files(schedule_embeddings=False)
            if indexed:
                log.info("Indexed %d existing workspace markdown files", indexed)
        except Exception:
            log.exception("Initial workspace sync scan failed")

        tasks: list[asyncio.Task] = []
        if enable_workers:
            tasks = await _start_background_workers()

        try:
            yield
        finally:
            for task in tasks:
                task.cancel()
            for task in tasks:
                try:
                    await task
                except asyncio.CancelledError:
                    pass
                except Exception as exc:
                    log.error("Error stopping %s: %s", task.get_name(), exc)

    app = FastAPI(
        title="LARPer Companion API",
        version="0.1.0",
        description="Local-first REST & sync API for LARPer Mobile over Tailscale Serve.",
        lifespan=lifespan,
    )

    # Tailscale-private API; CORS kept permissive for local Expo web/dev tooling
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(router)
    return app


app = create_app(enable_workers=True)
