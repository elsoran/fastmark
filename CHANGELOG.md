# Changelog

## 1.2.0

- **Release pipeline hardened:** build jobs hold no secrets; the publish job runs in the `release` environment from a sparse checkout of `.github/release` and `extension/scripts`, so signing keys are never exposed to the extension's dependency install. CRX packaging is now dependency-free (`extension/scripts/crx.mjs`), GitHub Actions are pinned to commit SHAs, and cargo runs `--locked`.
- **Dry runs and plugin publishing:** the release workflow can be dispatched to build everything without publishing; `plugin-v*` tags publish the OpenCode plugin to npm with provenance (`.github/workflows/plugin-release.yml`).
- **Compatibility policy:** ARCHITECTURE.md now states how the protocol, agent API and plugin tools evolve (additive changes, deprecation until the next minor).
- **Supply-chain checks:** `cargo deny` policy for advisories, licenses, bans and sources; allowlist-aware `npm audit`; `check-docs.mjs` for links, CLI commands and npm scripts; one-command `scripts/check.sh` / `check.ps1`.
- **Bridge hardening:** one bridge per data directory (lock), private `run/session.json`, bounded event log and dead-link history, orphan blob sweep, pid-scoped item temp files, http(s) origin validation for site keys, async MCP image reads, and a deterministic idle-timer resume that no longer depends on the real clock.
- **Extension:** switching tabs no longer disarms the previous armed tab; text-edit "before" captures are taken before the live edit; the MAIN-world error collector stops on disarm; storage failures fall back to defaults; start-session errors show in the panel; pins share one selector resolution per frame; accessibility labels for pins, tabs, toasts and reply fields.
- **Protocol:** fixtures for every message type (16), enforced by both contract tests.
- **Docs and audit:** corrected the bridge size claim and documented screenshot-redaction scope; tear-audit realigned with the current APIs, with a planted-bug variant and checked-in regression pins.

## 1.1.1

- **Correct update prompt detection:** unpacked extensions now poll their own `build.json` (for any load directory) and only show the "Extension files were updated on disk" banner when the loaded build really differs; store/CRX builds rely on Chrome's `onUpdateAvailable`. The bridge now only watches its own executable for `bridgeUpdate`, eliminating the persistent false Restart Fastmark prompt.
- **Smaller bridge (~3.2 MB, down from ~4.2 MB):** fat LTO, unified reqwest 0.13/rustls stack shared with OpenTunnel, removed the duplicate webpki roots bundle, and trimmed unused Axum features.
- **Agent API and plugin fixes:** `fastmark_get` now extracts screenshots from the bridge's actual `Images:` line, lean item details omit `viewport.png` until `?detail=full`, MCP `wait` honors `timeout: 0`, wait replies carry the question answered, and the OpenCode watcher only advances its cursor after delivery succeeds.
- **Security hardening:** page-derived tags can no longer close `<page>` fences in any case or with attributes, the page URL is fenced, password `value` attributes are stripped from captured HTML, and screenshot redaction also covers open shadow roots and same-origin iframes.
- **Extension fixes and cleanup:** always-on error-capture toggles refresh registered scripts, Send drafts only sends the current site's drafts, link-changed toasts fire once per retired link, reopen state resets across item/status changes, IME Enter and clipboard failures are handled, text live-edit does not clobber page re-renders, and the stale `W` viewport shortcut is removed from the Welcome page.
- **Bridge/tunnel cleanup:** reused the probe HTTP client, simplified child-tunnel probing, unified dead-link retirement, avoided redundant `session.state` pushes, hardened CLI quit/doctor checks, and removed dead helpers/fields.
- **Docs/diagrams:** README/ARCHITECTURE updated for the new size and update behavior, and the README flow diagrams restore the actual app tool icons.

## 1.1.0

- **Explicit Start session + popout panel:** opening Fastmark now connects the bridge and opens the chosen tunnel (Local/OpenTunnel/Custom) without starting a review session. A Start session card on each site creates its scoped link and copies the agent prompt only when pressed. The review panel can be the native docked Side Panel or a popout window (Menu → Open in window / Dock to sidebar, persisted as `panelMode`); resize either manually.
- **Viewport emulation removed:** removed the viewport resize/emulation bar, drag handle, width presets and shortcuts, saved `presets`, and the extension's `debugger` permission. Marks record the actual browser viewport.
- **Open page menus/modals stay open while marking:** focus transitions into Fastmark's shadow-root editor/pins and pointer presses on Fastmark UI are blocked from page `focusout`/`blur` and `pointerdown`/`mousedown` capture handlers, so menus and modals that close on outside clicks or focus loss stay open during a mark (dismissal caused by browser-level focus changes remains up to Chrome).
- **No overlay flash after saving a mark:** screenshot captures hide only Fastmark overlay elements that overlap the crop rect instead of the entire viewport, so the toolbar and pins no longer blink when a mark is submitted.
- **Panel follows armed tabs:** switching to a tab where Fastmark was never opened auto-closes the native Side Panel instead of leaving an empty "open a webpage" panel; returning to an armed tab can reopen its panel without losing the overlay or its marks.
- **Accept all on the Resolved tab:** the panel's Resolved tab now shows an **Accept all** action (with the resolved count) that archives every resolved mark for the current site at once.
- **Comment/editor boxes stay inside window edges and grow cleanly:** popovers use border-box sizing, a 20 px viewport margin, and measured position clamping on mount/input/resize so they do not get cropped at edges. Textareas now grow to fit their content with no vertical scrollbar (both in the page overlay and Side Panel reply fields).
- **Update detection and Restart Fastmark:** extension builds carry a unique build ID in `build.json`/`hello`; the bridge watches that file plus its own executable metadata every 2 seconds and reports `extensionUpdate`/`bridgeUpdate`; the extension also handles Chrome Web Store `runtime.onUpdateAvailable`. A persistent Side Panel update banner shows the reason and a **Restart Fastmark** button (`runtime.reload()`) for local/dev and store updates; release checks compare both bridge and extension versions, and dev launcher scripts point the bridge at the watched dist directory. Restarting ends the active session while unresolved marks persist.
- **Higher-resolution icons:** icon generation now spans 16–512 px (24/64/256/512 added) so Windows popout-window/taskbar icons stay sharp at high DPI.
- **Plugin discovery aligned with v1.1.0:** `fastmark status --json` returns the `active`/`localLink`/`sites` shape expected by `opencode-fastmark`, gated on the explicit started session state.
- **OpenTunnel replaces Cloudflare quick tunnels and SSH:** the managed remote mode is now **OpenTunnel** (https://opentunnel.xyz), embedded as the MIT-licensed `opentunnel` Rust client crate in the bridge. Cloudflare quick tunnels, the built-in `localhost.run` SSH mode, the Remote provider toggle, the "Try SSH tunnel" fallback, and the bundled/pinned/signed `cloudflared` executable are removed. **Custom** still covers user-supplied commands and fixed URLs such as Tailscale, a Cloudflare Named Tunnel and SSH.
- **End-to-end encryption via a blind TLS relay:** the bridge generates and keeps the P-256 private key, obtains a certificate for a persistent `<id>.opentunnel.xyz` hostname (the wildcard certificate covers route subdomains), terminates TLS locally, and forwards traffic to `127.0.0.1:<port>`. The relay cannot read HTTP plaintext or the Fastmark site secret, but still sees connection metadata (route hostname, visitor IP, timing, volume) and can deny service; the hosted service has no SLA.
- **Persistent identity, one-time setup, per-session routes:** identity/certificate provisioning happens once per installation, lazily on first OpenTunnel use (seconds to a few minutes; the tunnel state is `provisioning`, the Side Panel explains the one-time setup and offers **Use local link**, and switching to Local or ending the session cancels provisioning; once certificate issuance has begun, the pending identity is kept and resumed on the next attempt). The identity is persisted under `<data dir>/opentunnel/fastmark/` and reused so later sessions only attach a route and reconnect in about a second. Each session gets a fresh random 16-hex route label: `https://<route>.<id>.opentunnel.xyz` with links at `/s/<per-site 32-byte secret>/`. The tunnel hostname appears in certificate transparency logs; route names do not, and a route name is not authentication. The `opentunnel` crate handles WebSocket reconnect with backoff (250 ms–30 s), certificate renewal checks, up to 256 concurrent connections per bridge and 128 routes per attachment; no child process, login service or background daemon is used, and only Custom tunnel commands remain supervised. The test-only `tunnelstub` remains for dev/e2e via `FASTMARK_TUNNEL_STUB=1`.
- **Local / OpenTunnel / Custom connection modes:** live-switchable in Settings, with OpenTunnel as the default remote mode; Local is unchanged, and legacy saved Cloudflare/SSH settings migrate to OpenTunnel. The link is shown only after the upstream bridge attaches and Fastmark's end-to-end probe (with the probe header, not counting as Agent connected) succeeds.
- **Removed bundled `cloudflared`:** install scripts now download, verify and install only the `fastmark` binary (no `cloudflared-version` or `cloudflared` assets); `SHA256SUMS` and its signature cover the same categories minus `cloudflared`, removing the bundled executable and its installer/signing weight.
- **Doctor update:** `fastmark doctor` no longer checks `cloudflared`; it reports the local OpenTunnel identity state (not set up yet, or hostname/certificate expiry) plus data dir/browser/session checks.
- **Docs and privacy:** updated documentation, privacy and security notes for the blind TLS relay, local OpenTunnel credential storage, and connection modes.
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
