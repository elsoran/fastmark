# AGENTS.md

Onboarding for coding agents (and humans) working on this repository. Read this
first, then the docs it points to for the part you are changing.

## What Glassmark is

A Chrome MV3 extension for marking up live websites (comments, picks, drawings,
text edits, viewport sizes, screenshots, browser errors), plus a small Go
**bridge** that the extension starts through native messaging. The bridge stores
the review items and publishes them to coding agents over plain HTTP and MCP,
through a Cloudflare quick tunnel or a local-only link. Each review session gets
a new secret and tunnel; both end with the session.

## Where things are

| Path | What it holds |
| --- | --- |
| `docs/SPEC.md` | The specification. Behaviour must match it. |
| `docs/DECISIONS.md` | Choices the spec left open, and why. Newest last. |
| `bridge/` | Go module `github.com/elsoran/glassmark/bridge` (Go 1.27). |
| `bridge/cmd/glassmark` | The `glassmark` CLI and native messaging host. |
| `bridge/cmd/tunnelstub` | Local stand-in for cloudflared, used by e2e tests. |
| `bridge/internal/nm` | Native messaging framing (1 MB outgoing limit). |
| `bridge/internal/host` | Host runtime; `contract_test.go` checks `protocol/` fixtures. |
| `bridge/internal/session`, `tunnel` | Session lifecycle, idle timer, cloudflared and readiness probe. |
| `bridge/internal/agentapi` | Agent HTTP API, Markdown views and the MCP endpoint. |
| `bridge/internal/item`, `store` | Item model and SQLite store. |
| `bridge/internal/install`, `cli` | Browser registration, install and uninstall. |
| `extension/src/background` | Service worker: native port, capture, viewport control. |
| `extension/src/content` | Overlay UI (Preact, closed shadow root), modes, evidence. |
| `extension/src/main-world` | Error collector injected into the page. |
| `extension/src/sidepanel`, `welcome`, `permit`, `offscreen` | Extension pages. |
| `extension/src/shared` | Types and messages shared across the extension. |
| `protocol/fixtures` | One JSON file per extension ⇄ bridge message. |
| `e2e/` | Playwright end-to-end tests with a real Chrome and the real bridge. |
| `install/` | `install.sh`, `install.ps1` and the pinned cloudflared version. |
| `docs/spikes/` | Early experiments; not part of the product build. |

## Checks (the same ones CI runs)

```sh
# Bridge
cd bridge
test -z "$(gofmt -l .)"
go vet ./...
go test -race -count=1 ./...

# Extension
cd extension
npm ci
npm run lint && npm run typecheck && npm test && npm run build

# End to end (needs Chrome for Testing; set CHROME to its binary)
cd e2e
npm ci
npx playwright test            # on headless Linux: xvfb-run -a npx playwright test
```

The e2e suite builds the bridge and an e2e build of the extension, registers the
bridge with a temporary browser profile, and uses `tunnelstub` instead of
Cloudflare. Set `E2E_SKIP_BUILD=1` to reuse an existing build and `HEADED=1` to
watch. Tests that need the public internet skip themselves when offline.

Actions minutes are limited, so run these checks locally before pushing. CI runs
on pull requests to main that change code, on Linux only; the macOS and Windows
runs are started by hand before a release (`gh workflow run ci --ref main`).
Pushes to main and docs-only changes don't run CI.

## Rules

- **Spec first.** If a change alters behaviour, update `docs/SPEC.md` or add a
  line to `docs/DECISIONS.md` in the same change.
- **Protocol changes:** edit the fixture in `protocol/fixtures` first, then make
  both the Go and the TypeScript contract tests pass.
- **Security-sensitive code:** the session secret, the `Origin` check, the
  wrong-secret rate limit, `<page>` fencing of page-derived text, and screenshot
  redaction (password fields, blur boxes, configured selectors) all protect
  reviewers. Don't weaken them, and add a test when you touch them.
- **Cross-platform:** code must work on macOS, Linux and Windows. Line endings
  are LF (CRLF only for `*.ps1`), enforced by `.gitattributes`.
- **Dependencies:** keep them few. The bridge is a single static Go binary with
  no runtime; don't add Node or other runtimes to it.
- **No personal data:** no personal or company names, email addresses, local
  paths, tokens or session links in code, docs, tests, fixtures or commit
  messages. Use example values such as `example.com`.
- **Commits:** small, one change each, imperative subject ("Add …", "Fix …").
  Don't add co-author or tool trailers.
- **Releases** are made by the maintainer by pushing a `v*` tag; don't edit
  `.github/workflows/release.yml` or the signing steps without being asked.
- **License:** MIT. Only add code and assets that are compatible with it.

## Testing the product by hand

`cd extension && npm run build:dev` builds an unpacked extension with an open
shadow root for inspection. `go build ./cmd/glassmark` in `bridge/` builds the
app; `glassmark install` (what the install scripts run) registers it with your browsers. See the README for
sessions, keys and handing off to an agent.
