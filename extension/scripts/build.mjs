// Builds the extension into dist/ (or dist-cws/ with --cws): pages + service
// worker (ES modules), content script and MAIN-world error collector (IIFEs),
// manifest and icons. Supports --dev, --e2e, --cws (omits manifest key for
// Chrome Web Store), and --watch for rapid local iteration.
import { build } from "vite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { iconPNG } from "./icons.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "src");
const e2e = process.argv.includes("--e2e");
const cws = process.argv.includes("--cws");
const watch = process.argv.includes("--watch");
const dev = process.argv.includes("--dev") || e2e || watch;
const out = path.join(root, cws ? "dist-cws" : "dist");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
// Vite transforms the JSX with Oxc; no Babel or framework plugin needed.
const oxc = { jsx: { runtime: "automatic", importSource: "preact" } };
const define = { __DEV__: JSON.stringify(dev), __E2E__: JSON.stringify(e2e) };

async function buildOnce() {
  fs.rmSync(out, { recursive: true, force: true });

  await build({
    root: src,
    configFile: false,
    logLevel: "warn",
    oxc,
    define,
    build: {
      outDir: out,
      emptyOutDir: false,
      minify: !dev,
      sourcemap: dev ? "inline" : false,
      modulePreload: false,
      rollupOptions: {
        input: {
          sidepanel: path.join(src, "sidepanel/index.html"),
          welcome: path.join(src, "welcome/index.html"),
          offscreen: path.join(src, "offscreen/index.html"),
          permit: path.join(src, "permit/index.html"),
          background: path.join(src, "background/index.ts"),
        },
        output: {
          entryFileNames: (c) => (c.name === "background" ? "background.js" : "assets/[name]-[hash].js"),
        },
      },
    },
  });

  for (const [entry, file] of [
    ["content/index.tsx", "content.js"],
    ["main-world/errors.ts", "errors.js"],
  ]) {
    await build({
      configFile: false,
      logLevel: "warn",
      oxc,
      define: { ...define, "process.env.NODE_ENV": JSON.stringify(dev ? "development" : "production") },
      build: {
        outDir: out,
        emptyOutDir: false,
        minify: !dev,
        sourcemap: dev ? "inline" : false,
        lib: { entry: path.join(src, entry), formats: ["iife"], name: "fastmark", fileName: () => file },
        rollupOptions: { output: { extend: true } },
      },
    });
  }

  fs.mkdirSync(path.join(out, "icons"), { recursive: true });
  for (const s of [16, 32, 48, 128]) fs.writeFileSync(path.join(out, "icons", `${s}.png`), iconPNG(s));

  const icons = { 16: "icons/16.png", 32: "icons/32.png", 48: "icons/48.png", 128: "icons/128.png" };
  // Releases pass the tag (without the leading v) as FASTMARK_VERSION. Chrome's
  // version is numbers only, so a prerelease like 1.0.0-rc.1 shows as version_name.
  const fullVersion = process.env.FASTMARK_VERSION || pkg.version;
  const manifest = {
    manifest_version: 3,
    name: "Fastmark",
    version: fullVersion.split("-")[0],
    ...(fullVersion.includes("-") ? { version_name: fullVersion } : {}),
    description: "Mark up any live website and hand the feedback to your coding agent.",
    minimum_chrome_version: "116",
    // Pin the extension ID for unpacked/dev installs; Chrome Web Store rejects `key`.
    ...(!cws ? { key: fs.readFileSync(path.join(root, "manifest-key.txt"), "utf8").trim() } : {}),
    icons,
    action: { default_title: "Fastmark: arm this tab, or open its panel (Alt+Shift+G turns it off)", default_icon: icons },
    background: { service_worker: "background.js", type: "module" },
    permissions: ["activeTab", "scripting", "storage", "nativeMessaging", "notifications", "offscreen", "clipboardWrite"],
    // The overlay frames the panel page in its slide-over. A framed panel renders
    // only with its tab's token (src/shared/panel.ts), so other sites get a blank page.
    web_accessible_resources: [{ resources: ["sidepanel/index.html"], matches: ["<all_urls>"] }],
    optional_permissions: ["debugger"],
    optional_host_permissions: ["<all_urls>"],
    commands: {
      arm: { suggested_key: { default: "Alt+Shift+G" }, description: "Arm or disarm Fastmark on this tab" },
      send: { suggested_key: { default: "Alt+Shift+S" }, description: "Send drafts" },
      "end-session": { suggested_key: { default: "Alt+Shift+Q" }, description: "End the review session" },
    },
  };
  // E2E builds may inject without a user gesture (tests can't click the toolbar).
  if (e2e) {
    manifest.host_permissions = ["<all_urls>"];
    manifest.permissions.push("debugger");
    manifest.optional_permissions = [];
  }
  fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  const mode = cws ? "cws" : e2e ? "e2e" : dev ? "dev" : "release";
  console.log(`built ${mode} extension → ${path.relative(process.cwd(), out)}`);
}

await buildOnce();

if (watch) {
  let timer;
  let running = false;
  let queued = false;
  const trigger = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (running) {
        queued = true;
        return;
      }
      running = true;
      try {
        await buildOnce();
      } catch (err) {
        console.error(err);
      } finally {
        running = false;
        if (queued) {
          queued = false;
          trigger();
        }
      }
    }, 120);
  };
  fs.watch(src, { recursive: true }, trigger);
  console.log("watching extension/src for changes…");
}
