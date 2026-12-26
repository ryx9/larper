from __future__ import annotations

import argparse
import asyncio
import uvicorn

from config import settings
from src.api.app import create_app
from src.ingestion.db.schema import init_db
from src.services import auth_service


def _print_pairing_banner(server_url: str, token: str, device_name: str) -> None:
    uri = auth_service.build_pairing_uri(server_url, token)
    print("\n" + "=" * 64)
    print(f"LARPer Mobile Pairing — {device_name}")
    print("=" * 64)
    print(f"Tailscale URL : {server_url}")
    print(f"API Token     : {token}")
    print(f"Pairing URI   : {uri}")
    print("\nScan this QR code in LARPer Mobile -> Settings -> Scan Pairing QR:\n")
    print(auth_service.render_terminal_qr(uri))
    print("=" * 64 + "\n")


async def _handle_cli_actions(args: argparse.Namespace) -> bool:
    await init_db()
    serve_url = args.public_url or auth_service.detect_tailscale_serve_url(
        api_port=args.port
    )

    if args.check_notifications:
        from src.services import notifications_service

        sent = await notifications_service.check_and_notify_due_tasks(force_enabled=True)
        print(f"Sent {len(sent)} due-task notification(s).")
        for item in sent:
            print(f"  - [{item.kind}] {item.title}: {item.body.splitlines()[0]}")
        return True

    if args.tokens:
        tokens = await auth_service.list_api_tokens()
        env_set = bool((getattr(settings, "LARPER_API_TOKEN", "") or "").strip())
        if env_set:
            print("Env token: LARPER_API_TOKEN is set in environment/.env")
        if not tokens:
            print("No database device tokens created yet. Run with --pair to mint one.")
        else:
            for tok in tokens:
                status = "ACTIVE" if tok["is_active"] else f"REVOKED ({tok['revoked_at']})"
                last_used = tok["last_used_at"] or "never"
                print(
                    f"[{tok['id']}] {tok['name']} ({tok['token_prefix']}...) "
                    f"status={status} last_used={last_used}"
                )
        return True

    if args.revoke is not None:
        ok = await auth_service.revoke_api_token(args.revoke)
        print(f"Token {args.revoke} revoked." if ok else f"Token {args.revoke} not found or already revoked.")
        return True

    if args.rotate:
        revoked = await auth_service.revoke_tokens_by_name(args.device)
        created = await auth_service.create_api_token(args.device)
        print(f"Revoked {revoked} previous token(s) for '{args.device}'.")
        _print_pairing_banner(serve_url, created["token"], created["name"])
        return not args.serve

    if args.pair:
        created = await auth_service.create_api_token(args.device)
        _print_pairing_banner(serve_url, created["token"], created["name"])
        return not args.serve

    # Auto-create initial token on first server launch if no token exists yet
    if not await auth_service.has_any_active_token():
        created = await auth_service.create_api_token(args.device)
        _print_pairing_banner(serve_url, created["token"], created["name"])
    else:
        print(
            f"LARPer API authentication enabled (Serve URL hint: {serve_url}). "
            "Run `python api_server.py --pair` to generate a new QR code."
        )
    return False


def main() -> None:
    parser = argparse.ArgumentParser(description="Run LARPer companion FastAPI server")
    parser.add_argument("--host", default=settings.API_HOST, help="Bind host (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=settings.API_PORT, help="Bind port (default 8765)")
    parser.add_argument("--no-workers", action="store_true", help="Disable background watchdog/parser workers")
    parser.add_argument("--pair", action="store_true", help="Mint a device token and print terminal pairing QR")
    parser.add_argument("--rotate", action="store_true", help="Revoke old tokens for --device and print a fresh QR")
    parser.add_argument("--serve", action="store_true", help="Keep running the API server after --pair or --rotate")
    parser.add_argument("--tokens", action="store_true", help="List paired device tokens and exit")
    parser.add_argument("--revoke", type=int, default=None, help="Revoke a paired device token by ID and exit")
    parser.add_argument("--device", default="Android Companion", help="Device label for --pair / --rotate")
    parser.add_argument("--public-url", default="", help="Override Tailscale HTTPS URL embedded in pairing QR")
    parser.add_argument("--check-notifications", action="store_true", help="Check due tasks once, send desktop notifications, and exit")
    args = parser.parse_args()

    should_exit = asyncio.run(_handle_cli_actions(args))
    if should_exit:
        return

    fastapi_app = create_app(enable_workers=not args.no_workers)
    uvicorn.run(fastapi_app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
