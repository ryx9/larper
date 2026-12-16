from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import hmac
import json
import secrets
import shutil
import socket
import subprocess
from typing import Any
from urllib.parse import urlencode

import qrcode

from config import settings
from src.ingestion.db.connection import get_connection


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def _configured_env_token() -> str:
    return (getattr(settings, "LARPER_API_TOKEN", "") or "").strip()


async def create_api_token(name: str = "Android Companion") -> dict[str, Any]:
    clean_name = name.strip() or "Android Companion"
    raw_token = f"larp_{secrets.token_urlsafe(32)}"
    prefix = raw_token[:12]
    token_hash = hash_token(raw_token)
    now = _utc_now()

    async with get_connection() as conn:
        cursor = await conn.execute(
            """
            INSERT INTO api_tokens (name, token_prefix, token_hash, created_at)
            VALUES (?, ?, ?, ?)
            """,
            (clean_name, prefix, token_hash, now),
        )
        token_id = int(cursor.lastrowid)
        await conn.commit()

    return {
        "id": token_id,
        "name": clean_name,
        "token_prefix": prefix,
        "created_at": now,
        "last_used_at": None,
        "revoked_at": None,
        "is_active": True,
        "token": raw_token,
    }


async def list_api_tokens() -> list[dict[str, Any]]:
    async with get_connection() as conn:
        cursor = await conn.execute(
            """
            SELECT id, name, token_prefix, created_at, last_used_at, revoked_at
            FROM api_tokens
            ORDER BY id DESC
            """
        )
        rows = await cursor.fetchall()

    return [
        {
            "id": int(r["id"]),
            "name": r["name"],
            "token_prefix": r["token_prefix"],
            "created_at": r["created_at"],
            "last_used_at": r["last_used_at"],
            "revoked_at": r["revoked_at"],
            "is_active": r["revoked_at"] is None,
        }
        for r in rows
    ]


async def revoke_api_token(token_id: int) -> bool:
    now = _utc_now()
    async with get_connection() as conn:
        cursor = await conn.execute(
            """
            UPDATE api_tokens
            SET revoked_at = ?
            WHERE id = ? AND revoked_at IS NULL
            """,
            (now, token_id),
        )
        await conn.commit()
        return cursor.rowcount > 0


async def revoke_tokens_by_name(name: str) -> int:
    now = _utc_now()
    async with get_connection() as conn:
        cursor = await conn.execute(
            """
            UPDATE api_tokens
            SET revoked_at = ?
            WHERE LOWER(name) = LOWER(?) AND revoked_at IS NULL
            """,
            (now, name.strip()),
        )
        await conn.commit()
        return int(cursor.rowcount)


async def has_any_active_token() -> bool:
    if _configured_env_token():
        return True
    try:
        async with get_connection() as conn:
            cursor = await conn.execute(
                "SELECT 1 FROM api_tokens WHERE revoked_at IS NULL LIMIT 1"
            )
            row = await cursor.fetchone()
            return row is not None
    except Exception:
        return False


async def verify_api_token(raw_token: str) -> dict[str, Any] | None:
    candidate = raw_token.strip()
    if not candidate:
        return None

    env_tok = _configured_env_token()
    if env_tok and hmac.compare_digest(candidate, env_tok):
        return {"id": 0, "name": "env:LARPER_API_TOKEN", "token_prefix": env_tok[:8]}

    digest = hash_token(candidate)
    now = _utc_now()
    async with get_connection() as conn:
        cursor = await conn.execute(
            """
            SELECT id, name, token_prefix, created_at
            FROM api_tokens
            WHERE token_hash = ? AND revoked_at IS NULL
            LIMIT 1
            """,
            (digest,),
        )
        row = await cursor.fetchone()
        if not row:
            return None
        await conn.execute(
            "UPDATE api_tokens SET last_used_at = ? WHERE id = ?",
            (now, row["id"]),
        )
        await conn.commit()
        return {
            "id": int(row["id"]),
            "name": row["name"],
            "token_prefix": row["token_prefix"],
            "created_at": row["created_at"],
            "last_used_at": now,
        }


def detect_tailscale_serve_url(api_port: int = 8765, https_port: int = 8443) -> str:
    """Detect the laptop's Tailscale Serve HTTPS URL, preferring the port targeting api_port."""
    if not shutil.which("tailscale"):
        return f"https://{socket.gethostname()}.ts.net:{https_port}"

    dns_name = ""
    try:
        proc = subprocess.run(
            ["tailscale", "status", "--json"],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            data = json.loads(proc.stdout)
            dns_name = ((data.get("Self") or {}).get("DNSName") or "").rstrip(".")
    except Exception:
        pass

    try:
        proc = subprocess.run(
            ["tailscale", "serve", "status", "--json"],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            serve_cfg = json.loads(proc.stdout)
            web = serve_cfg.get("Web") or {}
            target_hint = f":{api_port}"
            for host_port, cfg in web.items():
                handlers = (cfg or {}).get("Handlers") or {}
                for h in handlers.values():
                    proxy = str((h or {}).get("Proxy") or "")
                    if target_hint in proxy:
                        host, _, port = host_port.partition(":")
                        if port and port != "443":
                            return f"https://{host}:{port}"
                        return f"https://{host}"
    except Exception:
        pass

    if dns_name:
        return f"https://{dns_name}:{https_port}"
    return f"https://{socket.gethostname()}.ts.net:{https_port}"


def build_pairing_uri(
    server_url: str,
    token: str,
    *,
    host_name: str | None = None,
) -> str:
    clean_url = server_url.strip().rstrip("/")
    label = host_name or socket.gethostname()
    query = urlencode({"url": clean_url, "token": token, "name": label})
    return f"larper://pair?{query}"


def render_terminal_qr(payload: str) -> str:
    """Render a compact terminal-friendly UTF-8 half-block QR code."""
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=1,
        border=1,
    )
    qr.add_data(payload)
    qr.make(fit=True)
    matrix = qr.get_matrix()
    rows = len(matrix)
    cols = len(matrix[0]) if rows else 0

    lines: list[str] = []
    # Inverted modules (light background on dark terminal -> white = False? Actually standard scanners
    # read dark modules on light paper, or inverted if contrast is crisp. White quiet zone = True in half-block).
    # Using light quiet zone (░/█ inverted so dark module = ' ' and light background = '█' or standard):
    # Wait: dark terminal has black background, so painting light quiet zone with '█' for light (False) and ' ' for dark (True)
    # gives crisp dark-on-white modules for phone cameras!
    for r in range(0, rows, 2):
        row_chars: list[str] = []
        top_row = matrix[r]
        bot_row = matrix[r + 1] if r + 1 < rows else [False] * cols
        for c in range(cols):
            top_dark = bool(top_row[c])
            bot_dark = bool(bot_row[c])
            if top_dark and bot_dark:
                row_chars.append(" ")
            elif not top_dark and not bot_dark:
                row_chars.append("█")
            elif top_dark and not bot_dark:
                row_chars.append("▄")
            else:
                row_chars.append("▀")
        lines.append("".join(row_chars))
    return "\n".join(lines)
