# AGENTS.md

Onboarding for coding agents and contributors working on Fastmark. Read this
first, then `ARCHITECTURE.md` for the subsystem you are changing.

## What Fastmark is

A Chrome MV3 extension for marking up live websites (comments, picks, drawings,
text edits, viewport sizes, screenshots, browser errors), paired with a ~2.7 MB
static pure-Rust native messaging **bridge** (`fastmark`). The bridge stores
items as atomic JSON files + PNG blobs and publishes them to coding agents over
plain HTTP and Streamable HTTP MCP through a Cloudflare quick tunnel or a
local-only link.

## Repository layout

| Path | What it holds |
| --- | --- |
| `ARCHITECTURE.md` | Specification and design rationale. Behaviour must match it. |
| `bridge/` | Rust crate `fastmark` (binaries: `fastmark` and `tunnelstub`). |
| `bridge/src/nm.rs` | Native messaging framing (1 MiB outgoing cap). |
| `bridge/src/item.rs`, `store.rs` | Item model and pure-Rust atomic JSON + PNG blob store. |
| `bridge/src/session.rs` | Session lifecycle, idle timer, wait cursor feed. |
| `bridge/src/agentapi.rs`, `markdown.rs`, `mcp.rs` | Agent HTTP API, Markdown views, stateless Streamable HTTP MCP. |
| `bridge/src/tunnel.rs` | `cloudflared` supervisor and `1.1.1.1` DNS-safe readiness probe. |
| `bridge/src/host.rs` | Native host runtime, loopback control API, protocol fixture contract tests. |
| `bridge/src/install.rs`, `update.rs`, `cli.rs` | Browser registration, extension zip unpacking, signed updates, CLI. |
| `extension/src/ui` | Anomaly-inspired design tokens (`theme.css.ts`, `page.css.ts`) and install block. |
| `extension/src/content` | Overlay UI (Preact, closed shadow root), modes, evidence, framed panel. |
| `extension/src/background` | Service worker: native port, screenshots, viewport emulation. |
| `extension/src/sidepanel`, `welcome`, `permit`, `offscreen` | Extension pages. |
| `extension/preview` | Live Vite HMR UI sandbox (`npm run preview:ui`). |
| `protocol/fixtures` | One JSON file per extension ⇄ bridge message. |
| `e2e/` | Playwright end-to-end tests with Chrome for Testing and the Rust bridge. |
| `install/` | `install.sh`, `install.ps1`, pinned `cloudflared` version. |
| `store/` | Chrome Web Store listing, privacy policy, and permission justifications. |
| `scripts/` | `dev.ps1` and `dev.sh` one-command local dev launchers. |

## Local checks

```sh
# Rust bridge
cd bridge
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test --all-targets
cargo build --release --bin fastmark

# Extension
cd extension
npm ci
npm run lint && npm run typecheck && npm test && npm run build && npm run build:cws

# End to end (needs Chrome for Testing; set CHROME to its binary)
cd e2e
npm ci
npx playwright test
```

## Fast local iteration

- `cd extension && npm run preview:ui` — live HMR sandbox of overlay, pins, editor, viewport bar, and panel in dark/light mode.
- `./scripts/dev.sh` or `.\scripts\dev.ps1` — builds Rust bridge + `tunnelstub`, watches `extension/src`, registers native messaging in a temp Chrome profile with `FASTMARK_TUNNEL_STUB=1`, and opens Chrome on the test fixture page.

## Rules

- **Direct to `main`, CI on release candidates.** Verify all checks locally before pushing to `main`. CI triggers automatically on `v*-rc.*` tags and manual dispatch; `v*` tags publish releases.
- **Architecture first.** If a change alters behaviour, update `ARCHITECTURE.md` in the same commit.
- **Protocol changes:** update `protocol/fixtures` first, then keep both Rust (`bridge/src/host.rs`) and TypeScript (`extension/test/contract.test.ts`) contract tests green.
- **Security-sensitive code:** constant-time session secret and origin checks, wrong-secret rate limit, `Origin` header rejection, `<page>` fencing, and pixelated password fields must never be weakened.
- **Dependencies:** keep the bridge 100% pure Rust with zero C dependencies and no database or external runtime.
- **No personal data or attribution trailers:** no personal/company names, emails, local paths, tokens, or co-author/tool trailers in commits, code, docs, or fixtures.
- **Cross-platform:** LF line endings (`*.ps1` CRLF via `.gitattributes`), works on macOS, Linux, and Windows.
- **License:** MIT.
