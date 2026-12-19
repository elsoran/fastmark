# Architecture

How Fastmark works and why it works that way. Behaviour must match this file:
a change that alters behaviour updates it in the same commit. Section names are
referenced from code comments (for example `ARCHITECTURE.md: Viewport`).

## Overview

Fastmark lets a reviewer mark up any live website (localhost, staging,
production) and hand the feedback to coding agents. Agents get screenshots,
comments, selectors, text changes and browser errors; they can ask questions in
each item's thread and resolve items with a summary that shows on the page.

- **Extension** (Chrome MV3; also Edge, Brave and other Chromium browsers):
  modes, overlay UI (Preact, closed shadow root), screenshots, viewport sizes,
  error capture, and the native Side Panel (threads, session, viewport bar).
- **Bridge** (`fastmark`, one static pure-Rust binary ~2.7 MB, zero C deps, no
  runtime, no database): the native messaging host the extension starts. It
  persists items as atomic JSON files with an in-memory `BTreeMap` index, serves
  the agent API (plain HTTP and MCP) on `127.0.0.1`, and publishes it through
  the chosen connection mode (below).

Work happens in **review sessions**. Opening the extension starts one: the
bridge opens a tunnel (unless Local) and gives each site its own **handoff
link**, to give to any agent (same computer, over SSH, or in a cloud sandbox).
When the session ends, the links, the tunnel and the bridge all stop. Nothing
runs between sessions.

Non-goals for now: Firefox and Safari, an always-on server, agent-driven page
actions, issue-tracker export, a shared team server, or a standalone website.

## Install, updates and data

- **Install.** The Welcome page (and the panel) calls
  `connectNative("dev.fastmark.bridge")`. If the host is missing it shows the
  one-line install command for the OS and checks again every 2 seconds, using
  `hello` with `check: true` so the bridge answers and exits without opening a
  tunnel. The script downloads the binary and a pinned `cloudflared`, verifies
  them against the signed `SHA256SUMS`, installs per user (`~/.fastmark/bin/`,
  `%LOCALAPPDATA%\Fastmark\`) and runs `fastmark install`, which writes the host
  manifest for every installed Chromium browser (Windows: an `HKCU` registry
  key pointing at a manifest next to the binary). If no profile has the
  extension, the script opens its store page.
- **Signing.** `SHA256SUMS` covers the binaries, the extension zips, the signed
  CRX and `update.xml`, the install scripts and the pinned `cloudflared`, signed
  with `ssh-keygen -Y sign` (namespace `file`, signer `fastmark-release`). The
  key is the `RELEASE_SIGNING_KEY` secret; the public key
  (`RELEASE_SIGNING_PUBKEY`) is written into the install scripts at release
  time. The CRX3 package is separately signed with the `CRX_PRIVATE_KEY` secret;
  its public key is pinned in `extension/manifest-key.txt` and determines the
  CRX/unpacked extension ID.
- **Updates.** While a session runs the bridge checks GitHub's latest release at
  most once a day (cached in `update.json`; off with
  `FASTMARK_NO_UPDATE_CHECK=1`; never in dev builds) and the panel shows a
  notice. `fastmark update` verifies the new release's signature with the key
  the installer recorded (`allowed_signers` next to the binary), then runs that
  release's install script. On Windows the running `fastmark.exe` is renamed to
  `.old` first and removed on a later start.
- **Prereleases.** Tags like `v1.0.0-rc.1` are published as GitHub prereleases.
  `fastmark update --prerelease` follows them until `--stable` (stored in
  `update-channel`); a running prerelease follows them by default.
- **Chrome Web Store, unpacked & CRX builds.** `npm run build` produces an
  unpacked extension with `manifest-key.txt` pinned (so
  `fastmark install --extension-zip` updates `<data dir>/extension` in place
  without changing the extension ID). `npm run build:cws` omits `key` for
  Chrome Web Store uploads, automated on stable releases via
  `.github/release/publish-cws.sh` (service-account auth via
  `CWS_SERVICE_ACCOUNT_JSON`, with OAuth refresh-token fallback; prerelease
  tags never touch the store). `npm run pack:cws-crx` signs that store build
  with `CRX_PRIVATE_KEY` for Chrome Web Store Verified CRX Uploads, and the
  publisher uploads it as a CRX with the raw-upload headers.
  `npm run build:crx` produces the
  self-hosted build (`dist-crx/`) with the pinned key and a stable
  `update_url` (`releases/latest/download/update.xml`); `npm run pack:crx`
  signs it into a CRX3 package and generates `update.xml` whose codebase points
  at the tagged release `.crx`. The packer refuses to sign if the private key
  does not match `manifest-key.txt`. Native messaging accepts the CRX/unpacked
  ID, plus the legacy unpacked ID and the Chrome Web Store item ID so existing
  installs keep working.
- **Data.** `~/.fastmark/` or `%LOCALAPPDATA%\Fastmark\`: `items/<id>.json`
  (atomic temp-file + rename, loaded into an in-memory `BTreeMap` on start) and
  `blobs/<id>-<role>.png` (screenshots). Resolved items older than the retention
  setting are purged on start. Nothing is written to the reviewer's repository.
  `fastmark uninstall` removes everything.

## Session lifecycle

1. The toolbar button or `Alt+Shift+M` opens or closes Fastmark on the tab (the
   native Side Panel and the bottom tool pill together). The extension connects
   to the bridge; the open native messaging port keeps the service worker alive.
2. The bridge listens on a random loopback port and opens the tunnel for the
   selected connection mode (see **Connection modes**). The link is shown only
   after a readiness probe succeeds. For Cloudflare quick tunnels the probe
   waits for the edge registration, then asks the zone's authoritative
   nameserver over UDP (never a recursive resolver, so a negative answer can't
   be cached; DoH only when UDP/53 is blocked) and connects to that IP over
   `rustls` with SNI set to the tunnel hostname and a per-session
   `X-Fastmark-Probe` header so it doesn't count as "Agent connected".
3. **One tunnel, one secret per site.** The tunnel is shared by every site in
   the session. Each site origin gets its own 32-byte secret (`site.link`), so
   the link for one site only exposes that site's items, screenshots, errors,
   `wait` events and MCP calls; **New link** (`site.rotate`) revokes just that
   site's secret. The extension copies the **agent prompt** for the active site:
   `Connect to my Fastmark review session: https://<random>.trycloudflare.com/s/<secret>/ Read it with curl, follow the instructions there, and wait for my feedback.`
4. The session ends, and the links stop working, when the browser quits or the
   extension is disabled (stdin EOF), after the idle timeout with no reviewer
   activity (default 60 min, 2–480; agent polling doesn't count), or on End
   session / `fastmark quit`. While any item is claimed or needs input the idle
   limit is extended by 2 hours from the last reviewer activity. Unresolved
   items carry over to the next session.
5. **Tunnel use.** Quick tunnels are Cloudflare's free testing service: no
   uptime guarantee, 200 requests in flight, no SSE, and anonymous
   provisioning is rate limited (`429`, backed off 60 s+). Fastmark keeps one
   tunnel per session and none between sessions. If it drops, restarts back off
   from 2 s to 2 min and stop after 8 failures in a row. `cloudflared` is bound
   to the bridge's lifetime (`PR_SET_PDEATHSIG` on Linux, a kill-on-close Job
   Object on Windows, `kill_on_drop` everywhere).
6. **Connection modes** (Settings, switchable live):
   - **Local:** no tunnel; `http://127.0.0.1:<port>/s/<secret>/` for agents on
     the same computer. Private and instant.
   - **Remote:** zero-friction temporary HTTPS link: Cloudflare quick tunnel, or
     SSH via `localhost.run` (built-in `ssh`, no account). Traffic transits the
     provider. When a tunnel is starting or down, the session card offers
     **Use local link** and **Try SSH tunnel**.
   - **Custom:** a user-supplied command (`{port}`, `{target}` placeholders) and
     optional fixed public URL, for Tailscale, a Cloudflare Named Tunnel, ngrok,
     or any private network.

## Agent interface

The link is the only way in: most agents load MCP servers only at startup, so
a per-session address would mean editing config every time. Any agent with
`curl` or a fetch tool can use it; MCP is offered on the same base URL.

- `<secret>` is 32 random bytes (base64url), one per site per session. Every
  route sits under `/s/<secret>/`. Replies are `application/json` or
  `text/markdown` (never SSE), and long-polls stay under 50 s.
- After the session ends, requests get `410 {"error": ...}`.
- Unknown query parameters get a 400 naming the accepted ones; unknown paths a
  JSON 404 pointing at the index.

**Open items** (`GET items`) returns the same JSON item shape as `wait`.
**Item details** (`GET items/<id>`) are lean by default; `?detail=full` adds the
target's rect, document and scroll size, computed styles, trimmed outerHTML and
all six ancestors (lean shows two). `crop.png` is the default image (before and
after for text edits); `viewport.png`, a password-redacted full-viewport shot,
is also linked and is attached to MCP `get_feedback` only with `full`. Long
edge ≤ 1600 px, errors deduplicated and capped at 5. Every item except drafts
stays readable, resolved and accepted included.

**Operations.** `claim` → `claimed` ("Agent working" on the page). `ask` →
`needs_input`, `?` on the pin, a badge and a desktop notification; omitted from
the index and MCP tools when the reviewer turned questions off. `resolve` →
`resolved`, shown for Accept or Reopen. `errors` returns up to 20 recent errors.
Agents can't accept, delete or change settings.

**`wait`** returns new sent items and reviewer replies. Each reply names the
question it answers. The response carries a `cursor`; `since=<cursor>` replays
what came after it. `timeout=0` checks without waiting; the timeout is clamped
to 45 s. Reading the index moves the session's cursor to now.

**MCP** (`POST mcp`): stateless Streamable HTTP JSON-RPC 2.0 handler returning
JSON responses (no SSE). Tools mirror the operations plus `list_feedback` and
`get_feedback` (details plus base64 PNG `image` content). Server instructions
match the index's two instruction lines, and `ask` follows the live setting per
request.

**Local discovery (`fastmark status --json`).** The loopback control endpoint
(`GET /status`, authenticated via the per-session bearer token in `run/runtime.json`)
exposes `active`, `localBaseUrl`, `localLink`, `allowQuestions`, and a `sites`
list (`origin`, `localLink`, `link`, `openItems`, `agentConnected`). Local agent
plugins (such as `plugins/opencode/`) call `fastmark status --json` to attach to
a running local session over `127.0.0.1` without pasting a tunnel URL.

## Extension

### Arming and permissions
Arming uses `activeTab`; disarmed tabs get nothing injected. The toolbar button
and `Alt+Shift+M` toggle Fastmark and the Side Panel together. "Always on for
this site" asks for `<all_urls>`, because `captureVisibleTab` needs `activeTab`
or `<all_urls>` and a host permission for the origin isn't enough once the page
navigates. Turning off the last Always-on site gives the permission back. E2E
builds use `<all_urls>` in place of the toolbar click.

### Modes
| Key | Mode | Behaviour |
|---|---|---|
| `M` / `Esc` | Mouse | Normal page use; only pins are clickable. |
| `C` | Comment | Click anywhere: pin and editor. Skips empty full-viewport layers (modal masks); on a page-sized container targets the nearest visible element within 150 px while keeping the pin and crop ring at the click. |
| `P` | Pick | Hover highlights an element; arrows walk the tree; click or `Enter` locks; `Shift+click` adds or removes elements. |
| `D` | Draw | `F` freehand, `R` rectangle, `A` arrow, `Z` undo, `Enter` to comment. Saved drawings track the element under their centre and hide once resolved. |
| `T` | Text | Hover any visible text node, click to edit live in the editor; `\` toggles original/edited text. Re-applied across re-renders until accepted. |

### Viewport
A compact bar at the top of the Side Panel (so page emulation never shrinks
it) offers Mobile (375), Tablet (768) and Desktop (1280) presets, a custom width
field and Reset (`W` focuses the field; `1`–`6` and `[ ] { }` step widths),
backed by `Emulation.setDeviceMetricsOverride` and `Page.captureScreenshot` via
the `debugger` permission.

### Side Panel and threads
The review UI is the browser's native Side Panel (`chrome.sidePanel`; width is
the user's to drag). It shows the session pill (Opening, Copy link, Connected),
numbered threads that focus their mark on click, the agent's questions with
the recommended choice highlighted, Accept / Reopen, delete for unresolved
marks, and the Menu (This site, Shortcuts, Settings). First install or a
missing bridge shows a full-panel setup screen.

### Visual style
Modeled after Anomaly Co's architectural design language (`extension/src/ui/theme.css.ts`):
- Crisp opaque neutral chrome: charcoal layers in dark (`#0b0b0b`, `#161616`,
  `#1f1f1f`, `#282828`) and studio paper in light (`#ffffff`, `#fafafa`,
  `#f2f2f2`), `0.5px` hairlines, multi-stop sculpted ambient shadows, and tight
  precision radii (`3–11px`). No `backdrop-filter` blur or glossy effects.
- Calm steel-blue accent (`#5181c7` dark / `#366dbe` light) and three-material
  WCAG/CVD-safe status roles (distinct Ink, 7 px Signal dot, and 8% Wash / 22%
  Rim surfaces).
- GPU-composited pin positioning (`translate3d`) for zero layout thrashing on
  scroll/resize.
- Appearance: Auto (system), Light, or Dark; reduced motion disables animations.

## Protocol

Native messaging, length-prefixed UTF-8 JSON (`{v: 1, type, id, payload}`).
Extension → bridge up to 64 MiB; bridge → extension capped at 1 MiB. Every
message has a fixture in `protocol/fixtures`, verified by strict contract tests
in both Rust (`bridge/src/host.rs`) and TypeScript (`extension/test/contract.test.ts`).
The extension validates incoming bridge payloads, page messages and stored settings
at runtime; malformed data is ignored or replaced with defaults.
Logs go to stderr only.

## Security

These protect reviewers; don't weaken them, and add a test when touching them.
- The bridge binds `127.0.0.1` on a random port. Every route needs the secret
  (constant-time compare); anything else is 404. Wrong secrets share a token
  bucket (burst 20, one per 3 s), then 429; right secrets are never limited.
- A new tunnel every session; each site has its own secret, revocable with
  **New link**; old links fail even if a later tunnel reuses the hostname.
- Any request with an `Origin` header is rejected (403, checked after the secret).
- Page-derived text in item details is fenced in `<page>…</page>` and cannot
  close the fence.
- The host manifest allows only the extension ID; the bridge verifies the
  origin argument in constant time.
- Downloads are checksum-verified and Ed25519-signed; no telemetry; password
  fields are pixelated in screenshots.

## CI and releases

- Work lands directly on `main` and is verified locally before pushing.
- CI (`.github/workflows/ci.yml`) runs automatically only on release-candidate
  tags (`v*-rc.*`) and on manual dispatch (`workflow_dispatch`).
- Releases (`.github/workflows/release.yml`) trigger on `v*` tags, compile the
  6 platform Rust binaries, build the unpacked and Chrome Web Store extension
  zips plus the signed self-hosted CRX and `update.xml`, sign `SHA256SUMS`,
  publish the GitHub release, and submit stable releases to the Chrome Web
  Store via `.github/release/publish-cws.sh`.
