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
  modes, overlay UI (Preact, closed shadow root), screenshots, error capture,
  and the review panel (native docked Side Panel or popout window: threads,
  session controls).
- **Bridge** (`fastmark`, one static pure-Rust binary ~3.2 MB, zero C deps, no
  runtime, no database): the native messaging host the extension starts. It
  persists items as atomic JSON files with an in-memory `BTreeMap` index, serves
  the agent API (plain HTTP and MCP) on `127.0.0.1`, and publishes it through
  the chosen connection mode (below). It embeds the MIT-licensed `opentunnel`
  Rust client crate for the default OpenTunnel mode.

Work happens in **review sessions**. Opening the extension connects the bridge
and opens the chosen tunnel (unless Local), but does not start a review session
on any site yet. The reviewer presses **Start session** in the panel on one
site; the bridge marks the session started, shows that site's **handoff link**
(copied as the agent prompt), and agents on the same computer, over SSH, or in
a cloud sandbox can attach. When the session ends, the links stop working, the
tunnel stops, and the bridge exits. Nothing runs between sessions.

Non-goals for now: Firefox and Safari, an always-on server, agent-driven page
actions, issue-tracker export, a shared team server, or a standalone website.

## Install, updates and data

- **Install.** The Welcome page (and the panel) calls
  `connectNative("dev.fastmark.bridge")`. If the host is missing it shows the
  one-line install command for the OS and checks again every 2 seconds, using
  `hello` with `check: true` so the bridge answers and exits without opening a
  tunnel. The script downloads only the `fastmark` binary, verifies it against
  the signed `SHA256SUMS`, installs per user (`~/.fastmark/bin/`,
  `%LOCALAPPDATA%\Fastmark\`) and runs `fastmark install`, which writes the host
  manifest for every installed Chromium browser (Windows: an `HKCU` registry
  key pointing at a manifest next to the binary). If no profile has the
  extension, the script opens its store page.
- **Signing.** `SHA256SUMS` covers the `fastmark` binaries, the extension
  zips, the self-hosted CRX and `update.xml`, and the install scripts (there is
  no bundled tunnel executable), signed with `ssh-keygen -Y sign` (namespace
  `file`, signer `fastmark-release`). The key is the `RELEASE_SIGNING_KEY`
  secret; the public key (`RELEASE_SIGNING_PUBKEY`) is written into the install
  scripts at release time. The CRX3 packages are separately signed with the
  `CRX_PRIVATE_KEY` secret; its public key is pinned in
  `extension/manifest-key.txt` and determines the CRX/unpacked extension ID.
- **Updates.** While a session runs the bridge checks GitHub's latest release at
  most once a day (cached in `update.json`; off with
  `FASTMARK_NO_UPDATE_CHECK=1`; never in dev builds) against **both** the bridge
  version and the extension version reported in `hello`, and the panel shows an
  always-visible update banner. `fastmark update` verifies the new release's
  signature with the key the installer recorded (`allowed_signers` next to the
  binary), then runs that release's install script. On Windows the running
  `fastmark.exe` is renamed to `.old` first and removed on a later start.
- **Local change detection and Restart Fastmark.** Each extension build writes
  `build.json` next to its compiled files with a unique build ID (also compiled
  into the background worker). Unpacked (`development`) extensions poll their
  own `build.json` every 2 seconds; when the on-disk ID differs from the loaded
  code, they expose `Snapshot.extensionFilesUpdate`, which shows the update
  banner regardless of where the extension directory lives. Store/CRX builds
  are managed by Chrome and instead rely on `chrome.runtime.onUpdateAvailable`
  (exposed as `Snapshot.extensionUpdate`). The bridge only watches its own
  executable metadata (`len` + `mtime`) and sets `bridgeUpdate` in
  `session.state` when changed.
  The Side Panel's update banner offers **Restart Fastmark**, which calls
  `chrome.runtime.reload()`; the old native port closes, the bridge exits, and
  the reloaded extension connects to the new bridge build on the next session.
  Restarting ends the active session; unresolved items persist in the store.
  `scripts/dev.*` runs the watched `extension/dist-dev` build, so local rebuilds
  are detected automatically.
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
  `blobs/<id>-<role>.png` (screenshots). `run/session.json` holds the control
  token the CLI uses; one bridge per data directory is enforced with a lock
  file, so there is a single writer. Also `opentunnel/fastmark/`: the
  locally generated OpenTunnel identity (`token`, P-256 private key,
  certificate, chain, `tunnel.json`; `pending.json` while provisioning), created
  lazily on first OpenTunnel use and reused across sessions. These files are
  credentials and must not be copied or shared. Resolved items older than the
  retention setting are purged on start. Nothing is written to the reviewer's
  repository. `fastmark uninstall` removes everything, including this identity.

## Session lifecycle

1. The toolbar button or `Alt+Shift+M` opens or closes Fastmark on the tab (the
   review panel and the bottom tool pill together). The review panel opens as
   the native docked Side Panel or as a popout window, according to the saved
   `panelMode` setting (`sidebar` by default; the Menu's **Open in window** /
   **Dock to sidebar** switches modes and moves the panel). The extension
   connects to the bridge; the open native messaging port keeps the service
   worker alive.
2. The bridge listens on a random loopback port and opens or attaches the
   tunnel for the selected connection mode (see **Connection modes**). This
   happens before any review session starts: `session.state` has `started:
   false`, an empty link/prompt, and no site links. For OpenTunnel, the identity
   and certificate are provisioned once per installation, lazily on first use,
   which can take from seconds to a few minutes. While provisioning, the
   panel's Start session card explains the one-time setup and offers **Use
   local link**. Switching to Local or ending the session cancels provisioning;
   once certificate issuance has begun, the pending identity is kept and
   resumed on the next attempt. Later sessions reuse the stored identity, attach
   a fresh route and reconnect in about a second.
3. Pressing **Start session** on a site sends `session.start {site}`. The bridge
   sets `started: true`, mints that site's secret, and once the tunnel base is
   available exposes the root and per-site links/prompts. The link is shown
   only after the upstream bridge attaches and Fastmark's end-to-end readiness
   probe succeeds; the probe carries a per-session `X-Fastmark-Probe` header so
   it doesn't count as "Agent connected". The extension copies the **agent
   prompt** for the active site once per started session:
   `Connect to my Fastmark review session: https://<route>.<id>.opentunnel.xyz/s/<secret>/ Read it with curl, follow the instructions there, and wait for my feedback.`
4. **One tunnel, one secret per site.** The tunnel is shared by every site in
   the session. Each session uses the same stored OpenTunnel identity but a
   fresh random 16-hex-character route label, so its public base is
   `https://<route>.<id>.opentunnel.xyz`; links append `/s/<per-site 32-byte
   secret>/`. Each site origin gets its own 32-byte secret (`site.link`), so
   the link for one site only exposes that site's items, screenshots, errors,
   `wait` events and MCP calls; **New link** (`site.rotate`) revokes just that
   site's secret. `site.link` and `site.rotate` require a started session.
5. The session ends, and the links stop working, when the browser quits or the
   extension is disabled (stdin EOF), after the idle timeout with no reviewer
   activity (default 60 min, 2-480; agent polling doesn't count), or on End
   session / `fastmark quit`. While any item is claimed or needs input the idle
   limit is extended by 2 hours from the last reviewer activity. Unresolved
   items carry over to the next session.
6. **Tunnel use.** OpenTunnel is a blind TLS relay hosted at
   https://opentunnel.xyz with no SLA. The bridge generates and keeps the P-256
   private key, obtains a certificate for a persistent `<id>.opentunnel.xyz`
   hostname (the wildcard certificate covers route subdomains), terminates TLS
   locally, and forwards traffic to `127.0.0.1:<port>`. The relay cannot read
   HTTP plaintext or the Fastmark site secret; it still sees connection
   metadata (route hostname, visitor IP, timing, volume) and can deny service.
   The embedded MIT-licensed `opentunnel` Rust client crate handles WebSocket
   bridge reconnect with backoff (250 ms–30 s), certificate renewal checks, up
   to 256 concurrent connections per bridge and 128 routes per attachment. The
   tunnel hostname appears in certificate transparency logs; route names do
   not. Each session reuses the stored identity with a fresh route label and
   stops claiming the route when the bridge closes. No child process, login
   service or background daemon is used, and nothing runs between sessions; the
   only remaining supervised child process is a Custom tunnel command.
7. **Connection modes** (Settings: Local / OpenTunnel / Custom, switchable
   live; default remains a remote mode, now OpenTunnel; legacy saved
   Cloudflare/SSH settings migrate to OpenTunnel):
   - **Local:** no tunnel; `http://127.0.0.1:<port>/s/<secret>/` for agents on
     the same computer. Private and instant.
   - **OpenTunnel (default):** HTTPS link via the OpenTunnel blind TLS relay
     (https://opentunnel.xyz), using the persistent per-installation
     `<id>.opentunnel.xyz` identity and a fresh random 16-hex route label per
     session. The link is shown only after the upstream bridge attaches and the
     end-to-end probe succeeds. While provisioning on first use (seconds to a
     few minutes), the panel explains the one-time setup; whenever a tunnel is
     provisioning, starting or down, the Start session card offers **Use local
     link**.
   - **Custom:** a user-supplied command (`{port}`, `{target}` placeholders) and
     optional fixed public URL, for Tailscale, a Cloudflare Named Tunnel, SSH,
     ngrok, or any private network.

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
is linked only with `full` and is attached to MCP `get_feedback` only with
`full`. Captures
hide only Fastmark overlay elements overlapping the crop rect, so the rest of
the UI (toolbar, pins, editor) stays visible and does not flash after saving a
mark. Long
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
(`GET /status`, authenticated via the per-session bearer token in `run/session.json`)
exposes `active`, `localBaseUrl`, `localLink`, `allowQuestions`, and a `sites`
list (`origin`, `localLink`, `link`, `openItems`, `agentConnected`). Local agent
plugins (such as `plugins/opencode/`) call `fastmark status --json` to attach to
a running local session over `127.0.0.1` without pasting a tunnel URL.

## Extension

### Arming and permissions
Arming uses `activeTab`; disarmed tabs get nothing injected. The toolbar button
and `Alt+Shift+M` toggle Fastmark and its review panel together (native Side
Panel or popout window, per the saved `panelMode` setting). "Always on for this
site" asks for `<all_urls>`, because `captureVisibleTab` needs `activeTab` or
`<all_urls>` and a host permission for the origin isn't enough once the page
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

### Review panel and threads
The review UI can be the browser's native Side Panel (`chrome.sidePanel`, the
default) or a popout browser window (`chrome.windows.create({type:"popup"})`);
both run the same `sidepanel/index.html` page and share state through the
service worker. The Menu's **Open in window** / **Dock to sidebar** switches
modes, moves the panel, and persists `panelMode` (`sidebar` or `popout`). The
width is the user's to drag/resize manually; the old viewport-emulation bar,
drag handle, width presets/shortcuts and `debugger` permission are removed, and
marks record the actual browser viewport. The panel shows the session pill
(Not started, Opening, Copy link, Connected), a Start session card until a site
session starts, numbered threads that focus their mark on click, the agent's
questions with the recommended choice highlighted, Accept / Reopen, **Accept
all** on the Resolved tab to archive all resolved marks for the site, delete for
unresolved marks, and the Menu (This site, Shortcuts, Settings, panel mode,
End session, Close Fastmark). Switching to a tab where Fastmark is not armed
auto-closes the native Side Panel instead of leaving an empty panel on that
tab; the previous armed tab stays armed (with its port-disconnect disarm
suppressed) so reopening its panel does not lose the overlay. First install or
a missing bridge shows a full-panel setup screen.

Focus transitions into Fastmark's shadow-root editor/pins are stopped at window
capture so page handlers that close an open menu or modal on `focusout`/`blur`
do not see them while marking. Pointer presses inside Fastmark UI are also
stopped at window capture (draw mode's full-screen pen layer is exempt) so
page document/window capture outside-click dismissers (`pointerdown`/`mousedown`)
do not close open menus or modals; `click` still reaches Fastmark's handlers.
Chrome-level dismissal when browser UI itself takes focus away from the tab
(for example native browser menus or switching windows) remains up to the
browser.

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

## Compatibility

The extension ⇄ bridge protocol (`v: 1`), the agent HTTP/MCP surface under
`/s/<secret>/`, and the OpenCode plugin's tool names are public interfaces.

- Additive changes (new optional fields, endpoints, tools) are compatible:
  every side ignores what it doesn't know.
- A breaking change keeps the old interface working with a deprecation notice
  until the next minor release, then removes it. A new protocol version or path
  is added instead of silently changing the old one.
- The bridge and extension update independently (Chrome Web Store vs the CLI),
  so either side can be older for a while. A mismatch surfaces in the panel's
  update banner, never as a crash or corrupt data.

## Security

These protect reviewers; don't weaken them, and add a test when touching them.
- The bridge binds `127.0.0.1` on a random port. Every route needs the secret
  (constant-time compare); anything else is 404. Wrong secrets share a token
  bucket (burst 20, one per 3 s), then 429; right secrets are never limited.
- OpenTunnel uses a persistent per-installation identity (private key and
  certificate under `<data dir>/opentunnel/fastmark/`, which are credentials and
  must not be copied or shared) with a fresh random 16-hex route label every
  session; each site has its own secret, revocable with **New link**; old links
  fail even if a later session reuses the hostname. A route name is not
  authentication: Fastmark's per-site secret, `Origin` rejection and readiness
  probe remain the security boundary, and the bridge never treats a loopback
  peer as local/trusted.
- The OpenTunnel relay is a blind TLS relay: TLS terminates at the bridge, so
  the relay cannot read HTTP plaintext or the Fastmark site secret, but it sees
  connection metadata (route hostname, visitor IP, timing, volume) and can
  deny service; the hosted service has no SLA. The tunnel hostname appears in
  certificate transparency logs; per-session route names do not.
- Any request with an `Origin` header is rejected (403, checked after the secret).
- Page-derived text in item details is fenced in `<page>…</page>` and cannot
  close the fence.
- The host manifest allows only the extension ID; the bridge verifies the
  origin argument in constant time.
- Downloads are checksum-verified and Ed25519-signed; no telemetry; password
  fields are pixelated in screenshots (page, open shadow roots and same-origin
  iframes; cross-origin iframe contents cannot be inspected).

## CI and releases

- Work lands directly on `main` and is verified locally before pushing.
- CI (`.github/workflows/ci.yml`) runs automatically only on release-candidate
  tags (`v*-rc.*`) and on manual dispatch (`workflow_dispatch`).
- Releases (`.github/workflows/release.yml`) trigger on `v*` tags, compile the
  6 platform Rust binaries, build the unpacked and Chrome Web Store extension
  zips plus the signed self-hosted CRX and `update.xml` and the signed CWS
  upload CRX for Verified CRX Uploads, sign `SHA256SUMS`, publish the GitHub
  release, and submit stable releases to the Chrome Web Store via
  `.github/release/publish-cws.sh`.
