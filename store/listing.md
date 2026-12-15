# Chrome Web Store listing

Copy these fields into the Chrome Web Store Developer Dashboard. Releases build
`fastmark-extension-cws-<version>.zip` (with `key` omitted) via `npm run build:cws`,
and `.github/release/publish-cws.sh` uploads and submits it automatically on
stable `v*` tags once `CWS_*` repository variables and secrets are set.

## Store listing

**Name:** Fastmark

**Summary (132 chars max):**
Mark up any live website and hand the feedback to your coding agent with one temporary link.

**Category:** Developer Tools

**Description:**
Fastmark lets you mark up any live website — localhost, staging, or production — and hand structured feedback to any AI coding agent with one temporary link.

- Comment anywhere, pick DOM elements, draw annotations, or edit copy inline.
- Every mark bundles a cropped screenshot (password fields automatically redacted), exact DOM selector and context, viewport metrics, and recent browser errors.
- Test responsive layouts right inside the tab with the built-in viewport bar (Mobile, Tablet, Desktop, custom width × height, device emulation).
- One click starts an ephemeral session and copies an agent prompt. Paste it into OpenCode, Claude Code, Codex, Cursor, or any agent with HTTP or MCP — zero config files to edit.
- Watch pins update live as your agent claims items, asks clarifying questions you answer inline, and resolves each item with a summary you can accept or reopen.
- Nothing runs between sessions and nothing is written to your repository.

Setup: install the tiny native Fastmark bridge (`fastmark`), then click the Fastmark toolbar icon on any tab to start a review session. Works in Chrome, Edge, Brave, Chromium, Vivaldi, and Arc.

## Privacy & Permissions

**Single purpose:**
Let reviewers annotate live web pages and send structured visual feedback (screenshots, DOM context, and recent page errors) to their coding agent through the local Fastmark bridge during an active review session.

**Permission justifications:**
- `activeTab`: Inject the Fastmark overlay and capture a cropped screenshot of the current tab only when the user explicitly arms it.
- `scripting`: Inject the isolated-world overlay UI and MAIN-world error collector on tabs the user arms (or sites the user explicitly opts into via "Always on").
- `storage`: Persist user settings (shortcuts, viewport presets, appearance, per-site preferences) and per-site panel position locally in Chrome storage.
- `nativeMessaging`: Communicate with the local `fastmark` bridge binary (`dev.fastmark.bridge`) on the user's computer, which stores items locally and serves the ephemeral session link.
- `notifications`: Show a desktop notification when a coding agent asks a clarifying question on a review item (configurable in Settings).
- `offscreen`: Copy the agent handoff prompt to the clipboard when a site's permissions policy blocks clipboard access from the framed panel.
- `clipboardWrite`: Copy the agent handoff prompt and bridge install command when requested by the user.
- `debugger`: Emulate narrow viewports (< 500 px) and mobile devices via `Emulation.setDeviceMetricsOverride` and `Page.captureScreenshot` when the user uses the viewport controls.
- `sidePanel`: Display Fastmark's review threads, session controls, and viewport switcher in the browser's native Side Panel alongside the active webpage.
- `<all_urls>` (optional host permission): Requested only if the user enables "Always on for this site", so the overlay and screenshots continue working across navigations on opted-in sites.

**Remote code:** No. All extension code is bundled inside the package.

**Data usage:**
- Check: **Website content** (screenshots and DOM context of elements the user marks) and **User activity** (annotations created by the user).
- Certify: Data is never sold, never used for advertising or credit decisions, and never sent to any Fastmark-operated server. Data flows only to the local `fastmark` bridge on the user's computer (and, unless Local-only mode is enabled, through an ephemeral Cloudflare quick tunnel protected by a per-session 32-byte secret).

**Privacy policy URL:**
`https://github.com/elsoran/fastmark/blob/main/store/privacy-policy.md`
