# Fastmark Privacy Policy

_Last updated: December 16, 2026_

Fastmark is a Chrome extension paired with a local native bridge (`fastmark`) that lets you mark up live websites and share that feedback with your AI coding agent during an active review session.

## What Fastmark handles

When you arm a tab and create a mark, Fastmark captures only the data needed for that item:

- **Your annotations:** comments, element picks, drawings, and inline text edits you create.
- **Screenshots:** cropped and optional scaled full-viewport PNG screenshots of the marked area. Password inputs (`input[type="password"]`) are automatically pixelated before saving. Screenshots can be turned off globally or per site.
- **Element context:** CSS selector, tag, accessible name/role, nearby text snippet, bounding box, viewport/scroll dimensions, and optional computed styles / trimmed outerHTML.
- **Browser errors:** console errors/warnings, uncaught exceptions, unhandled rejections, and failed network requests (HTTP method, path without query string, and status code — never request/response bodies, headers, or cookies). Error capture is enabled on armed tabs and can be disabled per site in `Menu → This site`.
- **Local preferences:** connection mode, appearance, viewport presets, and per-site settings stored in Chrome extension storage.

## Where data goes

- **Stored locally:** All items and screenshots are stored on your own computer in `~/.fastmark` (Windows: `%LOCALAPPDATA%\Fastmark`). Resolved items are automatically purged after 30 days (configurable). Nothing is written to your code repository.
- **Session link and connection modes:** During an active review session, the local bridge serves each site's open items under its own unguessable 32-byte random secret path (`/s/<site-secret>/`). You choose how the link is exposed in `Menu → Settings`:
  - **Local:** binds strictly to `127.0.0.1` — traffic never leaves your computer.
  - **Remote (default):** exposes the link through a temporary third-party tunnel (Cloudflare quick tunnel `*.trycloudflare.com`, or optionally `localhost.run` over built-in SSH) so remote/cloud agents can connect; traffic transits the chosen tunnel provider while the session is active.
  - **Custom:** runs your own tunnel command or private network (such as Tailscale or a Cloudflare Named Tunnel).
- **Zero Fastmark servers or telemetry:** Fastmark has no backend server, no accounts, no analytics, and no tracking. Once a day during an active session, the bridge checks the public GitHub Releases API to notify you if a newer version is available (disable with `FASTMARK_NO_UPDATE_CHECK=1`).

## Your controls

- Fastmark injects nothing into tabs until you explicitly arm them.
- Sessions end automatically when you close the browser, after the idle timeout (default 60 minutes, configurable 2–480 minutes), or immediately when you click **End session** or run `fastmark quit`. You can also revoke a single site's link anytime via **New link**. Once revoked or ended, the link stops working permanently.
- Run `fastmark uninstall` and remove the extension from `chrome://extensions` to delete all local data, binaries, and browser registrations.

## Contact

Questions or security reports: open an issue at https://github.com/elsoran/fastmark or see [SECURITY.md](../SECURITY.md).
