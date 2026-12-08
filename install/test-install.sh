#!/bin/sh
# Tests install.sh against a local fake release: happy path, then tampered
# binary, tampered checksums and a bad signature must all be rejected.
# Usage: install/test-install.sh <path-to-glassmark-binary>
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bin="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
case "$(uname -s)" in Darwin) os=darwin ;; *) os=linux ;; esac
case "$(uname -m)" in x86_64|amd64) arch=amd64 ;; *) arch=arm64 ;; esac
sha() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

rel="$work/release"; cf="$work/cf"; mkdir -p "$rel" "$cf"
cp "$bin" "$rel/glassmark_${os}_${arch}"
printf '#!/bin/sh\necho "cloudflared version test"\n' > "$work/cloudflared"
chmod +x "$work/cloudflared"
if [ "$os" = darwin ]; then
  tar -czf "$cf/cloudflared-darwin-$arch.tgz" -C "$work" cloudflared; cfasset="cloudflared-darwin-$arch.tgz"
else
  cp "$work/cloudflared" "$cf/cloudflared-linux-$arch"; cfasset="cloudflared-linux-$arch"
fi
echo "2026.12.0" > "$rel/cloudflared-version"
ssh-keygen -q -t ed25519 -N '' -C glassmark-release -f "$work/key"
sign() {
  rm -f "$rel/SHA256SUMS.sig"
  ssh-keygen -q -Y sign -f "$work/key" -n file "$rel/SHA256SUMS" >/dev/null 2>&1
}
mkdir -p "$work/ext"; echo '{"manifest_version":3}' > "$work/ext/manifest.json"; echo 'x' > "$work/ext/background.js"
(cd "$work/ext" && zip -q "$rel/glassmark-extension-0.0.1.zip" manifest.json background.js)
printf '%s  %s\n%s  %s\n%s  %s\n' "$(sha "$rel/glassmark_${os}_${arch}")" "glassmark_${os}_${arch}" "$(sha "$cf/$cfasset")" "$cfasset" \
  "$(sha "$rel/glassmark-extension-0.0.1.zip")" "glassmark-extension-0.0.1.zip" > "$rel/SHA256SUMS"
sign
pub="$(cut -d' ' -f1,2 "$work/key.pub")"
sed "s|__RELEASE_PUBKEY__|$pub|" "$here/install.sh" > "$work/install.sh"

run() {
  home="$work/home-$1"; rm -rf "$home"; mkdir -p "$home"
  case "$os" in
    darwin) mkdir -p "$home/Library/Application Support/Google/Chrome/Default" ;;
    *) mkdir -p "$home/.config/google-chrome/Default" ;;
  esac
  HOME="$home" GLASSMARK_HOME="$home/.glassmark" GLASSMARK_RELEASE_BASE="file://$rel" \
    GLASSMARK_CLOUDFLARED_BASE="file://$cf" GLASSMARK_NO_OPEN=1 sh "$work/install.sh" > "$work/out-$1" 2>&1
}
fail() { echo "FAIL: $*"; cat "$work/out-$2" 2>/dev/null; exit 1; }

run ok || fail "happy path" ok
grep -q "Install the Glassmark extension to finish setup." "$work/out-ok" || fail "store prompt missing" ok
case "$os" in
  darwin) m="$work/home-ok/Library/Application Support/Google/Chrome/NativeMessagingHosts/dev.glassmark.bridge.json" ;;
  *) m="$work/home-ok/.config/google-chrome/NativeMessagingHosts/dev.glassmark.bridge.json" ;;
esac
[ -f "$m" ] || fail "manifest not written" ok
grep -q "chrome-extension://aflgfjllgfpgcapimgbblemfebaifbfj/" "$m" || fail "manifest origin" ok
[ -x "$work/home-ok/.glassmark/bin/cloudflared" ] || fail "cloudflared not installed" ok
grep -q "^glassmark-release ssh-ed25519 " "$work/home-ok/.glassmark/bin/allowed_signers" || fail "release key not recorded" ok
[ -f "$work/home-ok/.glassmark/extension/manifest.json" ] || fail "extension not unpacked" ok
grep -q "Load unpacked" "$work/out-ok" || fail "unpacked hint missing" ok
echo "ok: happy path"

cp "$rel/glassmark_${os}_${arch}" "$work/good"
printf 'x' >> "$rel/glassmark_${os}_${arch}"
if run tampered; then fail "tampered binary accepted" tampered; fi
grep -q "checksum mismatch" "$work/out-tampered" || fail "wrong error for tampered binary" tampered
cp "$work/good" "$rel/glassmark_${os}_${arch}"
echo "ok: tampered binary rejected"

cp "$rel/SHA256SUMS" "$work/sums"
# Change the first hex digit of each line to a different one (a fixed "0" is a no-op 1 time in 16).
awk '{ c = substr($0, 1, 1); print (c == "0" ? "1" : "0") substr($0, 2) }' "$work/sums" > "$rel/SHA256SUMS"
if run badsums; then fail "modified checksums accepted" badsums; fi
grep -q "signature check failed" "$work/out-badsums" || fail "wrong error for modified sums" badsums
cp "$work/sums" "$rel/SHA256SUMS"
echo "ok: modified checksum file rejected"

ssh-keygen -q -t ed25519 -N '' -f "$work/other"
rm -f "$rel/SHA256SUMS.sig"; ssh-keygen -q -Y sign -f "$work/other" -n file "$rel/SHA256SUMS" >/dev/null 2>&1
if run badsig; then fail "foreign signature accepted" badsig; fi
grep -q "signature check failed" "$work/out-badsig" || fail "wrong error for foreign signature" badsig
echo "ok: foreign signature rejected"
sign

cp "$cf/$cfasset" "$work/goodcf"
printf 'y' >> "$cf/$cfasset"
if run badcf; then fail "tampered cloudflared accepted" badcf; fi
grep -q "checksum mismatch for $cfasset" "$work/out-badcf" || fail "wrong error for cloudflared" badcf
cp "$work/goodcf" "$cf/$cfasset"
echo "ok: tampered cloudflared rejected"

cp "$rel/glassmark-extension-0.0.1.zip" "$work/extzip"
printf 'z' >> "$rel/glassmark-extension-0.0.1.zip"
if run badext; then fail "tampered extension accepted" badext; fi
grep -q "checksum mismatch for glassmark-extension-0.0.1.zip" "$work/out-badext" || fail "wrong error for extension" badext
cp "$work/extzip" "$rel/glassmark-extension-0.0.1.zip"
echo "ok: tampered extension rejected"
