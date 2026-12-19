import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Agent } from "../lib/agent";
import { arm, buildAll, launch, openPanel, openSite, overlay, registerHost, session, startSession, tabIdOf, waitForLink, type Env } from "../lib/harness";

let env: Env;
test.afterEach(async () => {
  await env?.close();
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function pids(env: Env): { bridge: number; stub: number } {
  const rt = JSON.parse(fs.readFileSync(path.join(env.home, "run", "session.json"), "utf8")) as { pid: number };
  const stub = Number(fs.readFileSync(path.join(env.home, "stub.pid"), "utf8").trim());
  return { bridge: rt.pid, stub };
}

async function linkIsDead(link: string): Promise<boolean> {
  try {
    const r = await fetch(link, { signal: AbortSignal.timeout(3000) });
    return r.status >= 400;
  } catch {
    return true;
  }
}

/** Leave one unresolved item so the next session's link must list it. */
async function leaveOpenItem(page: Page): Promise<void> {
  const root = overlay(page);
  await page.keyboard.press("c");
  await page.mouse.click(300, 60);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await composer.locator("textarea").fill("Still open across sessions");
  await composer.locator("textarea").press("Enter");
  await expect(root.locator(".pin")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("s");
  await expect(root.getByText("Sent 1 item")).toBeVisible();
}

async function expectEnded(env: Env, link: string, p: { bridge: number; stub: number }): Promise<void> {
  await expect.poll(() => linkIsDead(link)).toBe(true);
  await expect.poll(() => alive(p.bridge), { timeout: 10_000 }).toBe(false);
  await expect.poll(() => alive(p.stub), { timeout: 10_000 }).toBe(false);
  expect(fs.existsSync(path.join(env.home, "run", "session.json"))).toBe(false);
}

/** Re-open the extension on the tab and check the new session lists the open item. */
async function reopen(env: Env, page: Page, old: string): Promise<void> {
  const id = await tabIdOf(env, page);
  await env.sw.evaluate((tabId) => (self as unknown as { fastmarkTest: { toggleArm(id: number): Promise<void> } }).fastmarkTest.toggleArm(tabId), id);
  await page.locator("fastmark-root").waitFor({ state: "detached" });
  await arm(env, page);
  await startSession(env, page);
  await expect.poll(async () => (await session(env))?.link ?? "").not.toBe(old);
  const link = await waitForLink(env);
  expect(link).not.toBe(old);
  expect((await new Agent(link).index()).text).toContain("Still open across sessions");
  expect((await session(env))?.prompt).toContain(link);
}

test("welcome page finds the app without a reload once it's installed", async () => {
  env = await launch({ register: false });
  const welcome = env.ctx.pages().find((p) => p.url().includes("/welcome/")) ?? (await env.ctx.waitForEvent("page", (p) => p.url().includes("/welcome/")));
  await expect(welcome.getByRole("heading", { name: "Install the Fastmark app" })).toBeVisible();
  await expect(welcome.getByTestId("install-command")).toContainText(process.platform === "win32" ? "install.ps1 | iex" : "install.sh | sh");
  registerHost(env);
  await expect(welcome.getByTestId("ready")).toBeVisible({ timeout: 10_000 });
  // The check didn't start a session.
  expect(fs.existsSync(path.join(env.home, "run", "session.json"))).toBe(false);
});

test("detects on-disk extension and bridge changes and offers Restart Fastmark", async () => {
  env = await launch();
  const page = await openSite(env);
  await arm(env, page);
  await expect.poll(async () => (await session(env))?.tunnel).toBe("up");

  const extDir = path.join(env.home, "extension");
  fs.mkdirSync(extDir, { recursive: true });
  fs.writeFileSync(path.join(extDir, "build.json"), JSON.stringify({ id: "new-disk-build" }));
  await expect.poll(async () => (await session(env))?.extensionUpdate, { timeout: 10_000 }).toBe(true);

  const panel = await openPanel(env, page);
  await expect(panel.getByTestId("update-banner")).toBeVisible();
  await expect(panel.getByTestId("restart-fastmark")).toBeVisible();
  await expect(panel.getByTestId("update-banner")).toContainText("Extension files were updated on disk");

  const bridge = buildAll().bridge;
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(bridge, future, future);
  await expect.poll(async () => (await session(env))?.bridgeUpdate, { timeout: 10_000 }).toBe(true);
  await expect(panel.getByTestId("update-banner")).toContainText("bridge was updated on disk");
});

test("bridge opens the tunnel first, then Start session creates the site link and copies the prompt", async () => {
  env = await launch();
  await env.ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await openSite(env);
  await arm(env, page);
  // The bridge and tunnel warm up automatically, but no review session starts yet.
  await expect.poll(async () => (await session(env))?.tunnel).toBe("up");
  const before = await session(env);
  expect(before?.started).toBe(false);
  expect(before?.link).toBe("");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("");

  const panel = await openPanel(env, page);
  await expect(panel.getByTestId("start-session-card")).toBeVisible();
  await panel.getByTestId("start-session").click();
  const link = await waitForLink(env);
  await expect(overlay(page).getByText("Agent prompt copied")).toBeVisible();
  const origin = new URL(page.url()).origin;
  const s = await session(env);
  const siteLink = s?.sites?.[origin]?.link;
  expect(siteLink).toBeTruthy();
  expect(siteLink).toMatch(/\/s\/[A-Za-z0-9_-]{43}\/$/);
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toBe(`Connect to my Fastmark review session: ${siteLink} Read it with curl, follow the instructions there, and wait for my feedback.`);
});

test("End session in the panel, then a fresh session with the open item", async () => {
  env = await launch();
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  await leaveOpenItem(page);
  const p = pids(env);
  const panel = await openPanel(env, page);
  await panel.getByTestId("session-indicator").click();
  await panel.getByRole("button", { name: "End session" }).click();
  await expect(overlay(page).locator(".toast", { hasText: "Session ended" })).toBeVisible();
  await expectEnded(env, link, p);
  await reopen(env, page, link);
});

test("Alt+Shift+Q ends the session", async () => {
  env = await launch();
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  await leaveOpenItem(page);
  const p = pids(env);
  await env.sw.evaluate(() => (self as unknown as { fastmarkTest: { command(n: string): Promise<void> } }).fastmarkTest.command("end-session"));
  await expectEnded(env, link, p);
  await reopen(env, page, link);
});

test("fastmark quit ends the session", async () => {
  env = await launch();
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  await leaveOpenItem(page);
  const p = pids(env);
  execFileSync(buildAll().bridge, ["quit"], { env: { ...process.env, FASTMARK_HOME: env.home } });
  await expectEnded(env, link, p);
  await expect.poll(async () => (await session(env))?.ended ?? true).toBe(true);
  await reopen(env, page, link);
});

test("quitting the browser ends the session", async () => {
  env = await launch();
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  const p = pids(env);
  await env.ctx.close();
  await expectEnded(env, link, p);
});

test("Local only gives a loopback link and starts no tunnel", async () => {
  env = await launch({ settings: { localOnly: true } });
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  expect(link).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/s\/[A-Za-z0-9_-]{43}\/$/);
  expect((await session(env))!.localOnly).toBe(true);
  expect(fs.existsSync(path.join(env.home, "stub.pid"))).toBe(false);
  expect((await new Agent(link).index()).text).toContain("0 open items");
});
