# Fastmark Privacy Policy

_Last updated: December 17, 2026_

Fastmark is a Chrome extension paired with a local native bridge (`fastmark`) that lets you mark up live websites and share that feedback with your AI coding agent during an active review session.

## What Fastmark handles

When you arm a tab and create a mark, Fastmark captures only the data needed for that item:

- **Your annotations:** comments, element picks, drawings, and inline text edits you create.
- **Screenshots:** cropped and optional scaled full-viewport PNG screenshots of the marked area. Password inputs (`input[type="password"]`) are automatically pixelated before saving, including inside open shadow roots and same-origin iframes; a cross-origin iframe's contents cannot be inspected, so avoid marking over embedded cross-origin forms. Screenshots can be turned off globally or per site.
- **Element context:** CSS selector, tag, accessible name/role, nearby text snippet, bounding box, viewport/scroll dimensions, and optional computed styles / trimmed outerHTML.
- **Browser errors:** console errors/warnings, uncaught exceptions, unhandled rejections, and failed network requests (HTTP method, path without query string, and status code — never request/response bodies, headers, or cookies). Error capture is enabled on armed tabs and can be disabled per site in `Menu → This site`.
- **Local preferences:** connection mode, appearance, panel mode, and per-site settings stored in Chrome extension storage.

## Where data goes

- **Stored locally:** All items and screenshots are stored on your own computer in `~/.fastmark` (Windows: `%LOCALAPPDATA%\Fastmark`). Resolved items are automatically purged after 30 days (configurable). The OpenTunnel identity and certificate are also stored locally under `~/.fastmark/opentunnel/fastmark/` (Windows: `%LOCALAPPDATA%\Fastmark\opentunnel\fastmark\`): `token`, the P-256 private key, certificate, chain, and `tunnel.json` (plus `pending.json` while provisioning). These identity files are credentials generated locally; do not copy or share them. `fastmark uninstall` removes them with the rest of the data directory. Nothing is written to your code repository.
- **Session link and connection modes:** During an active review session, the local bridge serves each site's open items under its own unguessable 32-byte random secret path (`/s/<site-secret>/`). You choose how the link is exposed in `Menu → Settings`:
  - **Local:** binds strictly to `127.0.0.1` — traffic never leaves your computer.
  - **OpenTunnel (default):** exposes the link through the OpenTunnel blind TLS relay (https://opentunnel.xyz). The bridge generates and keeps the P-256 private key, obtains a certificate for a persistent `<id>.opentunnel.xyz` hostname (whose wildcard covers route subdomains), terminates TLS locally, and forwards traffic to `127.0.0.1:<port>`. The relay cannot read HTTP plaintext, your items, screenshots, or the Fastmark site secret; it still sees connection metadata (route hostname, visitor IP, timing, volume) and can deny service. The hosted service has no SLA. Identity/certificate provisioning happens once per installation, lazily on first OpenTunnel use (seconds to a few minutes), and is reused by later sessions. Each session uses the same identity with a fresh random 16-hex route label, so links look like `https://<route>.<id>.opentunnel.xyz/s/<site-secret>/`; the route stops being claimed when the bridge closes. The tunnel hostname appears in certificate transparency logs; per-session route names do not. A route name is not authentication; Fastmark's per-site secret, `Origin` rejection and readiness probe remain the security boundary, and the bridge never treats a loopback peer as local/trusted.
  - **Custom:** runs your own tunnel command or private network (such as Tailscale, a Cloudflare Named Tunnel, or SSH); traffic is handled by your chosen provider.
- **No accounts, analytics, or tracking:** Fastmark has no accounts, analytics, or tracking. In OpenTunnel mode, the hosted relay at https://opentunnel.xyz sees only connection metadata (route hostname, visitor IP, timing, volume) and cannot read session content or the site secret; it has no SLA. Once a day during an active session, the bridge checks the public GitHub Releases API to notify you if a newer version is available (disable with `FASTMARK_NO_UPDATE_CHECK=1`).

## Your controls

- Fastmark injects nothing into tabs until you explicitly arm them.
- Sessions end automatically when you close the browser, after the idle timeout (default 60 minutes, configurable 2–480 minutes), or immediately when you click **End session** or run `fastmark quit`. When the bridge closes, its OpenTunnel route stops being claimed. You can also revoke a single site's link anytime via **New link**. Once revoked or ended, the link stops working permanently.
- Switching to Local or ending a session while OpenTunnel is provisioning cancels provisioning; if certificate issuance had already begun, a resumable pending identity remains until setup is completed or removed.
- Run `fastmark uninstall` and remove the extension from `chrome://extensions` to delete all local data (including the stored OpenTunnel identity), binaries, and browser registrations.

## Contact

Questions or security reports: open an issue at https://github.com/elsoran/fastmark or see [SECURITY.md](SECURITY.md).
