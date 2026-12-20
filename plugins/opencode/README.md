# opencode-fastmark

OpenCode plugin for [Fastmark](https://github.com/elsoran/fastmark) — connect any OpenCode session to a live Fastmark browser review session with zero copy-paste, native screenshot attachments, and automatic background watching.

## Install

1. Install the Fastmark Rust bridge and browser extension (see the [Fastmark README](https://github.com/elsoran/fastmark#readme)).
2. Add `opencode-fastmark` to your `opencode.jsonc` (OpenCode V2):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-fastmark"]
}
```

For local development from this repo, point `plugins` at the plugin directory (not the file):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["file:///path/to/fastmark/plugins/opencode"]
}
```

## Workflow

1. Start a new OpenCode session.
2. Open Fastmark on your site in your browser (`Alt+Shift+M` / `Option+Shift+M`) and press **Start session** on the site.
3. Connect with `/fastmark` (or ask OpenCode to call `fastmark_connect`):
   - **Local:** `/fastmark` auto-discovers the active Fastmark bridge via `fastmark status --json` over `127.0.0.1`. If multiple sites are open, OpenCode lists them; run `/fastmark <origin>` to pick one.
   - **Remote / SSH:** paste your Fastmark tunnel link (or full handoff prompt) after `/fastmark`, or pass it to `fastmark_connect`.
4. Mark up the page in your browser and hit `S` - the connected OpenCode session automatically wakes up, inspects the screenshots, claims items, asks inline clarifying questions when needed, and resolves them.

## Slash command

The plugin registers a native `/fastmark` command that connects directly and hands any open items to the current session:

```text
/fastmark                          # auto-discover the local Fastmark session
/fastmark localhost:3000           # pick a local site by origin/substring
/fastmark https://…/s/<secret>/    # connect to a remote or OpenTunnel link
```

## Tools

| Tool | Purpose |
| --- | --- |
| `fastmark_connect` | Auto-discover local Fastmark session (or connect via `url` / `origin`) and start live watching. |
| `fastmark_disconnect` | Stop watching and disconnect this OpenCode session. |
| `fastmark_list` | List open items for the connected site. |
| `fastmark_get` | Fetch Markdown item details + native `crop.png` (and `viewport.png` with `detail: "full"`). |
| `fastmark_claim` | Claim an item so the browser pin shows "Agent working". |
| `fastmark_ask` | Ask a clarifying question inline on the pin (up to 4 quick-reply choices). |
| `fastmark_wait` | Explicit synchronous wait fallback (`GET wait`). |
| `fastmark_resolve` | Resolve an item with a summary and modified file list. |
| `fastmark_errors` | Fetch deduplicated recent browser console/runtime errors. |

## Development

```sh
npm ci
npm run dev        # tsc --watch -> dist/ (OpenCode reloads the plugin directory on change)
npm run typecheck
npm test
npm run build
npm pack --dry-run # inspect the publishable package; prepack rebuilds dist/
```

Each rebuild reloads the plugin in OpenCode; if the live watcher drops, call `fastmark_connect` again (with no arguments to auto-discover the bridge).

### Releasing

The plugin is published to npm as `opencode-fastmark`:

1. Bump `version` in `package.json`.
2. Push a tag `plugin-v<version>` matching it: `.github/workflows/plugin-release.yml` verifies the match, runs the checks and publishes with provenance.
3. npm auth uses trusted publishing (configure it on npmjs.com for this repository and the `plugin-release.yml` workflow) or an `NPM_TOKEN` secret.

Dispatching the workflow manually dry-runs `npm publish` without publishing.

OpenCode V2 loads a local plugin by directory (`file:///.../plugins/opencode`). To test against a local bridge without changing your installed app, pass the plugin's `bin` and `home` options:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "file:///path/to/fastmark/plugins/opencode",
      "options": {
        // Debug bridge and throwaway FASTMARK_HOME used by scripts/dev.*
        "bin": "/path/to/fastmark/bridge/target/debug/fastmark",
        "home": "/path/to/fastmark-dev/home"
      }
    }
  ]
}
```

Both options are optional. `bin` wins over `FASTMARK_BIN`; `home` sets `FASTMARK_HOME` for `fastmark status --json` discovery. Without them the plugin checks the installed Fastmark CLI (and, in a repo checkout, the locally built `bridge/target/{debug,release}` binary) before falling back to `fastmark` on `PATH`. An installed CLI that predates `status --json` is skipped.

To test the packaged plugin, run `npm pack`, unpack the tarball into a scratch directory, and point `plugins` at that directory.
