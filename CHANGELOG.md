# Changelog

## 1.0.0-rc.1

- **Pure-Rust native bridge:** rewrote the bridge in Rust with zero C dependencies and no SQLite database — an in-memory `BTreeMap` backed by atomic `items/<id>.json` files and `blobs/<name>.png`. Release binary is ~2.7 MB with instant startup, native `rustls` DNS-safe tunnel probing, and a lean stateless Streamable HTTP MCP handler.
- **Anomaly-inspired visual redesign:** retired the legacy Glass/Aero style, `backdrop-filter` blur, glossy bead icons, and runtime DOM contrast sampling. Replaced with crisp opaque neutral dark/light architectural surfaces, `0.5px` hairlines, sculpted multi-stop shadows, WCAG/CVD-tested three-material status roles, calm steel-blue accent, geometric Fastmark icons and SVG wordmark, and GPU-composited pin positioning (`translate3d`).
- **Chrome Web Store v1 kit:** added `npm run build:cws` (omits `key` for store uploads), `store/` (`listing.md`, `privacy-policy.md`, `permissions.json`), and automated Chrome Web Store API v2 submission (`.github/release/publish-cws.sh`) on stable release tags.
- **Release-candidate CI & local DX:** CI now runs on `v*-rc.*` tags and manual dispatch; added `npm run preview:ui` live HMR sandbox, `npm run dev` extension watcher, and one-command `scripts/dev.ps1` / `scripts/dev.sh` Chrome dev launchers.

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
