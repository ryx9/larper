#!/usr/bin/env bash
set -euo pipefail

API_PORT="${LARPER_API_PORT:-8765}"
HTTPS_PORT="${LARPER_TAILSCALE_HTTPS_PORT:-8443}"

if ! command -v tailscale >/dev/null 2>&1; then
  echo "Error: tailscale CLI not found in PATH." >&2
  exit 1
fi

DNS_NAME="$(tailscale status --json | python3 -c 'import json,sys; d=json.load(sys.stdin); print((d.get("Self") or {}).get("DNSName","").rstrip("."))')"
if [[ -z "${DNS_NAME}" ]]; then
  echo "Error: Could not determine Tailscale MagicDNS hostname. Is Tailscale connected?" >&2
  exit 1
fi

echo "Configuring private Tailscale Serve on https://${DNS_NAME}:${HTTPS_PORT} -> http://127.0.0.1:${API_PORT}"
tailscale serve --bg --https="${HTTPS_PORT}" "http://127.0.0.1:${API_PORT}"

echo ""
echo "Active Tailscale Serve rules:"
tailscale serve status

echo ""
echo "Paste this URL into LARPer Mobile -> Settings -> Tailscale Serve HTTPS URL:"
echo "  https://${DNS_NAME}:${HTTPS_PORT}"
