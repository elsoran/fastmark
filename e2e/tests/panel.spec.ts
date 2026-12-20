import { expect, test } from "@playwright/test";
import { arm, startSession, launch, openPanel, openSite, overlay, waitForLink, type Env } from "../lib/harness";

let env: Env;
test.beforeEach(async () => {
  env = await launch();
});
test.afterEach(async () => {
  await env?.close();
});

test("side panel session pill opens/closes on click and toggles Batch/Live", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  await waitForLink(env);
  const panel = await openPanel(env, page);

  await expect(panel.getByTestId("session-card")).toBeHidden();
  await panel.getByTestId("session-indicator").click();
  await expect(panel.getByTestId("agent-prompt")).toBeVisible();
  await expect(panel.getByRole("button", { name: "End session" })).toBeVisible();

  // Clicking outside closes the session popover cleanly.
  await panel.getByRole("button", { name: "Live" }).click();
  await expect(panel.getByTestId("session-card")).toBeHidden();
});

test("panel can pop out to a window and dock back to the sidebar", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  await waitForLink(env);
  const panel = await openPanel(env, page);

  await panel.getByRole("button", { name: "Menu" }).click();
  await expect(panel.getByTestId("switch-panel-mode")).toContainText("Open in window");
  const popupPromise = env.ctx.waitForEvent("page");
  await panel.getByTestId("switch-panel-mode").click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL(/sidepanel\/index\.html\?tab=\d+&popout=1/);
  await expect(popup.getByTestId("session-indicator")).toBeVisible();
  await expect.poll(() => panel.isClosed()).toBe(true);
  const storedMode = () =>
    env.sw.evaluate(async () => ((await chrome.storage.local.get("settings")) as { settings?: { panelMode?: string } }).settings?.panelMode);
  expect(await storedMode()).toBe("popout");

  await popup.getByRole("button", { name: "Menu" }).click();
  await expect(popup.getByTestId("switch-panel-mode")).toContainText("Dock to sidebar");
  await popup.getByTestId("switch-panel-mode").click();
  await expect.poll(() => popup.isClosed()).toBe(true);
  expect(await storedMode()).toBe("sidebar");
});

test("closing a panel disarms only its own tab", async () => {
  const pageA = await openSite(env);
  await arm(env, pageA);
  const panelA = await openPanel(env, pageA);

  const pageB = await env.ctx.newPage();
  await pageB.goto(env.site + "/second/");
  await pageB.bringToFront();
  await arm(env, pageB);
  const panelB = await openPanel(env, pageB);

  // Let the 2 s "panel hidden by tab switch" suppression window expire.
  await pageB.waitForTimeout(2500);
  await panelA.close();
  await expect(overlay(pageA)).toHaveCount(0);
  await expect(overlay(pageB)).toHaveCount(1);

  await pageB.waitForTimeout(2500);
  await panelB.close();
  await expect(overlay(pageB)).toHaveCount(0);
});

test("streamlined menu navigates cleanly and Close Fastmark disarms the tab", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  await waitForLink(env);
  const panel = await openPanel(env, page);

  await panel.getByRole("button", { name: "Menu" }).click();
  await expect(panel.getByTestId("panel-menu")).toBeVisible();
  await panel.getByRole("button", { name: /^Settings/ }).click();
  await expect(panel.getByRole("radiogroup", { name: "Connection mode" })).toBeVisible();
  await panel.keyboard.press("Escape");
  await panel.getByRole("button", { name: /^Shortcuts/ }).click();
  await expect(panel.getByText(/Open or close Fastmark/)).toBeVisible();
  await panel.keyboard.press("Escape");
  await panel.keyboard.press("Escape");
  await expect(panel.getByTestId("panel-menu")).toHaveCount(0);

  await panel.getByRole("button", { name: "Menu" }).click();
  await panel.getByRole("button", { name: "Close Fastmark" }).click();
  await page.bringToFront();
  await expect(overlay(page)).toHaveCount(0);
  await page.keyboard.press("c");
  expect(await page.evaluate(() => (window as unknown as { pageKeys: string[] }).pageKeys)).toEqual(["c"]);
});
