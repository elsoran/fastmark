# Changelog

## 1.1.0

- **OpenCode `/fastmark` slash command:** the `opencode-fastmark` plugin registers a native command that connects directly to the active Fastmark session, accepts a local origin or remote URL/handoff prompt, hands open items to the current session, and feeds live mark updates through synthetic messages.
- **Self-hosted CRX3 builds and update feed:** added `build:crx`, `pack:crx`, a pinned RSA CRX signing key (`blcknldghciojbeecjpdpllheeghleoi`), a stable `update_url` feed, signed release `.crx` artifacts, and installer/native-messaging support for the new CRX/unpacked ID alongside the legacy unpacked and Chrome Web Store IDs.
- **Automated Chrome Web Store publishing:** stable `v*` releases authenticate with a Google service account and upload a signed CRX3 package with the raw-CRX headers required by Verified CRX Uploads before submitting for review; prerelease tags remain development/GitHub-prerelease builds only.
- **Release integrity:** `update.xml` and both CRX packages are included in the signed `SHA256SUMS`, CRX packaging refuses to sign with a key that does not match `manifest-key.txt`, and new packaging tests cover both self-hosted and store CRX builds.

## 1.0.2

- **Local discovery (`fastmark status --json`):** added machine-readable session status (active flag, local loopback links, per-site secrets, open counts, and connection state) for local agent integrations.
- **OpenCode V2 plugin (`plugins/opencode/`):** new `opencode-fastmark` plugin with auto-discovery, multi-site disambiguation, native screenshot attachments (`crop.png` / `viewport.png`), background live watcher, and full `fastmark_*` tool suite.
- **Polished Welcome screen:** updated shortcut from stale `Alt+Shift+G` to `Alt+Shift+M` (`Option+Shift+M` on macOS) with a prominent toggle banner and quick-key reference grid.
- **Tighter dev & release workflow:** separated extension build outputs (`dist/`, `dist-cws/`, `dist-dev/`, `dist-e2e/`), added `--prod` / `-Prod` mode to `scripts/dev.*` with automatic Windows registry/env restoration, added Windows signed-installer test (`install/test-install.ps1`), and wired the OpenCode plugin and Windows installer tests into CI.
- **Reopened timeline card status:** reopened cards now display their live status pill cleanly in the Side Panel.

## 1.0.1

- **One-click `Update now` button:** Side Panel update banner now triggers `fastmark update` in the background via native messaging (`app.update`).
- **Clean Windows self-deleting uninstall:** fixed `fastmark uninstall` on Windows so both `fastmark.exe` and the entire `%LOCALAPPDATA%\Fastmark` directory are completely removed with zero leftovers, backed by a cross-platform integration test (`bridge/tests/uninstall.rs`).

## 1.0.0

- **Pure-Rust native bridge:** rewrote the bridge in Rust (~2.7 MB static binary, zero C deps, no SQLite) backed by atomic `items/<id>.json` files and `blobs/<name>.png`. Includes Windows Job Object child cleanup (`KILL_ON_JOB_CLOSE`) and authoritative-NS DNS probing to avoid `1.1.1.1` negative-cache poisoning.
- **Native Side Panel & Anomaly-inspired UI:** migrated the review window and compact 1-row viewport bar into Chrome/Edge's native `chrome.sidePanel` (immune to narrow mobile viewport emulation), with connected timeline threads, primary-highlighted recommended choices, numbered click-to-focus marks, delete support on unresolved marks, icon-only drawing toolbar, and full-window first-install onboarding. Single global toggle shortcut `Alt+Shift+M`.
- **Persistent sessions, per-site secrets, and 3 connection modes:** share one long-lived tunnel across sites (60-minute default idle, configurable 2–480 min) with unique, revocable 32-byte secrets per origin. Choose **Local** (`127.0.0.1`), **Remote** (Cloudflare quick tunnel or built-in `localhost.run` SSH fallback), or **Custom** (Tailscale, Cloudflare Named Tunnel, SSH, etc.) with live switching.
- **Agent-friendly HTTP + optional MCP API:** added `GET items` JSON list, element `rect` and page `doc`/`scroll` overflow metrics in `?detail=full`, password-redacted `viewport.png` alongside `crop.png`, and a concise one-screen Markdown index.
- **Chrome Web Store v1 kit:** `npm run build:cws` (omits `key` for store upload), `PRIVACY.md`, multi-ID native messaging registration, and automated Chrome Web Store API v2 submission (`.github/release/publish-cws.sh`).

## 0.1.2

- Renamed from Glassmark to **Fastmark**: new app and CLI name, data folder, native host and repository.
- Viewport sizes have a toolbar at the top (`W` or the toolbar button): Mobile, Tablet and Desktop presets, width × height, Device mode, Rotate and Reset.
- One editor box for every tool, notes and Reopen: same heading, field and Cancel / Save buttons.
- Panel window: drag it anywhere, resize it, pin it so it opens by itself on that site, or dock it back on the right.
- Text mode works like Pick: hover any text, click it, and type live.
- Drawings stay anchored to the element under them and hide once resolved.
- Agents: resolved and accepted items stay readable; `wait` returns a cursor (`since=`) and pairs replies with their question.

## 0.1.1

- Daily release check and `fastmark update`, shorter copy, icon mode toggles, required comments, shorter selectors.

## 0.1.0

- First release.
