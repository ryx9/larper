# LARPer Mobile — Android & Tailscale Setup Guide

LARPer Mobile is an offline-first Android companion for LARPer. Your laptop remains the canonical source of truth for Markdown notes, SQLite metadata, FAISS/BM25 indexes, and RAG retrieval.

## 1. Laptop Backend Setup

1. Optional authentication token (recommended):
   Add a secret token to `.env` on your laptop:
   ```dotenv
   LARPER_API_TOKEN=replace-with-a-random-secret
   ```

2. Start the FastAPI companion server (runs alongside your existing workspace):
   ```bash
   uv run python api_server.py
   ```
   Or launch the Textual TUI with the API server embedded:
   ```bash
   uv run python main.py --with-api
   ```
   By default the server binds to `127.0.0.1:8765`.

## 2. Private HTTPS via Tailscale Serve (No Public Exposure)

Do **not** use `tailscale funnel`. Use `tailscale serve` so traffic stays strictly inside your tailnet over HTTPS.

Run the helper script (or run `tailscale serve` directly on port `8443` so any existing port `443` service stays untouched):

```bash
./scripts/start_tailscale_serve.sh
# Equivalent manual command:
# tailscale serve --bg --https=8443 http://127.0.0.1:8765
```

Check active mappings:
```bash
tailscale serve status
```

Your private endpoint URL will look like:
```text
https://<your-laptop>.<tailnet>.ts.net:8443
```

Verify from your Android browser or laptop:
```bash
curl https://<your-laptop>.<tailnet>.ts.net:8443/api/health
```

## 3. Running LARPer Mobile on Android

1. Install dependencies (if not already done):
   ```bash
   cd mobile
   npm install --legacy-peer-deps
   ```

2. Start Expo for Android:
   ```bash
   cd mobile
   npx expo start
   ```
   Scan the QR code in Expo Go on your Android device (or press `a` if connected over `adb` / Android emulator).

   > Note: Because `expo-sqlite` and `expo-secure-store` are included as Expo config plugins in `mobile/app.json`, you can use either Expo Go (SDK 58) or build a standalone Android APK / dev client via `npx expo run:android` or `eas build --platform android`.

3. Open **Settings** (gear icon on Home or tap the Connection pill) in LARPer Mobile:
   - Enter your Tailscale Serve URL: `https://<your-laptop>.<tailnet>.ts.net:8443`
   - Enter your `LARPER_API_TOKEN` (if configured in `.env`) — stored via `expo-secure-store`
   - Tap **Test**, then **Save & Sync**

## 4. Offline Outbox & Conflict Handling

- Notes and tasks are cached locally in `expo-sqlite` (`larper_mobile.db`).
- Creates, edits, completions, and deletions write immediately to local SQLite and append a UUID-keyed operation to `outbox_operations`.
- Failed syncs retry automatically with exponential backoff capped at 5 minutes (`2s -> 4s -> 8s ... -> 5m`), plus immediate sync on app foregrounding and connectivity restoration.
- If both laptop and Android modify the same note or task revision, LARPer preserves both and surfaces a **Keep Mine** / **Use Laptop** resolution prompt in Home and Settings.
