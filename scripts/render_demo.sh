#!/usr/bin/env bash
set -euo pipefail

export TMPDIR="/tmp"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SHOT_DIR="${REPO_ROOT}/docs/screenshots"
WORK_DIR="$(mktemp -d /tmp/larper_demo.XXXXXX)"
trap 'rm -rf "${WORK_DIR}"' EXIT

STATIC_HTML="${WORK_DIR}/static"
DEMO_HTML="${WORK_DIR}/demo"
mkdir -p "${STATIC_HTML}" "${DEMO_HTML}" "${SHOT_DIR}"

PYTHON_BIN="${REPO_ROOT}/.venv/bin/python"
if [[ ! -x "${PYTHON_BIN}" ]]; then
  PYTHON_BIN="$(command -v python3)"
fi

echo "==> Rendering static HTML scenes..."
cargo run --quiet --manifest-path "${REPO_ROOT}/tui/Cargo.toml" --example render_screenshots -- "${STATIC_HTML}"

echo "==> Rendering demo HTML frames..."
cargo run --quiet --manifest-path "${REPO_ROOT}/tui/Cargo.toml" --example render_screenshots -- --demo "${DEMO_HTML}"

echo "==> Capturing crisp @2x PNGs via headless Chromium..."
"${PYTHON_BIN}" - "${STATIC_HTML}" "${DEMO_HTML}" "${SHOT_DIR}" "${WORK_DIR}" <<'PY'
import concurrent.futures
import os
import subprocess
import sys
from pathlib import Path

static_dir = Path(sys.argv[1])
demo_dir = Path(sys.argv[2])
shot_dir = Path(sys.argv[3])
work_dir = Path(sys.argv[4])


def render_one(task):
    idx, html_path, out_png, win_w, win_h, pad_color = task
    raw_png = work_dir / f"raw_{idx}.png"
    profile = work_dir / f"prof_{idx}"
    profile.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, TMPDIR="/tmp")
    cmd = [
        "chromium",
        "--headless",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--force-device-scale-factor=2",
        f"--window-size={win_w},{win_h}",
        f"--default-background-color={pad_color.lstrip('#')}",
        f"--user-data-dir={profile}",
        "--hide-scrollbars",
        f"--screenshot={raw_png}",
        html_path.as_uri(),
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    subprocess.run(
        [
            "magick",
            str(raw_png),
            "-trim",
            "+repage",
            "-bordercolor",
            pad_color,
            "-border",
            "16",
            str(out_png),
        ],
        check=True,
    )


jobs = []
idx = 0
for name in ["tui-preview", "tui-calendar", "tui-task-modal", "tui-agent", "tui-search"]:
    jobs.append((idx, static_dir / f"{name}.html", shot_dir / f"{name}.png", 1140, 700, "#13141c"))
    idx += 1

for html in sorted(demo_dir.glob("frame_*.html")):
    jobs.append((idx, html, demo_dir / f"{html.stem}.png", 1140, 740, "#13141c"))
    idx += 1

with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
    list(pool.map(render_one, jobs))

print(f"Captured {len(jobs)} screenshots.")
PY

echo "==> Encoding docs/screenshots/larper-demo.gif..."
ffmpeg -y -v warning \
  -f concat -safe 0 -i "${DEMO_HTML}/frames.txt" \
  -vf "fps=15,scale=1120:-2:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=192:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle" \
  -loop 0 "${SHOT_DIR}/larper-demo.gif"

ls -lh "${SHOT_DIR}"
