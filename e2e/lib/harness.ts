// Launches Chrome for Testing with the unpacked extension and the bridge
// registered for a throwaway profile, plus a fixture site.
import { chromium, expect, type BrowserContext, type FrameLocator, type Page, type Worker } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repo = path.resolve(here, "..", "..");
const exe = process.platform === "win32" ? ".exe" : "";
export const EXTENSION_ID = "blcknldghciojbeecjpdpllheeghleoi";
const HOST = "dev.fastmark.bridge";

export interface Env {
  ctx: BrowserContext;
  sw: Worker;
  site: string;
  home: string;
  udd: string;
  /** Native-host registry value before this env touched it (Windows). */
  previousHost: string | null;
  close(): Promise<void>;
}

let built = false;
export function buildAll(): { bridge: string; stub: string; ext: string } {
  const target = path.join(repo, "bridge", "target", "debug");
  const bridge = path.join(target, `fastmark${exe}`);
  const stub = path.join(target, `tunnelstub${exe}`);
  const ext = path.join(repo, "extension", "dist-e2e");
  if (!built && !process.env.E2E_SKIP_BUILD) {
    execFileSync("cargo", ["build", "--bins"], { cwd: path.join(repo, "bridge"), stdio: "inherit" });
    execFileSync("npm", ["run", "build:e2e"], { cwd: path.join(repo, "extension"), stdio: "inherit", shell: process.platform === "win32" });
    built = true;
  }
  return { bridge, stub, ext };
}

export function serveFixtures(): Promise<{ url: string; close: () => void }> {
  const dir = path.join(here, "..", "fixtures", "site");
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname.startsWith("/api/")) {
      res.statusCode = 500;
      res.end("{}");
      return;
    }
    const file = path.join(dir, u.pathname === "/" || u.pathname.endsWith("/") ? "index.html" : path.normalize(u.pathname));
    if (!file.startsWith(dir) || !fs.existsSync(file)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader("content-type", file.endsWith(".html") ? "text/html" : "text/plain");
    res.end(fs.readFileSync(file));
  });
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => {
    const { port } = srv.address() as { port: number };
    resolve({ url: `http://127.0.0.1:${port}`, close: () => srv.close() });
  }));
}

// On Windows, Chrome for Testing reads the native-host registration from the
// shared HKCU key. Tests must snapshot it before overwriting and restore it on
// close so they never clobber a real Fastmark install.
const REG_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST}`;

function readRegisteredHost(): string | null {
  if (process.platform !== "win32") return null;
  try {
    const out = execFileSync("reg", ["query", REG_KEY, "/ve"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const line = out.split(/\r?\n/).find((l) => l.includes("REG_SZ"));
    if (!line) return null;
    const value = line.slice(line.indexOf("REG_SZ") + "REG_SZ".length).trim();
    return value && fs.existsSync(value) ? value : null;
  } catch {
    return null;
  }
}

function writeRegisteredHost(manifest: string | null): void {
  if (process.platform !== "win32") return;
  if (manifest === null) {
    try {
      execFileSync("reg", ["delete", REG_KEY, "/f"], { stdio: "ignore" });
    } catch {
      /* not registered */
    }
    return;
  }
  execFileSync("reg", ["add", REG_KEY, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"], { stdio: "ignore" });
}

function writeManifest(udd: string, bridge: string, extensionId = EXTENSION_ID): string {
  const manifest = JSON.stringify({ name: HOST, description: "Fastmark bridge (test)", path: bridge, type: "stdio", allowed_origins: [`chrome-extension://${extensionId}/`] });
  const dir = path.join(udd, "NativeMessagingHosts");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${HOST}.json`);
  fs.writeFileSync(file, manifest);
  return file;
}

/** Register the native host for an env launched with `register: false`. */
export function registerHost(env: Env): void {
  writeRegisteredHost(writeManifest(env.udd, buildAll().bridge));
}

function removeDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  } catch {
    // Chromium can hold a handle briefly on exit; leaving an empty temp dir is
    // better than failing a test.
  }
}

export async function launch(opts: { extensionId?: string; settings?: Record<string, unknown>; env?: Record<string, string>; register?: boolean } = {}): Promise<Env> {
  const { bridge, stub, ext } = buildAll();
  const udd = fs.mkdtempSync(path.join(os.tmpdir(), "fm-udd-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "fm-home-"));
  const previousHost = readRegisteredHost();
  if (opts.register === false) writeRegisteredHost(null);
  else writeRegisteredHost(writeManifest(udd, bridge, opts.extensionId));
  const fixtures = await serveFixtures();
  let ctx: BrowserContext | null = null;
  try {
    ctx = await chromium.launchPersistentContext(udd, {
      executablePath: process.env.CHROME || undefined,
      headless: process.env.HEADED ? false : true,
      viewport: null,
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--window-size=1280,900", "--host-resolver-rules=MAP *.test 127.0.0.1"],
      env: {
        ...process.env,
        FASTMARK_HOME: home,
        FASTMARK_TUNNEL_STUB_BIN: stub,
        FASTMARK_TUNNEL_STUB: "1",
        TUNNELSTUB_PIDFILE: path.join(home, "stub.pid"),
        ...opts.env,
      } as Record<string, string>,
    });
    let [sw] = ctx.serviceWorkers();
    sw ??= await ctx.waitForEvent("serviceworker");
    // Wait for the background module to finish evaluating its e2e test seam.
    for (let i = 0; i < 100; i++) {
      if (await sw.evaluate(() => typeof (self as unknown as { fastmarkTest?: unknown }).fastmarkTest === "object")) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    if (opts.settings) {
      // Through the service worker, so its in-memory settings change too.
      await sw.evaluate((s) => (self as unknown as { fastmarkTest: { settings(p: object): Promise<void> } }).fastmarkTest.settings(s), opts.settings);
    }
    const context = ctx;
    let closed = false;
    return {
      ctx: context,
      sw,
      site: fixtures.url,
      home,
      udd,
      previousHost,
      async close() {
        if (closed) return;
        closed = true;
        await context.close().catch(() => {});
        fixtures.close();
        writeRegisteredHost(previousHost);
        removeDir(udd);
        removeDir(home);
      },
    };
  } catch (err) {
    await ctx?.close().catch(() => {});
    fixtures.close();
    writeRegisteredHost(previousHost);
    removeDir(udd);
    removeDir(home);
    throw err;
  }
}

export async function openSite(env: Env, pathname = "/"): Promise<Page> {
  const page = env.ctx.pages().find((p) => p.url() === "about:blank") ?? (await env.ctx.newPage());
  await page.goto(env.site + pathname);
  await page.bringToFront();
  return page;
}

export async function tabIdOf(env: Env, page: Page): Promise<number> {
  const url = page.url();
  return env.sw.evaluate(async (u) => {
    const tabs = (await chrome.tabs.query({})).filter((t) => t.url === u);
    // Two tabs can share a URL; the one just brought to front wins.
    return (tabs.find((t) => t.active) ?? tabs[0])!.id!;
  }, url);
}

export async function arm(env: Env, page: Page): Promise<void> {
  const id = await tabIdOf(env, page);
  // The welcome tab opens on install and takes focus; captures need the page in front.
  await page.bringToFront();
  await env.sw.evaluate((tabId) => (self as unknown as { fastmarkTest: { toggleArm(id: number): Promise<void> } }).fastmarkTest.toggleArm(tabId), id);
  await page.locator("fastmark-root").waitFor({ state: "attached" });
}

export interface SessionInfo {
  sessionId: string;
  started: boolean;
  link: string;
  prompt: string;
  tunnel: string;
  localOnly: boolean;
  agentConnected: boolean;
  ended: boolean;
  reason?: string;
  bridgeUpdate?: boolean;
  sites?: Record<string, { link: string; prompt: string; agentConnected: boolean }>;
}

export async function session(env: Env): Promise<SessionInfo | null> {
  return env.sw.evaluate(() => (self as unknown as { fastmarkTest: { session(): unknown } }).fastmarkTest.session() as never);
}

/** Explicitly start the review session for an armed tab via the background test seam. */
export async function startSession(env: Env, page: Page): Promise<void> {
  const id = await tabIdOf(env, page);
  await env.sw.evaluate((tabId) => (self as unknown as { fastmarkTest: { start(id: number): Promise<void> } }).fastmarkTest.start(tabId), id);
}

export async function waitForLink(env: Env): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const s = await session(env);
    if (s?.started && s.link && !s.ended) return s.link;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("no session link");
}

/** Open the Side Panel page for an armed tab and return its Playwright Page. */
export async function openPanel(env: Env, page: Page): Promise<Page> {
  const id = await tabIdOf(env, page);
  const existing = env.ctx.pages().find((p) => p.url().includes(`/sidepanel/index.html?tab=${id}`));
  const panel = existing ?? (await env.ctx.newPage());
  if (!existing) await panel.goto(`chrome-extension://${EXTENSION_ID}/sidepanel/index.html?tab=${id}`);
  await expect(panel.getByTestId("session-indicator")).toBeVisible();
  return panel;
}

/** Alias for tests that open the panel explicitly as a tab. */
export const openPanelTab = openPanel;

/** The overlay's shadow root is open in e2e builds. */
export function overlay(page: Page) {
  return page.locator("fastmark-root");
}
