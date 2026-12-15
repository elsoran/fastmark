# Fastmark Privacy Policy

_Last updated: December 14, 2026_

Fastmark is a Chrome extension paired with a local native bridge (`fastmark`) that lets you mark up live websites and share that feedback with your AI coding agent during an active review session.

## What Fastmark handles

When you arm a tab and create a mark, Fastmark captures only the data needed for that item:

- **Your annotations:** comments, element picks, drawings, and inline text edits you create.
- **Screenshots:** cropped PNG screenshots of the marked area. Password inputs (`input[type="password"]`) are automatically pixelated before saving. Screenshots can be turned off globally or per site.
- **Element context:** CSS selector, tag, accessible name/role, nearby text snippet, bounding box, and optional computed styles / trimmed outerHTML.
- **Browser errors:** console errors/warnings, uncaught exceptions, unhandled rejections, and failed network requests (HTTP method, path without query string, and status code — never request/response bodies, headers, or cookies). Error capture is enabled by default on `localhost` and asks for explicit confirmation on other sites.
- **Local preferences:** shortcuts, appearance, viewport presets, and per-site settings stored in Chrome extension storage.

## Where data goes

- **Stored locally:** All items and screenshots are stored on your own computer in `~/.fastmark` (Windows: `%LOCALAPPDATA%\Fastmark`). Resolved items are automatically purged after 30 days (configurable). Nothing is written to your code repository.
- **Ephemeral session link:** During an active review session, the local bridge serves your open items to your coding agent under an unguessable 32-byte random secret path (`/s/<secret>/`). By default, the bridge exposes this link through a temporary Cloudflare quick tunnel (`*.trycloudflare.com`) so local, SSH, and cloud agents can read it; traffic passes through Cloudflare while the session is active. Enable **Local only** in Settings to bind strictly to `127.0.0.1` with no tunnel.
- **Zero Fastmark servers or telemetry:** Fastmark has no backend server, no accounts, no analytics, and no tracking. Once a day during an active session, the bridge checks the public GitHub Releases API to notify you if a newer version is available (disable with `FASTMARK_NO_UPDATE_CHECK=1`).

## Your controls

- Fastmark injects nothing into tabs until you explicitly arm them.
- Sessions end automatically when you close the browser, after the idle timeout (default 10 minutes), or immediately when you click **End session**, press `Alt+Shift+Q`, or run `fastmark quit`. Once ended, the link stops working permanently.
- Run `fastmark uninstall` and remove the extension from `chrome://extensions` to delete all local data, binaries, and browser registrations.

## Contact

Questions or security reports: open an issue at https://github.com/elsoran/fastmark or see [SECURITY.md](../SECURITY.md).
