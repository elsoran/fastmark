# Changelog

## 0.1.2

- Glassmark is now **Fastmark**. Installing or updating moves your saved items to the new folder and removes the old app; then remove the old extension and load the `extension` folder from the new location (Windows: `%LOCALAPPDATA%\Fastmark\extension`).
- Viewport sizes have a toolbar at the top (`W` or the toolbar button): Mobile, Tablet and Desktop presets, width × height, Device mode, Rotate and Reset. Size changes keep working after the browser pauses the extension in the background, and failures say why.
- One editor box for every tool, notes and Reopen: same heading, field and Cancel / Save buttons.
- Panel window: drag it anywhere, resize it, pin it so it opens by itself on that site, or dock it back on the right.
- Panel: ✕ sits on the window bar, Batch/Live in the header, and a connected session shrinks to a status dot (hover for the prompt and End session). ☰ opens menu pages (This site, Shortcuts, Settings, Turn off) with a back arrow; Esc goes back.
- Text mode works like Pick: hover any text (headings, labels, links, buttons), click it, and type; the page updates as you type.
- Drawings stay on the element under them when the page moves or resizes, and disappear once their item is resolved.
- A comment on empty space in a page-wide container goes to the nearest element, and its screenshot rings the click point.
- The type chips (bug, copy, layout, style, question) are gone from the comment box; agents infer the type from the comment.
- Blur boxes and the "Also hide in screenshots" setting are gone. Password fields are still hidden in screenshots.
- Agents: resolved and accepted items stay readable; `wait` returns a cursor (`since=`) to catch up on missed updates, and each answer names its question; unknown query parameters get a clear error; the index lists status names and `?detail=full`.
- Comments and picks skip empty full-screen overlay layers (modal masks) and use what is under them.
- The toolbar and panel no longer blink when a mark is saved.
- Tunnel restarts back off further (up to 5 minutes) and stop after 8 failed tries, to go easy on Cloudflare's free service.
- `fastmark update --prerelease` follows prereleases. The installer unpacks the extension into a fixed folder, so after an update you only click Reload.

## 0.1.1

- Update notice: while a session runs, the app checks GitHub once a day and the side panel says when a newer release is out. `fastmark update` installs it after checking its signature. Rerun the installer once to get this command.
- Toolbar: modes are icon toggles; with none on, the page works as normal. The Mouse button, Send button and viewport size readout are gone (Send is in the panel and on `S`).
- Shorter text in the panel, toasts and popovers.
- Item details always show the full target selector, and selectors on deeply nested pages are much shorter.
- Every item needs a comment, and item details label it `Comment:`.
- Blur boxes no longer show their dashed outline in screenshots.
- Shortcuts no longer fire while typing in Fastmark's own fields, the panel button opens the side panel, and viewport sizes render inside the tab instead of resizing the window.

## 0.1.0

- First release.
