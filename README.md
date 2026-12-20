<p align="center">
  <picture>
    <source srcset="assets/logo-dark.svg" media="(prefers-color-scheme: dark)">
    <source srcset="assets/logo-light.svg" media="(prefers-color-scheme: light)">
    <img src="assets/logo-light.svg" alt="Fastmark">
  </picture>
</p>

<p align="center">Mark up any live website and hand the feedback to your coding agent with one session link.</p>

<p align="center">
  <a href="https://github.com/elsoran/fastmark/releases"><img alt="Release" src="https://img.shields.io/github/v/release/elsoran/fastmark?include_prereleases&style=flat-square&color=5181c7" /></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/elsoran/fastmark?style=flat-square&color=366dbe" /></a>
  <img alt="Bridge" src="https://img.shields.io/badge/bridge-Rust%20(~3.2%20MB)-161616?style=flat-square" />
  <img alt="Extension" src="https://img.shields.io/badge/extension-Chrome%20MV3-161616?style=flat-square" />
</p>

<p align="center">
  <picture>
    <source srcset="assets/flow-dark.svg" media="(prefers-color-scheme: dark)">
    <source srcset="assets/flow-light.svg" media="(prefers-color-scheme: light)">
    <img src="assets/flow-light.svg" alt="Fastmark flow: Chrome MV3 extension sends annotations over native messaging to a ~3.2 MB Rust bridge, which serves a session-scoped HTTP/MCP link for any coding agent">
  </picture>
</p>

---

Fastmark pairs a Chrome MV3 extension with a tiny static Rust bridge (~3.2 MB, zero runtime, zero database). Comment on, pick, draw on, or edit the text of any live page - localhost, staging, or production - at any window width. Each mark automatically bundles a cropped screenshot (passwords redacted), exact DOM selector and context, and recent browser errors.

Starting a review copies one **agent prompt** with a session link. Paste it into OpenCode, Claude Code, Codex, Cursor, or any coding agent (local, over SSH, or in a cloud sandbox) - or run `/fastmark` / connect automatically with zero copy-paste using the [`opencode-fastmark`](plugins/opencode/README.md) plugin. Your agent claims items, asks clarifying questions inline on the page when unsure, makes the fix, and resolves with a summary.

- **Zero agent config.** Plain HTTP + Markdown works with any agent that has `curl` or fetch; Streamable HTTP MCP lives at the same URL, and local plugins auto-discover via `fastmark status --json`.
- **Remote links via OpenTunnel.** The default connection mode publishes through the OpenTunnel blind TLS relay (https://opentunnel.xyz) with a one-time per-install identity, a fresh route per session, and an isolated 32-byte secret per site — the relay cannot read HTTP plaintext or your site secret.
- **Nothing runs between reviews.** The link, tunnel, and bridge stop when the session ends. Nothing is written to your repository.
- **Works across Chromium browsers:** Chrome, Edge, Brave, Chromium, Vivaldi, and Arc.

## Install

### 1. Install the Rust bridge

**macOS and Linux:**

```sh
curl -fsSL https://github.com/elsoran/fastmark/releases/latest/download/install.sh | sh
```

**Windows (PowerShell):**

```powershell
irm https://github.com/elsoran/fastmark/releases/latest/download/install.ps1 | iex
```

The installer verifies the Ed25519 release signature and SHA-256 checksums, downloads and installs only the `fastmark` binary in `~/.fastmark/bin` (Windows: `%LOCALAPPDATA%\Fastmark`), registers native messaging for every installed Chromium browser, and unpacks the extension into `<data dir>/extension`.

### 2. Install the browser extension

Recommended
- **Chrome Web Store:** install directly from the [listing](https://chromewebstore.google.com/detail/fastmark/jdpnnhjkimhlapdjoeddhbfkjefcdnog).

Alternatives
- **Unpacked / prereleases:** open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and select `~/.fastmark/extension` (Windows: `%LOCALAPPDATA%\Fastmark\extension`).
- **Self-hosted CRX / policy-managed deployments:** every release attaches a signed `fastmark-extension-<version>.crx` and its `update.xml` feed. The stable feed is `https://github.com/elsoran/fastmark/releases/latest/download/update.xml`; the extension checks it automatically when installed from the CRX.
- **Chrome Web Store Verified CRX Uploads:** stable releases also attach `fastmark-extension-cws-<version>.crx`, signed with the pinned CRX key and uploaded with the CWS raw-CRX headers.

The Welcome page switches to **Ready** automatically once the bridge answers.

**Updates:** Fastmark detects rebuilt extension files, a changed bridge binary, Chrome Web Store extension updates, and new GitHub releases. The Side Panel shows an update banner with **Restart Fastmark** (or **Update now** for a new release); restarting ends the active session but keeps unresolved marks. You can also run `fastmark update` manually (`--prerelease` tracks release candidates; `--stable` switches back).

## Review workflow

1. Open any page and click the Fastmark toolbar icon, or press `Alt+Shift+M` (`⌥⇧M` on macOS). The review panel (the native docked Side Panel by default, or a popout window via Menu → **Open in window** / **Dock to sidebar**) and bottom tool pill open together. The bridge connects and opens the chosen tunnel (unless Local), but the review session does not start until you press **Start session** on a site. That creates the site's unique agent prompt and copies it:
   `Connect to my Fastmark review session: https://<route>.<id>.opentunnel.xyz/s/…/ Read it with curl, follow the instructions there, and wait for my feedback.`
   On first OpenTunnel use, one-time setup can take from seconds to a few minutes; the panel shows progress and offers **Use local link**. Later reviews reuse the stored identity and reconnect quickly.
2. Paste it into your coding agent - mid-chat, zero config, zero restart - or run `/fastmark` (or call `fastmark_connect`) in OpenCode. The panel header pill turns green (**Connected**) once the agent reads the link.
3. Mark up the page (`C` comment, `P` pick, `D` draw, `T` text) and press `S` to send drafts — or toggle **Live** in the panel to send each mark as you save it. Resize the panel or page window manually if you want a narrower layout; there is no viewport-emulation toolbar.
4. Pins and numbered panel threads update in real time: working, a question (`?`) you answer inline with recommended options highlighted, or resolved with the agent's summary. Click **Accept** to archive, **Reopen** to send back with a note, or delete any unresolved mark.

OpenTunnel sessions reuse the stored per-installation identity while each session gets a fresh random route label; one tunnel is shared across sites in the session, and each site origin gets its own isolated 32-byte secret, rotatable via **New link**. Sessions end when you close the browser, after 60 minutes idle (configurable 2–480 min, paused up to 2 hours while an agent is actively working or waiting on your answer), or via **End session** or `fastmark quit`. Unresolved items carry over to the next session.

### OpenCode plugin (`opencode-fastmark`)

For OpenCode V2 users, [`plugins/opencode`](plugins/opencode/README.md) adds a native `/fastmark` slash command, zero-copy-paste local discovery (`fastmark status --json`), native screenshot attachments (`crop.png` / `viewport.png`), and a background watcher that wakes your session as soon as new marks arrive:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-fastmark"]
}
```

## Keyboard shortcuts

Shortcuts work on armed tabs whenever focus is not in an editable field; page shortcuts do not see them.

| Key | Action |
|---|---|
| `Alt+Shift+M` (`⌥⇧M`) | Open or close Fastmark and its review panel on this tab |
| `M` / `Esc` | Mouse mode (`Esc` first closes any open popover or help dialog) |
| `C` | Comment: click anywhere to pin a comment |
| `P` | Pick element: `↑` parent, `↓` child, `←` `→` siblings, `Shift`+click multi-select, `Enter` locks |
| `D` | Draw: icon toolbar (`F` pen, `R` box, `A` arrow, `Z` undo, `Enter` to comment, `Esc` exits) |
| `T` | Text: click any visible text and edit inline; `Enter` saves, `Esc` reverts, `Tab` adds a note, `\` previews original |
| `S` | Send drafts to the agent |
| `H` | Hide or show markup |
| `` ` `` | Pass the next key to the page |
| `?` | Show all shortcuts |

## Agent API

The session link serves a concise, tool-agnostic Markdown index listing open items and every endpoint (all paths relative to `/s/<site-secret>/`):

| Endpoint | Purpose |
|---|---|
| `GET items` | Open items as JSON (`{"items":[{"id","kind","status","path","comment"}]}`) |
| `GET items/<id>` | Lean Markdown item details + image links (`crop.png`, or `before.png` / `after.png` for text edits); `?detail=full` adds element rect, document/scroll dimensions, computed styles, trimmed outerHTML, all 6 ancestors, and `viewport.png` |
| `POST items/<id>/claim` | Claim item (idempotent on `sent`/`reopened`); pin updates to "Agent working" |
| `POST items/<id>/ask` | `{"question": "…", "choices": ["…"]}` — ask the reviewer inline (max 4 choices; put recommended first) |
| `GET wait?timeout=45&since=<cursor>` | Long-poll JSON `{"items":[…], "replies":[{"id","question","reply"}], "cursor":0}`; fires on `sent`/`reopened` and replies |
| `POST items/<id>/resolve` | `{"summary": "…", "files": ["…"]}` — resolve with a 1–2 sentence summary |
| `GET errors?url=<page url>` | Deduplicated recent browser errors for a page |
| `POST mcp` | Optional Streamable HTTP MCP mirror (`list_feedback`, `get_feedback`, `claim`, `ask`, `wait`, `resolve`, `errors`) |

### Connection modes (`☰ → Settings`)

Modes are live-switchable. The default remains a remote mode, now **OpenTunnel**; legacy saved Cloudflare/SSH settings migrate to OpenTunnel.

- **Local:** binds strictly to `http://127.0.0.1:<port>/s/<site-secret>/` — 0 ms startup, 100% private, never leaves your computer (best for local CLI/IDE agents and `opencode-fastmark`).
- **OpenTunnel (default):** publishes through the OpenTunnel blind TLS relay (https://opentunnel.xyz). The bridge generates and keeps the P-256 private key, obtains a certificate for a persistent `<id>.opentunnel.xyz` hostname (the wildcard certificate covers route subdomains), terminates TLS locally, and forwards traffic to `127.0.0.1:<port>`. The relay cannot read HTTP plaintext or your site secret, but sees connection metadata (route hostname, visitor IP, timing, volume) and can deny service; the hosted service has no SLA. Identity/certificate provisioning happens once per installation, lazily on first use (seconds to a few minutes), is persisted under `<data dir>/opentunnel/fastmark/`, and is reused by later sessions so they only attach a route and reconnect in about a second. Each session gets a fresh random 16-hex route label: `https://<route>.<id>.opentunnel.xyz/s/<site-secret>/`. While provisioning, the Side Panel explains the one-time setup and offers **Use local link**; switching to Local or ending the session cancels provisioning; once certificate issuance has begun, the pending identity is kept and resumed on the next attempt. The link is shown only after the upstream bridge attaches and Fastmark's end-to-end probe succeeds (the probe uses a header so it does not count as Agent connected). The tunnel hostname appears in certificate transparency logs; route names do not. A route name is not authentication.
- **Custom:** bring your own tunnel or private network (**Tailscale Funnel / Serve**, **Cloudflare Named Tunnel**, **SSH**, **ngrok**) with `{port}` / `{target}` placeholders and optional fixed public URL. Fastmark supervises your command; it is the only remaining child process.

## Privacy and security

- **Per-site isolated secrets:** every site origin gets a unique 32-byte base64url secret on the active session — an agent given one site's link can only access that site's marks, screenshots, and events. Wrong secrets are rate-limited (`429`), ended sessions return `410`, and any request with a browser `Origin` header is rejected (`403`). A route name is not authentication; the site secret, `Origin` rejection and readiness probe remain the security boundary, and the bridge never treats a loopback peer as local/trusted.
- **Blind TLS relay:** OpenTunnel terminates TLS at the bridge, so the relay cannot read HTTP plaintext or your site secret. It still sees connection metadata (route hostname, visitor IP, timing, volume) and can deny service; the hosted service has no SLA.
- **Prompt-injection fencing:** all page-derived text (selectors, element text, errors, HTML) is wrapped in `<page>…</page>` tags that cannot be closed from inside.
- **Screenshot redaction:** `input[type="password"]` fields are automatically pixelated before cropped or full-viewport screenshots are saved.
- **Local storage, zero telemetry:** items and PNG blobs live in `~/.fastmark` (Windows: `%LOCALAPPDATA%\Fastmark`) as plain atomic files (`items/<id>.json`, `blobs/<name>.png`), resolved items purge after 30 days, and the locally generated OpenTunnel identity credentials live in `<data dir>/opentunnel/fastmark/` (do not copy or share; `fastmark uninstall` removes them). No accounts, analytics, or tracking. Disable daily GitHub release checks with `FASTMARK_NO_UPDATE_CHECK=1`. See [PRIVACY.md](PRIVACY.md).

## CLI commands

```sh
fastmark status [--json] [--out FILE]  # active session, link, tunnel state, open item count (JSON for local plugins)
fastmark quit        # end the active session immediately
fastmark doctor      # verify binary, local OpenTunnel identity state, data dir, browser and session checks
fastmark update      # install latest verified release (--prerelease / --stable)
fastmark uninstall   # remove binary, local data (including OpenTunnel identity), and browser registrations
```

## Development

Requires Rust (stable) and Node.js 26+.

```sh
# 1. Instant UI sandbox (HMR dark/light showcase of overlay, panel, pins, editor)
cd extension && npm ci && npm run preview:ui

# 2. One-command Chrome dev launcher: debug bridge + extension watch (dist-dev) + stub tunnel
./scripts/dev.sh            # macOS / Linux
.\scripts\dev.ps1           # Windows (PowerShell)

# 3. Test production builds in the same throwaway profile (release bridge + extension/dist, no watch)
./scripts/dev.sh --prod
.\scripts\dev.ps1 -Prod

# 4. OpenCode plugin development (watch-builds dist/; load the directory in opencode.jsonc)
cd plugins/opencode && npm ci && npm run dev

# 5. Full local verification
cd bridge && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test --all-targets && cargo build --release --bin fastmark
cd extension && npm run lint && npm run typecheck && npm test && npm run build && npm run build:cws && npm run build:crx
cd e2e && npm ci && npx playwright test    # uses dist-e2e; set CHROME to Chrome for Testing
install/test-install.sh bridge/target/release/fastmark        # signed-install test (Linux/macOS)
.\install\test-install.ps1 bridge\target\release\fastmark.exe # signed-install test (Windows)
cd plugins/opencode && npm run typecheck && npm test && npm pack --dry-run
```

OpenTunnel is embedded via the MIT-licensed `opentunnel` Rust client crate. Dev and e2e tests use the test-only `tunnelstub` with `FASTMARK_TUNNEL_STUB=1` (not user-facing).

Both dev launchers use a throwaway Chrome profile and temporarily register `dev.fastmark.bridge`, restoring your existing registration and environment variables on exit. Extension build outputs never mix:

| Output | Build | Purpose |
| --- | --- | --- |
| `extension/dist/` | `npm run build` | Production unpacked build with pinned key (releases zip & `fastmark install --extension-zip`) |
| `extension/dist-cws/` | `npm run build:cws` | Production Chrome Web Store build without key |
| `extension/dist-crx/` | `npm run build:crx` | Self-hosted CRX build with pinned key and `update_url` |
| `extension/dist-crx-pkg/` | `npm run pack:crx` | Signed `.crx` + `update.xml` for self-hosted releases |
| `extension/dist-cws-pkg/` | `npm run pack:cws-crx` | Signed store `.crx` for Chrome Web Store Verified CRX Uploads |
| `extension/dist-dev/` | `npm run build:dev` / `npm run dev` | Development build, open shadow root |
| `extension/dist-e2e/` | `npm run build:e2e` | Playwright build, open shadow root and all-urls permission |

To build a CRX locally, point `pack:crx` at the CRX signing key without committing it:
`npm run build:crx && CRX_PRIVATE_KEY_FILE=/path/to/key.pem npm run pack:crx` (PowerShell: `npm run build:crx; $env:CRX_PRIVATE_KEY_FILE = 'C:\path\to\key.pem'; npm run pack:crx`).

See [ARCHITECTURE.md](ARCHITECTURE.md) for system internals and [protocol/README.md](protocol/README.md) for the extension ⇄ bridge message fixtures.

### Releases and Chrome Web Store

Push a tag like `v1.2.0-rc.1` (prerelease + CI run) or `v1.2.0` (stable release + automated Chrome Web Store upload via `.github/release/publish-cws.sh`). The OpenCode plugin releases separately on a `plugin-v<version>` tag (published to npm as `opencode-fastmark`). Repository variables and secrets:

- **Signing:** `RELEASE_SIGNING_KEY` secret + `RELEASE_SIGNING_PUBKEY` variable (Ed25519 SSH key); `CRX_PRIVATE_KEY` secret (PEM RSA key matching `extension/manifest-key.txt`, used to sign the self-hosted CRX3 package, the CWS upload CRX and `update.xml`).
- **Chrome Web Store API v2 (optional for stable tags):** `CWS_PUBLISHER_ID` and `CWS_ITEM_ID` variables; `CWS_SERVICE_ACCOUNT_JSON` secret (service account key JSON, preferred - add the service account email under the Developer Dashboard **Account** section) or OAuth `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, and `CWS_REFRESH_TOKEN` secrets.

## License

[MIT](LICENSE)
