#!/usr/bin/env bash
# One-command local launcher (macOS / Linux):
#   ./scripts/dev.sh          debug bridge + extension dev watch (dist-dev) + open shadow root
#   ./scripts/dev.sh --prod   release bridge + production extension build (dist), no watch
# Registers native messaging in a throwaway Chrome profile with
# FASTMARK_TUNNEL_STUB=1 and opens Chrome on the test fixture page.
set -euo pipefail
PROD=0
for arg in "$@"; do
  case "$arg" in
    --prod) PROD=1 ;;
    *) echo "usage: $0 [--prod]" >&2; exit 2 ;;
  esac
done

REPO="$(cd "$(dirname "$0")/.." && pwd)"
DEV_ROOT="${TMPDIR:-/tmp}/fastmark-dev"
UDD="$DEV_ROOT/chrome-profile"
HOME_DIR="$DEV_ROOT/home"
EXT_ID="blcknldghciojbeecjpdpllheeghleoi"
HOST="dev.fastmark.bridge"
if [ "$PROD" = 1 ]; then
  TARGET="release"
  EXT_DIR="$REPO/extension/dist"
else
  TARGET="debug"
  EXT_DIR="$REPO/extension/dist-dev"
fi

mkdir -p "$UDD/NativeMessagingHosts" "$HOME_DIR"

if [ "$PROD" = 1 ]; then
  echo "[1/4] Building Rust bridge + tunnelstub (release)..."
  (cd "$REPO/bridge" && cargo build --release --bins)
else
  echo "[1/4] Building Rust bridge + tunnelstub (debug)..."
  (cd "$REPO/bridge" && cargo build --bins)
fi
BRIDGE="$REPO/bridge/target/$TARGET/fastmark"
STUB="$REPO/bridge/target/$TARGET/tunnelstub"

if [ "$PROD" = 1 ]; then
  echo "[2/4] Building extension (release)..."
  (cd "$REPO/extension" && npm run build)
else
  echo "[2/4] Building extension (dev)..."
  (cd "$REPO/extension" && npm run build:dev)
fi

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

WATCH_PID=""
if [ "$PROD" = 1 ]; then
  echo "[4/4] Starting Chrome with production builds (throwaway profile, stub tunnel)..."
else
  echo "[4/4] Starting extension watcher + Chrome (throwaway profile, stub tunnel)..."
  (cd "$REPO/extension" && npm run dev) &
  WATCH_PID=$!
fi
trap 'if [ -n "$WATCH_PID" ]; then kill "$WATCH_PID" 2>/dev/null || true; fi' EXIT

FASTMARK_HOME="$HOME_DIR" FASTMARK_EXTENSION_DIR="$EXT_DIR" FASTMARK_TUNNEL_STUB_BIN="$STUB" FASTMARK_TUNNEL_STUB=1 \
  "$CHROME" "--user-data-dir=$UDD" "--disable-extensions-except=$EXT_DIR" "--load-extension=$EXT_DIR" \
  "--window-size=1360,900" "file://$REPO/e2e/fixtures/site/index.html"
