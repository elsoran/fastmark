#!/usr/bin/env bash
# One-command local dev launcher (macOS / Linux):
# Builds Rust bridge + tunnelstub, starts extension watch mode, registers the
# native host in a throwaway Chrome profile with FASTMARK_TUNNEL_STUB=1, and
# opens Chrome on the test fixture page.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
EXT_DIR="$REPO/extension/dist"
DEV_ROOT="${TMPDIR:-/tmp}/fastmark-dev"
UDD="$DEV_ROOT/chrome-profile"
HOME_DIR="$DEV_ROOT/home"
EXT_ID="aflgfjllgfpgcapimgbblemfebaifbfj"
HOST="dev.fastmark.bridge"

mkdir -p "$UDD/NativeMessagingHosts" "$HOME_DIR"

echo "[1/4] Building Rust bridge + tunnelstub..."
(cd "$REPO/bridge" && cargo build --bins)
BRIDGE="$REPO/bridge/target/debug/fastmark"
STUB="$REPO/bridge/target/debug/tunnelstub"

echo "[2/4] Building extension (dev)..."
(cd "$REPO/extension" && npm run build:dev)

echo "[3/4] Registering native messaging host..."
cat > "$UDD/NativeMessagingHosts/$HOST.json" <<EOF
{
  "name": "$HOST",
  "description": "Fastmark bridge (dev)",
  "path": "$BRIDGE",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
EOF

CHROME="${CHROME:-}"
if [ -z "$CHROME" ]; then
  for c in \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "$(command -v google-chrome || true)" \
    "$(command -v chromium || true)"; do
    if [ -n "$c" ] && [ -x "$c" ]; then CHROME="$c"; break; fi
  done
fi
[ -n "$CHROME" ] || { echo "Chrome not found. Set CHROME=/path/to/chrome"; exit 1; }

echo "[4/4] Starting extension watcher + Chrome (instant local stub tunnel)..."
(cd "$REPO/extension" && npm run dev) &
WATCH_PID=$!
trap 'kill "$WATCH_PID" 2>/dev/null || true' EXIT

FASTMARK_HOME="$HOME_DIR" FASTMARK_CLOUDFLARED="$STUB" FASTMARK_TUNNEL_STUB=1 \
  "$CHROME" "--user-data-dir=$UDD" "--disable-extensions-except=$EXT_DIR" "--load-extension=$EXT_DIR" \
  "--window-size=1360,900" "file://$REPO/e2e/fixtures/site/index.html"
