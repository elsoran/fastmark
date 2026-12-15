<p align="center">
  <picture>
    <source srcset="assets/logo-dark.svg" media="(prefers-color-scheme: dark)">
    <source srcset="assets/logo-light.svg" media="(prefers-color-scheme: light)">
    <img src="assets/logo-light.svg" alt="Fastmark">
  </picture>
</p>

<p align="center">Mark up any live website and hand the feedback to your coding agent with one temporary link.</p>

<p align="center">
  <a href="https://github.com/elsoran/fastmark/releases"><img alt="Release" src="https://img.shields.io/github/v/release/elsoran/fastmark?include_prereleases&style=flat-square&color=5181c7" /></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/elsoran/fastmark?style=flat-square&color=366dbe" /></a>
  <img alt="Bridge" src="https://img.shields.io/badge/bridge-Rust%20(~2.7%20MB)-161616?style=flat-square" />
  <img alt="Extension" src="https://img.shields.io/badge/extension-Chrome%20MV3-161616?style=flat-square" />
</p>

<p align="center">
  <picture>
    <source srcset="assets/flow-dark.svg" media="(prefers-color-scheme: dark)">
    <source srcset="assets/flow-light.svg" media="(prefers-color-scheme: light)">
    <img src="assets/flow-light.svg" alt="Fastmark flow: Chrome MV3 extension sends annotations over native messaging to a ~2.7 MB Rust bridge, which serves an ephemeral HTTP/MCP link for any coding agent">
  </picture>
</p>

---

Fastmark pairs a Chrome MV3 extension with a tiny static Rust bridge (~2.7 MB, zero runtime, zero database). Comment on, pick, draw on, or edit the text of any live page — localhost, staging, or production — at any viewport width. Each mark automatically bundles a cropped screenshot (passwords redacted), exact DOM selector and context, and recent browser errors.

Starting a review copies one **agent prompt** with an ephemeral session link. Paste it into OpenCode, Claude Code, Codex, Cursor, or any coding agent (local, over SSH, or in a cloud sandbox): it claims items, asks clarifying questions inline on the page when unsure, makes the fix, and resolves with a summary.

- **Zero agent config.** Plain HTTP + Markdown works with any agent that has `curl` or fetch; Streamable HTTP MCP lives at the same URL.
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

The installer verifies the Ed25519 release signature and SHA-256 checksums, installs the `fastmark` binary and a pinned `cloudflared` in `~/.fastmark/bin` (Windows: `%LOCALAPPDATA%\Fastmark`), registers native messaging for every installed Chromium browser, and unpacks the extension into `<data dir>/extension`.

### 2. Install the browser extension

- **Chrome Web Store:** install directly from the listing once published (see [store/listing.md](store/listing.md)).
- **Unpacked / prereleases:** open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and select `~/.fastmark/extension` (Windows: `%LOCALAPPDATA%\Fastmark\extension`).

The Welcome page switches to **Ready** automatically once the bridge answers.

**Updates:** run `fastmark update` to install the latest signed release in place (`--prerelease` tracks release candidates; `--stable` switches back). If loaded unpacked, click **Reload** in `chrome://extensions`.

## Review workflow

1. Open any page and click the Fastmark toolbar icon, or press `Ctrl+Shift+M` (`⌘⇧M` on macOS). The top viewport bar, bottom tool bar, and panel open together, a session starts, and the agent prompt is copied:
   `Connect to my Fastmark review session: https://….trycloudflare.com/s/…/ Read it with curl, follow the instructions there, and wait for my feedback.`
2. Paste it to your coding agent. The panel (`L`) indicator turns green once the agent reads the link.
3. Mark up the page (`C` comment, `P` pick, `D` draw, `T` text, `W` viewport) and press `S` to send drafts — or toggle **Live** in the panel to send each mark as you save it.
4. Pins update in real time: working, a question (`?`) you answer inline, or resolved with the agent's summary. Click **Accept** to archive or **Reopen** to send back with a note.

Sessions end when you close the browser, after 10 minutes idle (paused up to 2 hours while an agent is actively working or waiting on your answer), or via **End session** or `fastmark quit`. Unresolved items carry over to the next session.

## Keyboard shortcuts

Shortcuts work on armed tabs whenever focus is not in an editable field; page shortcuts do not see them. All single-key shortcuts are remappable in the panel (`☰ → Settings → Advanced → Keys`).

| Key | Action |
|---|---|
| `M` / `Esc` | Mouse mode (`Esc` first closes any open popover or help dialog) |
| `C` | Comment: click anywhere to pin a comment |
| `P` | Pick element: `↑` parent, `↓` child, `←` `→` siblings, `Shift`+click multi-select, `Enter` locks |
| `D` | Draw: `F` pen, `R` box, `A` arrow, `Z` undo, `Enter` to comment, `Esc` discards |
| `T` | Text: click any visible text and edit inline; `Enter` saves, `Esc` reverts, `Tab` adds a note, `\` previews original |
| `S` | Send drafts to the agent |
| `L` | Open or close the panel (draggable, resizable, pinnable per site) |
| `H` | Hide or show markup |
| `W` | Toggle the viewport bar (Mobile / Tablet / Desktop presets, custom width × height, device mode, rotate, reset) |
| `1`–`6` | Viewport width presets (`375`, `430`, `768`, `1024`, `1280`, `1440`) |
| `[` `]` / `{` `}` | Narrower or wider by 10 / 100 px |
| `O` / `0` | Swap width and height / restore viewport |
| `` ` `` | Pass the next key to the page |
| `?` | Show all shortcuts |
| `Ctrl+Shift+M` (`⌘⇧M`) | Open or close Fastmark on this tab |

## Agent API

The session link serves a short Markdown index listing open items and every endpoint (all paths relative to `/s/<secret>/`):

| Endpoint | Purpose |
|---|---|
| `GET items/<id>` | Lean Markdown item details + image links (`?detail=full` adds computed styles, trimmed outerHTML, all 6 ancestors) |
| `POST items/<id>/claim` | Claim item; pin updates to "Agent working" |
| `POST items/<id>/ask` | `{"question": "…", "choices": ["…"]}` — ask the reviewer inline (max 4 choices) |
| `GET wait?timeout=45&since=<cursor>` | Long-poll JSON `{"items", "replies": [{"id", "question", "reply"}], "cursor"}` |
| `POST items/<id>/resolve` | `{"summary": "…", "files": ["…"]}` — resolve with a 1–2 sentence summary |
| `GET errors?url=<page url>` | Deduplicated recent browser errors for a page |
| `POST mcp` | Streamable HTTP MCP server exposing the same operations as tools (`list_feedback`, `get_feedback`, `claim`, `ask`, `wait`, `resolve`, `errors`) |

**Cloud sandboxes:** allow outbound `*.trycloudflare.com` in the sandbox network settings so cloud agents can reach the ephemeral link.  
**Local only:** enable **Local only** (`☰ → Settings → Advanced`) to skip the tunnel and serve strictly on `http://127.0.0.1:<port>/s/<secret>/`.

## Privacy and security

- **Ephemeral secret links:** every session generates a fresh 32-byte base64url secret; wrong secrets are rate-limited (`429`), ended sessions return `410`, and any request with a browser `Origin` header is rejected (`403`).
- **Prompt-injection fencing:** all page-derived text (selectors, element text, errors, HTML) is wrapped in `<page>…</page>` tags that cannot be closed from inside.
- **Screenshot redaction:** `input[type="password"]` fields are automatically pixelated before screenshots are saved.
- **Local storage, zero telemetry:** items and PNG blobs live in `~/.fastmark` (Windows: `%LOCALAPPDATA%\Fastmark`) as plain atomic files (`items/<id>.json`, `blobs/<name>.png`) and resolved items purge after 30 days. No servers, accounts, or analytics. Disable daily GitHub release checks with `FASTMARK_NO_UPDATE_CHECK=1`. See [store/privacy-policy.md](store/privacy-policy.md).

## CLI commands

```sh
fastmark status      # active session, link, tunnel state, open item count
fastmark quit        # end the active session immediately
fastmark doctor      # verify binary, cloudflared, data dir, and browser registrations
fastmark update      # install latest verified release (--prerelease / --stable)
fastmark uninstall   # remove binary, local data, and browser registrations
```

## Development

Requires Rust (stable) and Node.js 26+.

```sh
# 1. Instant UI sandbox (HMR dark/light showcase of overlay, panel, pins, editor)
cd extension && npm ci && npm run preview:ui

# 2. One-command Chrome dev launcher (builds Rust bridge + watch extension + stub tunnel)
./scripts/dev.sh            # macOS / Linux
.\scripts\dev.ps1           # Windows (PowerShell)

# 3. Full local verification
cd bridge && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test --all-targets
cd extension && npm run lint && npm run typecheck && npm test && npm run build && npm run build:cws
cd e2e && npm ci && npx playwright test    # set CHROME to Chrome for Testing
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for system internals and [protocol/README.md](protocol/README.md) for the extension ⇄ bridge message fixtures.

### Releases and Chrome Web Store

Push a tag like `v1.0.0-rc.1` (prerelease + CI run) or `v1.0.0` (stable release + automated Chrome Web Store upload via `.github/release/publish-cws.sh`). Repository variables and secrets:

- **Signing:** `RELEASE_SIGNING_KEY` secret + `RELEASE_SIGNING_PUBKEY` variable (Ed25519 SSH key).
- **Chrome Web Store API v2 (optional for stable tags):** `CWS_PUBLISHER_ID` and `CWS_ITEM_ID` variables; `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, and `CWS_REFRESH_TOKEN` secrets.

## License

[MIT](LICENSE)
