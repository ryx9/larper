# Security Policy

## Scope

LARPer handles local personal notes, SQLite metadata, optional Todoist API tokens, LLM keys, and a Tailscale-scoped FastAPI companion server (`api_server.py`) with SHA-256 hashed bearer tokens.

## Reporting a Vulnerability

If you discover a security issue (for example: authentication bypass in `src/api/auth.py`, path traversal outside `ACTIVE_FOLDER`, token leakage, or command injection):

- **Please do not open a public GitHub issue with exploit details.**
- Report privately via GitHub Security Advisories (`https://github.com/ryx9/larper/security/advisories/new`) or email `rizzwanabdullah@gmail.com`.

Include steps to reproduce, affected files/versions, and potential impact. Maintainers will acknowledge receipt promptly and coordinate a fix before public disclosure.

## Hardening Notes for Users

- Use private **Tailscale Serve** (`./scripts/start_tailscale_serve.sh`), never public `tailscale funnel`.
- Keep `API_HOST=127.0.0.1` unless intentionally binding a private interface.
- Revoke lost mobile devices immediately with `uv run python api_server.py --revoke <id>`.
