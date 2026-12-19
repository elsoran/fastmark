#!/bin/sh
# Fastmark app installer for macOS and Linux.
#   curl -fsSL https://github.com/elsoran/fastmark/releases/latest/download/install.sh | sh
# Downloads the bridge and a pinned cloudflared, verifies both against the
# signed checksum file, installs them in ~/.fastmark/bin and registers the
# native messaging host for every installed Chromium browser.
set -eu

REPO="${FASTMARK_REPO:-elsoran/fastmark}"
# The release this script came from (the release workflow fills in the tag).
BASE="${FASTMARK_RELEASE_BASE:-https://github.com/$REPO/releases/download/__RELEASE_TAG__}"
STORE_ID="jdpnnhjkimhlapdjoeddhbfkjefcdnog"
# CRX/unpacked ID, legacy unpacked ID (pre-CRX key), and Chrome Web Store item ID.
EXTENSION_ID="${FASTMARK_EXTENSION_ID:-blcknldghciojbeecjpdpllheeghleoi,aflgfjllgfpgcapimgbblemfebaifbfj,$STORE_ID}"
STORE_URL="https://chromewebstore.google.com/detail/$STORE_ID"
DEST="${FASTMARK_HOME:-$HOME/.fastmark}/bin"
# Release signing key (ssh-keygen -Y sign, namespace "file").
SIGNER="fastmark-release"
PUBKEY="__RELEASE_PUBKEY__"

say() { printf '%s\n' "$*"; }
die() { printf 'fastmark install: %s\n' "$*" >&2; exit 1; }

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) die "unsupported OS $(uname -s); use install.ps1 on Windows" ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=amd64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) die "unsupported CPU $(uname -m)" ;;
esac

command -v curl >/dev/null 2>&1 || die "curl is required"
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
fetch() { curl -fsSL --retry 3 -o "$2" "$1" || die "download failed: $1"; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

say "Downloading Fastmark for $os/$arch..."
fetch "$BASE/SHA256SUMS" "$tmp/SHA256SUMS"
fetch "$BASE/SHA256SUMS.sig" "$tmp/SHA256SUMS.sig"
fetch "$BASE/cloudflared-version" "$tmp/cloudflared-version"

if [ "${FASTMARK_SKIP_SIGNATURE:-}" = "1" ]; then
  say "warning: signature check skipped (FASTMARK_SKIP_SIGNATURE=1)"
else
  command -v ssh-keygen >/dev/null 2>&1 || die "ssh-keygen (OpenSSH) is required to verify the release signature"
  printf '%s %s\n' "$SIGNER" "$PUBKEY" > "$tmp/allowed_signers"
  ssh-keygen -Y verify -f "$tmp/allowed_signers" -I "$SIGNER" -n file -s "$tmp/SHA256SUMS.sig" < "$tmp/SHA256SUMS" >/dev/null 2>&1 \
    || die "release signature check failed"
fi

expect() {
  sum="$(awk -v f="$1" '$2 == f || $2 == "*"f { print $1 }' "$tmp/SHA256SUMS")"
  [ -n "$sum" ] || die "no checksum for $1"
  printf '%s' "$sum"
}
verify() {
  got="$(sha256 "$2")"
  [ "$got" = "$(expect "$1")" ] || die "checksum mismatch for $1"
}

bin="fastmark_${os}_${arch}"
fetch "$BASE/$bin" "$tmp/fastmark"
verify "$bin" "$tmp/fastmark"

cfver="$(tr -d ' \r\n' < "$tmp/cloudflared-version")"
case "$os" in
  darwin) cfasset="cloudflared-darwin-$arch.tgz" ;;
  linux) cfasset="cloudflared-linux-$arch" ;;
esac
CF_BASE="${FASTMARK_CLOUDFLARED_BASE:-https://github.com/cloudflare/cloudflared/releases/download/$cfver}"
fetch "$CF_BASE/$cfasset" "$tmp/$cfasset"
verify "$cfasset" "$tmp/$cfasset"
if [ "$os" = darwin ]; then
  tar -xzf "$tmp/$cfasset" -C "$tmp" cloudflared
else
  mv "$tmp/$cfasset" "$tmp/cloudflared"
fi

# The extension, for loading unpacked: the app unpacks it into a fixed folder.
extzip="$(awk '{ n = $2; sub(/^\*/, "", n) } n ~ /^fastmark-extension-[0-9].*\.zip$/ { print n; exit }' "$tmp/SHA256SUMS")"
extarg=""
if [ -n "$extzip" ]; then
  fetch "$BASE/$extzip" "$tmp/extension.zip"
  verify "$extzip" "$tmp/extension.zip"
  extarg="--extension-zip $tmp/extension.zip"
fi

mkdir -p "$DEST"
chmod 755 "$tmp/fastmark" "$tmp/cloudflared"
mv -f "$tmp/fastmark" "$DEST/fastmark"
mv -f "$tmp/cloudflared" "$DEST/cloudflared"
# fastmark update checks new releases against this key.
printf '%s %s\n' "$SIGNER" "$PUBKEY" > "$DEST/allowed_signers"
say "Installed to $DEST"

set +e
# shellcheck disable=SC2086 # $tmp has no spaces (mktemp)
"$DEST/fastmark" install --extension-id "$EXTENSION_ID" $extarg
code=$?
set -e
case "$code" in
  0) say "Fastmark is ready. Open the extension to start a review session." ;;
  4)
    say "Install the Fastmark extension to finish setup."
    if [ -n "$extzip" ]; then
      say "To load it unpacked: open your browser's extensions page, turn on Developer mode, choose Load unpacked and pick ${FASTMARK_HOME:-$HOME/.fastmark}/extension. After each update, click Reload there."
    fi
    if [ "${FASTMARK_NO_OPEN:-}" != "1" ]; then
      if [ "$os" = darwin ]; then open "$STORE_URL" 2>/dev/null || true
      else xdg-open "$STORE_URL" >/dev/null 2>&1 || true; fi
    fi
    say "$STORE_URL" ;;
  3) die "no supported browser found (Chrome, Edge, Brave, Chromium, Vivaldi, Arc)" ;;
  *) die "registering with the browser failed (run $DEST/fastmark doctor)" ;;
esac
say "Command line: $DEST/fastmark status | doctor | update | quit | uninstall"
