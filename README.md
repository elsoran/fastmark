# Glassmark

Mark up any live website and hand the feedback to your coding agent with one link.

Glassmark is a Chrome extension plus a small app. You comment on, pick, draw on or edit the text of a page; each item carries a screenshot, the element's context and the page's recent errors. Starting a review gives you an **agent prompt** with a temporary link. Paste it to any agent (on your computer, over SSH, or in a cloud sandbox): it reads the items, asks you questions if it needs to, makes the changes and reports back on the page.

- No agent configuration. The link serves plain Markdown and a small HTTP API; MCP is there too if you prefer it.
- Nothing runs between reviews. The link and the app stop when the session ends.
- Works in Chrome, Edge, Brave, Chromium, Vivaldi and Arc.

## Install

1. **Install the app.** macOS and Linux:

   ```sh
   curl -fsSL https://github.com/elsoran/glassmark/releases/latest/download/install.sh | sh
   ```
   Windows (PowerShell):
   ```powershell
   irm https://github.com/elsoran/glassmark/releases/latest/download/install.ps1 | iex
   ```
   The installer checks the release signature and checksums, installs the app and a pinned `cloudflared` in `~/.glassmark/bin` (Windows: `%LOCALAPPDATA%\Glassmark`), and registers it with every installed Chromium browser. It also unpacks the extension into `~/.glassmark/extension` (Windows: `%LOCALAPPDATA%\Glassmark\extension`).
2. **Load the extension.** Until the store listing exists: open your browser's extensions page (`chrome://extensions`, `edge://extensions`), turn on Developer mode, choose **Load unpacked** and pick that `extension` folder. The Welcome page opens and shows **Ready**.

**Updates.** `glassmark update` installs the latest release in place and refreshes the `extension` folder; then click **Reload** on Glassmark in the extensions page. `glassmark update --prerelease` follows prereleases from then on (`--stable` goes back). Every update is checked against the release signature, like the installer. To try a prerelease on a fresh install, run that release's own installer: replace `latest/download` in the command above with `download/v0.1.2-rc.1` (the tag you want). Each installer installs the release it came from.

## A review session

1. Open a page and click the Glassmark button, or press `Alt+Shift+G`. A session starts and the agent prompt is copied:
   `Connect to my Glassmark review session: https://….trycloudflare.com/s/…/ Read it with curl, follow the instructions there, and wait for my feedback.`
2. Paste it to your agent. The panel (`L`) shows **Agent connected** once it has read the link.
3. Mark up the page and press `S` to send. (Turn on **Live** in the panel to send each item as you save it.)
4. Pins show progress: working, a question (`?`) you answer inline, or resolved with the agent's summary. **Accept** archives an item; **Reopen** sends it back with a note.

The session ends when you close the browser, after 10 minutes without your activity (paused while the agent is working or waiting for your answer), or when you click ✕ on the toolbar, press `Alt+Shift+Q` or run `glassmark quit`. Unresolved items come back in the next session's link.

## Keys

Glassmark keys work on armed tabs when you're not typing in a field. Page shortcuts don't see them. All keys can be remapped in the panel.

| Key | Does |
|---|---|
| `M` / `Esc` | Mouse: use the page normally. `Esc` first closes whatever is open |
| `C` | Comment: click anywhere to pin a comment |
| `P` | Pick an element: `↑` parent, `↓` child, `←` `→` siblings, `Shift`+click adds elements, click or `Enter` locks |
| `D` | Draw: `F` pen, `R` box, `A` arrow, `Z` undo, `Enter` to comment, `Esc` discards |
| `T` | Text: click any text (headings, labels, links, buttons) and type the replacement; the page updates as you type. `Enter` saves, `Esc` reverts, `Tab` adds a note, `\` shows the original |
| `S` | Send drafts |
| `L` | Panel (slides over from the right) |
| `H` | Hide or show markup |
| `?` | All keys |
| `1`–`6` | Viewport presets (375, 430, 768, 1024, 1280, 1440) |
| `[` `]` / `{` `}` | Narrower or wider by 10 / 100 px |
| `O` | Swap width and height |
| `W` | Viewport toolbar: Mobile / Tablet / Desktop presets, width × height, device mode, rotate, reset |
| `0` | Restore the viewport |
| `` ` `` | Pass the next key to the page |
| `Alt+Shift+G` / `Alt+Shift+S` / `Alt+Shift+Q` | Arm or disarm the tab / send / end the session |

On an armed tab, the Glassmark toolbar button opens and closes the panel.

You can also drag the right edge of the viewport. Widths below 500 px use Chrome's page emulation; the first time, Glassmark asks for that permission in a small window and Chrome shows a bar while it's on.

## Handing off to an agent

The agent prompt is all an agent needs. The link's index lists the open items and this API (paths are relative to the link):

| | |
|---|---|
| `GET items/<id>` | Item details in Markdown, with links to its images |
| `POST items/<id>/claim` | Start work; the pin shows "agent working" |
| `POST items/<id>/ask` | `{"question": "…", "choices": ["…"]}`: ask the reviewer |
| `GET wait?timeout=45` | Wait for new items and the reviewer's answers |
| `POST items/<id>/resolve` | `{"summary": "…", "files": ["…"]}` |
| `GET errors?url=<page url>` | Recent browser errors for a page |
| `POST mcp` | The same operations as MCP tools (Streamable HTTP, JSON responses) |

**Cloud sandboxes** often only allow outbound traffic to listed domains. Allow `*.trycloudflare.com` in the sandbox's network settings, or the agent can't reach the link.

**Local only** (panel, Settings) skips the tunnel and gives an `http://127.0.0.1:…` link. Only agents on the same computer can use it.

## Privacy

- The link is public but unguessable (a new 32-byte secret each session), works only while the session is live, and its traffic passes through Cloudflare. Use Local only if screenshots must not leave your computer.
- Screenshots hide password fields. Screenshots and error capture can be turned off per site.
- Error capture records console errors, uncaught errors and failed requests (method, path without the query string, status), never bodies, headers or cookies. It's on for localhost and asks for other sites.
- Data stays in `~/.glassmark` (Windows: `%LOCALAPPDATA%\Glassmark`). Resolved items are deleted after 30 days (configurable). No telemetry. Once a day, while a session runs, the app asks GitHub for the latest release number so the panel can say when an update is out; set `GLASSMARK_NO_UPDATE_CHECK=1` to turn that off.
- Permissions: the extension works on a tab only after you arm it. "Always on for this site" asks for access to all sites, because Chrome only allows screenshots after a page loads with that access.

## Troubleshooting

```sh
glassmark doctor   # checks the app, cloudflared and each browser's registration
glassmark status   # the current session and its link
glassmark quit     # end the current session
glassmark update   # install the latest release (verified like the installer); --prerelease to follow prereleases
```

- **Welcome page says "Install the Glassmark app" after installing:** run `glassmark doctor`; it shows which browsers are registered. Reinstall with the command above if the manifest is missing or points elsewhere.
- **The agent can't open the link:** check that the session is still live (`glassmark status`). In a cloud sandbox, allow `*.trycloudflare.com`.
- **No screenshot on an item:** the tab must be in front while you save, and the site's screenshots must be on.
- **Remove everything:** `glassmark uninstall`, then remove the extension.

## Development

```sh
cd bridge && go test -race ./...                         # Go 1.27
cd extension && npm ci && npm run lint && npm run typecheck && npm test && npm run build
cd e2e && npm ci && npx playwright test                  # set CHROME to a Chrome for Testing binary
```

The e2e suite builds the app and an e2e build of the extension, registers the app with a temporary browser profile, and uses a local tunnel stub instead of Cloudflare. `docs/SPEC.md` is the specification, `docs/DECISIONS.md` records choices it left open, and `protocol/` holds the extension ⇄ app message fixtures both sides test against.

### Releases

Push a tag like `v0.1.0`, or `v0.1.2-rc.1` for a prerelease (published as a GitHub prerelease, so `releases/latest` and stable updates skip it). The release workflow builds the app for macOS, Linux and Windows, the extension zip and the install scripts, and signs `SHA256SUMS` with the release SSH key. It needs:

```sh
ssh-keygen -t ed25519 -N '' -C glassmark-release -f release_key
gh secret set RELEASE_SIGNING_KEY < release_key
gh variable set RELEASE_SIGNING_PUBKEY --body "$(cut -d' ' -f1,2 release_key.pub)"
```

The pinned `cloudflared` version is in `install/cloudflared-version`.

## Contributing and support

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately as described in [SECURITY.md](SECURITY.md). If Glassmark saves you time, you can support it on [Ko-fi](https://ko-fi.com/elsoran).

## License

MIT
