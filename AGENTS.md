# AGENTS.md

Onboarding for coding agents and contributors working on Fastmark. Read this
first, then `ARCHITECTURE.md` for the subsystem you are changing.

## What Fastmark is

A Chrome MV3 extension for marking up live websites (comments, picks, drawings,
text edits, screenshots, browser errors), paired with a ~3.2 MB static
pure-Rust native messaging **bridge** (`fastmark`). The bridge stores items as
atomic JSON files + PNG blobs and publishes them to coding agents over plain
HTTP and Streamable HTTP MCP through OpenTunnel (https://opentunnel.xyz, the
embedded MIT-licensed `opentunnel` Rust client crate and blind TLS relay), a
custom tunnel, or a local-only link.

## Repository layout

| Path | What it holds |
| --- | --- |
| `ARCHITECTURE.md` | Specification and design rationale. Behaviour must match it. |
| `bridge/` | Rust crate `fastmark` (binaries: `fastmark` and `tunnelstub`). |
| `bridge/src/nm.rs` | Native messaging framing (1 MiB outgoing cap). |
| `bridge/src/item.rs`, `store.rs` | Item model and pure-Rust atomic JSON + PNG blob store. |
| `bridge/src/session.rs` | Session lifecycle, idle timer, wait cursor feed. |
| `bridge/src/agentapi.rs`, `markdown.rs`, `mcp.rs` | Agent HTTP API, Markdown views, stateless Streamable HTTP MCP. |
| `bridge/src/tunnel.rs` | OpenTunnel integration (embedded `opentunnel` crate), custom tunnel supervisor, and readiness probe. |
| `bridge/src/host.rs` | Native host runtime, loopback control API, protocol fixture contract tests. |
| `bridge/src/install.rs`, `update.rs`, `cli.rs` | Browser registration, extension zip unpacking, signed updates, CLI (including `doctor` OpenTunnel identity checks). |
| `extension/src/ui` | Anomaly-inspired design tokens (`theme.css.ts`, `page.css.ts`) and install block. |
| `extension/src/content` | Overlay UI (Preact, closed shadow root), modes, evidence. |
| `extension/src/background` | Service worker: native port, screenshots, session state. |
| `extension/src/sidepanel`, `welcome`, `offscreen` | Native Side Panel, popout window, and extension pages. |
| `extension/preview` | Live Vite HMR UI sandbox (`npm run preview:ui`). |
| `protocol/fixtures` | One JSON file per extension ⇄ bridge message. |
| `e2e/` | Playwright end-to-end tests with Chrome for Testing and the Rust bridge. |
| `install/` | `install.sh` and `install.ps1` for the `fastmark` binary (no bundled tunnel executable). |
| `scripts/` | `dev.ps1` and `dev.sh` one-command local dev/prod-build launchers. |
| `plugins/opencode/` | OpenCode V2 plugin (`/fastmark` command, `fastmark_*` tools, local discovery, live watcher). |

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
npm run lint && npm run typecheck && npm test && npm run build && npm run build:cws && npm run build:crx

# End to end (needs Chrome for Testing; set CHROME to its binary)
cd e2e
npm ci
npx playwright test

# OpenCode plugin
cd plugins/opencode
npm ci && npm run typecheck && npm test && npm run build && npm pack --dry-run

# Docs: links, CLI commands and npm scripts mentioned in the documentation
node scripts/check-docs.mjs

# Supply chain (needs cargo-deny: cargo install cargo-deny --locked)
cd bridge && cargo deny check
node scripts/audit.mjs extension && node scripts/audit.mjs e2e
node scripts/audit.mjs plugins/opencode plugins/opencode/audit-allowlist.json
```

Everything above except the release builds in one command:
`./scripts/check.sh` or `.\scripts\check.ps1`.

## Fast local iteration

- `cd extension && npm run preview:ui` — live HMR sandbox of overlay, pins, editor, and panel in dark/light mode.
- `./scripts/dev.sh` or `.\scripts\dev.ps1` — builds the debug Rust bridge + `tunnelstub`, watches `extension/src` into `extension/dist-dev`, registers native messaging in a throwaway Chrome profile with `FASTMARK_TUNNEL_STUB=1`, and opens Chrome on the test fixture page. Existing browser registration and env vars are restored on exit.
- `./scripts/dev.sh --prod` or `.\scripts\dev.ps1 -Prod` — same throwaway Chrome flow with release builds (`cargo build --release --bins`, `extension/dist`), no watcher. Use this to test production artifacts without installing.
- `cd plugins/opencode && npm run dev` — watch-builds the OpenCode plugin `dist/`. Point the global OpenCode `plugins` config at `file:///.../plugins/opencode`; pass plugin options `bin` and `home` to target the dev bridge (`bridge/target/debug/fastmark`, `%TEMP%/fastmark-dev/home`).
- Extension outputs are separate: `dist/` (release unpacked), `dist-cws/` (store), `dist-crx/` (self-hosted CRX build), `dist-crx-pkg/` (`pack:crx` signed `.crx` + `update.xml`), `dist-cws-pkg/` (`pack:cws-crx` signed store CRX for Verified CRX Uploads), `dist-dev/` (dev/watch), `dist-e2e/` (Playwright). Dev and e2e builds never overwrite release output.
- `npm run pack:crx` and `npm run pack:cws-crx` need the CRX signing key via `CRX_PRIVATE_KEY_FILE` / `--key-file` locally or `CRX_PRIVATE_KEY` in CI; its public key is pinned in `extension/manifest-key.txt`. Never commit the private key.
- Installer/signature tests: `install/test-install.sh <release-binary>` (Unix) and `install/test-install.ps1 <release-binary>` (Windows).

## Rules

- **Every check must be seen to fail.** Before trusting a new test or assertion, break the code or the input it guards and watch it fail; a check that passes with and without the bug checks nothing.
- **Direct to `main`, CI on release candidates.** Verify all checks locally before pushing to `main`. CI triggers automatically on `v*-rc.*` tags and manual dispatch; `v*` tags publish releases.
- **Architecture first.** If a change alters behaviour, update `ARCHITECTURE.md` in the same commit.
- **Protocol changes:** update `protocol/fixtures` first, then keep both Rust (`bridge/src/host.rs`) and TypeScript (`extension/test/contract.test.ts`) contract tests green.
- **Security-sensitive code:** constant-time session secret and origin checks, wrong-secret rate limit, `Origin` header rejection, `<page>` fencing, and pixelated password fields must never be weakened.
- **Dependencies:** keep the bridge 100% pure Rust with zero C dependencies and no database or external runtime; OpenTunnel is embedded via the MIT-licensed `opentunnel` client crate.
- **No personal data or attribution trailers:** no personal/company names, emails, local paths, tokens, or co-author/tool trailers in commits, code, docs, or fixtures.
- **Human-attributed commits only:** never commit as a bot/agent identity or merge bot-authored PRs directly. Run `git config core.hooksPath .githooks` once per clone to enable the local `commit-msg` guard; the `commit-policy` workflow checks pushes and PRs too.
- **Cross-platform:** LF line endings (`*.ps1` CRLF via `.gitattributes`), works on macOS, Linux, and Windows.
- **License:** MIT.
