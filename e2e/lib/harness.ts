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
export const EXTENSION_ID = "aflgfjllgfpgcapimgbblemfebaifbfj";
const HOST = "dev.fastmark.bridge";

export interface Env {
  ctx: BrowserContext;
  sw: Worker;
  site: string;
  home: string;
  udd: string;
  close(): Promise<void>;
}

let built = false;
export function buildAll(): { bridge: string; stub: string; ext: string } {
  const bin = path.join(os.tmpdir(), "fastmark-e2e-bin");
  const bridge = path.join(bin, `fastmark${exe}`);
  const stub = path.join(bin, `tunnelstub${exe}`);
  const ext = path.join(repo, "extension", "dist");
  if (!built && !process.env.E2E_SKIP_BUILD) {
    fs.mkdirSync(bin, { recursive: true });
    execFileSync("go", ["build", "-o", bridge, "./cmd/fastmark"], { cwd: path.join(repo, "bridge"), stdio: "inherit" });
    execFileSync("go", ["build", "-o", stub, "./cmd/tunnelstub"], { cwd: path.join(repo, "bridge"), stdio: "inherit" });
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

/** Remove the native host registration (Windows keeps it in the registry, shared between runs). */
export function unregister(udd: string): void {
  fs.rmSync(path.join(udd, "NativeMessagingHosts"), { recursive: true, force: true });
  if (process.platform === "win32") {
    try {
      execFileSync("reg", ["delete", `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST}`, "/f"], { stdio: "ignore" });
    } catch {
      /* not there */
    }
  }
}

export function registerHost(env: Env): void {
  register(env.udd, buildAll().bridge);
}

function register(udd: string, bridge: string, extensionId = EXTENSION_ID): void {
  const manifest = JSON.stringify({ name: HOST, description: "Fastmark bridge (test)", path: bridge, type: "stdio", allowed_origins: [`chrome-extension://${extensionId}/`] });
  const dir = path.join(udd, "NativeMessagingHosts");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${HOST}.json`);
  fs.writeFileSync(file, manifest);
  if (process.platform === "win32") {
    // Spike 1: Chrome for Testing reads the Google\Chrome key on Windows.
    execFileSync("reg", ["add", `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST}`, "/ve", "/t", "REG_SZ", "/d", file, "/f"]);
  }
}

export async function launch(opts: { extensionId?: string; settings?: Record<string, unknown>; env?: Record<string, string>; register?: boolean } = {}): Promise<Env> {
  const { bridge, stub, ext } = buildAll();
  const udd = fs.mkdtempSync(path.join(os.tmpdir(), "gm-udd-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "gm-home-"));
  if (opts.register === false) unregister(udd);
  else register(udd, bridge, opts.extensionId);
  const fixtures = await serveFixtures();
  const ctx = await chromium.launchPersistentContext(udd, {
    executablePath: process.env.CHROME || undefined,
    headless: process.env.HEADED ? false : true,
    viewport: null,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--window-size=1280,900", "--host-resolver-rules=MAP *.test 127.0.0.1"],
    env: {
      ...process.env,
      FASTMARK_HOME: home,
      FASTMARK_CLOUDFLARED: stub,
      FASTMARK_TUNNEL_STUB: "1",
      TUNNELSTUB_PIDFILE: path.join(home, "stub.pid"),
      ...opts.env,
    } as Record<string, string>,
  });
  let [sw] = ctx.serviceWorkers();
  sw ??= await ctx.waitForEvent("serviceworker");
  if (opts.settings) {
    // Through the service worker, so its in-memory settings change too.
    await sw.evaluate((s) => (self as unknown as { fastmarkTest: { settings(p: object): Promise<void> } }).fastmarkTest.settings(s), opts.settings);
  }
  return {
    ctx,
    sw,
    site: fixtures.url,
    home,
    udd,
    async close() {
      await ctx.close().catch(() => {});
      fixtures.close();
    },
  };
}

export async function openSite(env: Env, pathname = "/"): Promise<Page> {
  const page = env.ctx.pages().find((p) => p.url() === "about:blank") ?? (await env.ctx.newPage());
  await page.goto(env.site + pathname);
  await page.bringToFront();
  return page;
}

export async function tabIdOf(env: Env, page: Page): Promise<number> {
  const url = page.url();
  return env.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)!.id!, url);
}

export async function arm(env: Env, page: Page): Promise<void> {
  const id = await tabIdOf(env, page);
  // The welcome tab opens on install and takes focus; captures need the page in front.
  await page.bringToFront();
  await env.sw.evaluate((tabId) => (self as unknown as { fastmarkTest: { toggleArm(id: number): Promise<void> } }).fastmarkTest.toggleArm(tabId), id);
  await page.locator("fastmark-root").waitFor({ state: "attached" });
}

export async function session(env: Env): Promise<{ link: string; prompt: string; tunnel: string; agentConnected: boolean; ended: boolean; reason?: string } | null> {
  return env.sw.evaluate(() => (self as unknown as { fastmarkTest: { session(): unknown } }).fastmarkTest.session() as never);
}

export async function waitForLink(env: Env): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const s = await session(env);
    if (s?.link && !s.ended) return s.link;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("no session link");
}

/** Open the in-page slide-over panel (L) on an armed tab and return its frame. */
export async function openPanel(_env: Env, page: Page): Promise<FrameLocator> {
  await page.bringToFront();
  const slide = overlay(page).getByTestId("slideover");
  if ((await slide.count()) === 0 || (await slide.getAttribute("data-open")) === null) await page.keyboard.press("l");
  await expect(slide).toHaveAttribute("data-open", "");
  // Wait for the slide-in to finish so clicks land where the buttons end up.
  await expect.poll(() => slide.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
  const frame = slide.frameLocator("iframe");
  await expect(frame.getByTestId("session-card").or(frame.getByTestId("session-indicator")).first()).toBeVisible();
  return frame;
}

/** The panel as a plain extension tab, pinned to a page's tab. */
export async function openPanelTab(env: Env, page: Page): Promise<Page> {
  const id = await tabIdOf(env, page);
  const panel = await env.ctx.newPage();
  await panel.goto(`chrome-extension://${EXTENSION_ID}/sidepanel/index.html?tab=${id}`);
  await page.bringToFront();
  return panel;
}

/** The overlay's shadow root is open in e2e builds. */
export function overlay(page: Page) {
  return page.locator("fastmark-root");
}
