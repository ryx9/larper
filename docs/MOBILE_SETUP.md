# LARPer Mobile — Android & Tailscale Setup Guide

LARPer Mobile is an offline-first Android companion for LARPer. Your laptop remains the canonical source of truth for Markdown notes, SQLite metadata, FAISS/BM25 indexes, and RAG retrieval.

## 1. Authentication (`LARPER_API_TOKEN` & Device Pairing)

Even inside your private Tailscale tailnet, LARPer protects your notes and tasks with a **Bearer API Token**:

- **Automatic Device Tokens (Recommended):**
  On first run (or whenever you pair a new phone), LARPer generates a random secret (`larp_...`), stores **only its SHA-256 hash** in SQLite (`api_tokens`), and displays a **pairing QR code** in your terminal:
  ```bash
  uv run python api_server.py --pair --device "My Android"
  ```
  Manage paired devices anytime from the CLI or inside the mobile app (**Settings → Paired Devices**):
  ```bash
  uv run python api_server.py --tokens          # List paired device tokens
  uv run python api_server.py --revoke <id>     # Revoke a lost device
  uv run python api_server.py --rotate          # Replace tokens for a device
  ```

- **Static Env Override (`LARPER_API_TOKEN`):**
  If you prefer a fixed shared secret in `.env`, set:
  ```dotenv
  LARPER_API_TOKEN=replace-with-a-random-secret
  ```
  Both `LARPER_API_TOKEN` and per-device SQLite tokens are accepted by the API.

## 2. Starting the Backend & Tailscale Serve (No Public Exposure)

Do **not** use `tailscale funnel`. Use `tailscale serve` so traffic stays strictly inside your tailnet over HTTPS.

1. Expose the API privately on port `8443` and print a terminal pairing QR code (leaves any existing port `443` service untouched):
   ```bash
   ./scripts/start_tailscale_serve.sh --device "My Android"
   # Flags:
   #   --device "Name"   Label the paired device token (default: "Android Companion")
   #   --no-qr           Configure Tailscale Serve and print URL without minting a QR token
   # Env overrides:
   #   LARPER_API_PORT (8765), LARPER_TAILSCALE_HTTPS_PORT (8443), LARPER_PAIR_DEVICE
   ```

2. Start the FastAPI companion server (runs alongside your existing workspace):
   ```bash
   uv run python api_server.py
   ```
   Or launch the Rust TUI with the API server embedded (enabled by default when `API_ENABLED=true`, or forced with `--with-api`; pass `--no-api` to disable):
   ```bash
   uv run python main.py --with-api
   ```
   See [docs/API_AND_SYNC.md](API_AND_SYNC.md) for the full REST endpoint & sync specification.

3. Verify active Tailscale Serve mapping:
   ```bash
   tailscale serve status
   # https://<your-laptop>.<tailnet>.ts.net:8443
   ```

## 3. Running LARPer Mobile on Android

1. Install dependencies (if not already done):
   ```bash
   cd mobile
   npm install --legacy-peer-deps
   ```

2. Run in **Expo Go** (quick JS preview) OR build a **Native Android APK / Dev Build** (required for Android Home Screen Widgets):
   ```bash
   cd mobile
   npx expo start          # Expo Go / Dev Client
   # OR build native Android app with home screen widgets:
   npx expo run:android
   ```

3. **Pair in 1 Tap via QR Code:**
   - Run `uv run python api_server.py --pair --device "My Android"` on your laptop.
   - Open **Settings → Scan Laptop Pairing QR** in LARPer Mobile and point your camera at the terminal QR (or tap/open the `larper://pair?...` link).
   - Credentials are saved encrypted in Android Keystore via `expo-secure-store`.

### App Screens (`mobile/app/`)

- **Tabs (`(tabs)/`)**: Home (`index.tsx`), Notes (`notes.tsx`), Quick Capture (`capture.tsx`), Tasks (`tasks.tsx`), Full-Text Search (`search.tsx`).
- **Detail & AI Routes**: Ask AI multi-turn chat (`ask.tsx`), Note viewer/editor (`note/[id].tsx`), Task editor (`task/[id].tsx`), Widget Studio (`widgets.tsx`), Settings & Pairing (`settings.tsx`).

## 4. Cute Customizable Android Home Screen Widgets

Open **Widget Studio** (grid icon on Home or **Settings → Home Screen Widget Studio**) to customize three native Android widgets:

- **Today's Sprouts (Tasks):** Active/overdue/high-priority/#tag tasks with one-tap completion directly from your home screen.
- **Quick Thought (Capture):** Instant launcher buttons for **Note**, **Task**, and **Ask AI**.
- **Pocket Note:** Displays your latest opened note or a specific pinned Markdown note with tags.

Each widget can be customized independently:
- **Android Material You** (automatically reads `system_accent1` / `system_neutral1` wallpaper colors on Android 12+)
- **Cute Pastel Presets** (*Matcha Sprout*, *Peach Cream*, *Lavender Milk*, *Cloud Sky*, *Terracotta Clay*, *Warm Charcoal*)
- **Custom Hex Accent**, **Mascot Badge** (🌱 🐱 ✨ 📓 ☁️), **Corner Roundness**, **Opacity**, and **Layout Density**.

> Native Android home screen widgets and ProGuard release rules are generated automatically during `expo prebuild` / `npx expo run:android` via [`mobile/plugins/withLarperWidgets.js`](../mobile/plugins/withLarperWidgets.js) and [`mobile/plugins/withReleaseProguardRules.js`](../mobile/plugins/withReleaseProguardRules.js).

## 5. Offline Outbox, Search & Conflict Handling

- Full Markdown note bodies, metadata, and tasks sync into `expo-sqlite` (`larper_mobile.db`) for complete offline browsing and ranked full-text search (Search tab + In-Note Find).
- Creates, edits, completions, and deletions write immediately to local SQLite and append a UUID-keyed operation to `outbox_operations`.
- Failed syncs retry automatically with exponential backoff capped at 5 minutes (`2s -> 4s -> 8s ... -> 5m`), plus immediate sync on app foregrounding and connectivity restoration.
- If both laptop and Android modify the same note or task revision, LARPer preserves both and surfaces a **Keep Mine** / **Use Laptop** resolution banner in Home and Settings.
