#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

API_PORT="${LARPER_API_PORT:-8765}"
HTTPS_PORT="${LARPER_TAILSCALE_HTTPS_PORT:-8443}"
DEVICE_NAME="${LARPER_PAIR_DEVICE:-Android Companion}"
SHOW_QR=1

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-qr)
      SHOW_QR=0
      shift
      ;;
    --device)
      DEVICE_NAME="${2:-Android Companion}"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      echo "Usage: $0 [--device \"My Android\"] [--no-qr]" >&2
      exit 1
      ;;
  esac
done

if ! command -v tailscale >/dev/null 2>&1; then
  echo "Error: tailscale CLI not found in PATH." >&2
  exit 1
fi

DNS_NAME="$(tailscale status --json | python3 -c 'import json,sys; d=json.load(sys.stdin); print((d.get("Self") or {}).get("DNSName","").rstrip("."))')"
if [[ -z "${DNS_NAME}" ]]; then
  echo "Error: Could not determine Tailscale MagicDNS hostname. Is Tailscale connected?" >&2
  exit 1
fi

SERVE_URL="https://${DNS_NAME}:${HTTPS_PORT}"
echo "Configuring private Tailscale Serve on ${SERVE_URL} -> http://127.0.0.1:${API_PORT}"
tailscale serve --bg --https="${HTTPS_PORT}" "http://127.0.0.1:${API_PORT}"

echo ""
echo "Active Tailscale Serve rules:"
tailscale serve status

if [[ "${SHOW_QR}" -eq 1 ]]; then
  echo ""
  if [[ -x "${REPO_ROOT}/.venv/bin/python" ]]; then
    "${REPO_ROOT}/.venv/bin/python" "${REPO_ROOT}/api_server.py" \
      --pair \
      --device "${DEVICE_NAME}" \
      --public-url "${SERVE_URL}"
  elif command -v uv >/dev/null 2>&1; then
    uv run --project "${REPO_ROOT}" python "${REPO_ROOT}/api_server.py" \
      --pair \
      --device "${DEVICE_NAME}" \
      --public-url "${SERVE_URL}"
  else
    python3 "${REPO_ROOT}/api_server.py" \
      --pair \
      --device "${DEVICE_NAME}" \
      --public-url "${SERVE_URL}"
  fi
else
  echo ""
  echo "Tailscale Serve HTTPS URL:"
  echo "  ${SERVE_URL}"
fi

echo "Start LARPer (if not already running):"
echo "  uv run main.py               # TUI + embedded companion API"
echo "  uv run python api_server.py  # headless companion API only"
