// Builds the extension: pages + service worker (ES modules), content script
// and MAIN-world error collector (IIFEs), manifest and icons. Outputs are kept
// separate so dev/e2e builds never overwrite a release build:
//   dist/       release unpacked build (pinned manifest key)
//   dist-cws/   release Chrome Web Store build (--cws, omits manifest key)
//   dist-crx/   release self-hosted CRX build (--crx, pinned key + update_url)
//   dist-dev/   development/watch build (--dev, --watch; open shadow root)
//   dist-e2e/   Playwright build (--e2e; open shadow root, all-urls permission)
import { build } from "vite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { iconPNG } from "./icons.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "src");
const e2e = process.argv.includes("--e2e");
const cws = process.argv.includes("--cws");
const crx = process.argv.includes("--crx");
const watch = process.argv.includes("--watch");
const dev = process.argv.includes("--dev") || e2e || watch;
if (cws && crx) throw new Error("--cws and --crx are separate release builds");
const out = path.join(root, cws ? "dist-cws" : crx ? "dist-crx" : e2e ? "dist-e2e" : dev ? "dist-dev" : "dist");
const crxUpdateUrl = process.env.FASTMARK_CRX_UPDATE_URL || "https://github.com/elsoran/fastmark/releases/latest/download/update.xml";
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
// Releases pass the tag (without the leading v) as FASTMARK_VERSION. Chrome's
// version is numbers only, so a prerelease like 1.0.0-rc.1 shows as version_name.
const fullVersion = process.env.FASTMARK_VERSION || pkg.version;
// Vite transforms the JSX with Oxc; no Babel or framework plugin needed.
const oxc = { jsx: { runtime: "automatic", importSource: "preact" } };
const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256, 512];
const mode = cws ? "cws" : crx ? "crx" : e2e ? "e2e" : dev ? "dev" : "release";

async function buildOnce() {
  fs.rmSync(out, { recursive: true, force: true });
  const buildId =
    process.env.FASTMARK_BUILD_ID ||
    `${fullVersion}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const define = {
    __DEV__: JSON.stringify(dev),
    __E2E__: JSON.stringify(e2e),
    __BUILD_ID__: JSON.stringify(buildId),
  };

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
  for (const s of ICON_SIZES) fs.writeFileSync(path.join(out, "icons", `${s}.png`), iconPNG(s));

  const icons = Object.fromEntries(ICON_SIZES.map((s) => [s, `icons/${s}.png`]));
  const manifest = {
    manifest_version: 3,
    name: "Fastmark",
    version: fullVersion.split("-")[0],
    ...(fullVersion.includes("-") ? { version_name: fullVersion } : {}),
    description: "Mark up any live website and hand the feedback to your coding agent.",
    minimum_chrome_version: "116",
    // Pin the extension ID for unpacked/dev/CRX installs; Chrome Web Store rejects `key`.
    ...(!cws ? { key: fs.readFileSync(path.join(root, "manifest-key.txt"), "utf8").trim() } : {}),
    // Self-hosted CRX builds check this feed for updates; the store manages its own.
    ...(crx ? { update_url: crxUpdateUrl } : {}),
    icons,
    action: { default_title: "Fastmark: open or close on this tab (Alt+Shift+M)", default_icon: icons },
    background: { service_worker: "background.js", type: "module" },
    side_panel: { default_path: "sidepanel/index.html" },
    permissions: ["activeTab", "scripting", "storage", "nativeMessaging", "notifications", "offscreen", "clipboardWrite", "sidePanel"],
    optional_host_permissions: ["<all_urls>"],
    commands: {
      arm: { suggested_key: { default: "Alt+Shift+M" }, description: "Open or close Fastmark on this tab" },
    },
  };
  // E2E builds may inject without a user gesture (tests can't click the toolbar).
  if (e2e) {
    manifest.host_permissions = ["<all_urls>"];
  }
  fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  fs.writeFileSync(
    path.join(out, "build.json"),
    JSON.stringify({ id: buildId, version: fullVersion, builtAt: new Date().toISOString(), mode }, null, 2) + "\n",
  );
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
