from __future__ import annotations

import argparse
import uvicorn

from config import settings
from src.api.app import create_app


def main() -> None:
    parser = argparse.ArgumentParser(description="Run LARPer companion FastAPI server")
    parser.add_argument("--host", default=settings.API_HOST, help="Bind host (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=settings.API_PORT, help="Bind port (default 8765)")
    parser.add_argument("--no-workers", action="store_true", help="Disable background watchdog/parser workers")
    args = parser.parse_args()

    fastapi_app = create_app(enable_workers=not args.no_workers)
    uvicorn.run(fastapi_app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
