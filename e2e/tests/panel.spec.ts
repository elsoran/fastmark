import { expect, test } from "@playwright/test";
import { EXTENSION_ID, arm, launch, openPanel, openPanelTab, openSite, overlay, waitForLink, type Env } from "../lib/harness";

let env: Env;
test.beforeEach(async () => {
  env = await launch();
});
test.afterEach(async () => {
  await env?.close();
});

test("the panel slides over from the right and keeps keys from the page", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await waitForLink(env);
  const panel = await openPanel(env, page);
  await expect(panel.getByTestId("agent-prompt")).toBeVisible();

  const box = await overlay(page).getByTestId("slideover").boundingBox();
  const width = page.viewportSize()?.width ?? (await page.evaluate(() => innerWidth));
  expect(box!.x + box!.width).toBeGreaterThan(width - 20);
  expect(box!.x).toBeGreaterThan(width / 3);

  // Typing in the panel never reaches the page's key handlers.
  await panel.getByRole("button", { name: "Live" }).click();
  await page.keyboard.type("cs");
  expect(await page.evaluate(() => (window as unknown as { pageKeys: string[] }).pageKeys)).toEqual([]);

  // Escape in the panel closes it; L reopens; the close button closes it.
  await page.keyboard.press("Escape");
  await expect(overlay(page).getByTestId("slideover")).not.toHaveAttribute("data-open", "");
  const again = await openPanel(env, page);
  // Esc on the page (switching tools) leaves the panel open.
  await page.mouse.click(30, 400);
  await page.keyboard.press("c");
  await page.keyboard.press("Escape");
  await expect(overlay(page).getByTestId("slideover")).toHaveAttribute("data-open", "");
  await again.getByRole("button", { name: "Close panel" }).click();
  await expect(overlay(page).getByTestId("slideover")).not.toHaveAttribute("data-open", "");
});

test("Turn off in the panel disarms the tab", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await waitForLink(env);
  const panel = await openPanel(env, page);
  // Turn off, site options, shortcuts and settings live in the ☰ menu; Esc closes the menu, not the panel.
  await expect(panel.getByRole("button", { name: "Turn off" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Menu" }).click();
  await expect(panel.getByTestId("panel-menu").getByText("Shortcuts")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel.getByTestId("panel-menu")).toHaveCount(0);
  await expect(overlay(page).getByTestId("slideover")).toHaveAttribute("data-open", "");
  await panel.getByRole("button", { name: "Menu" }).click();
  await panel.getByRole("button", { name: "Turn off" }).click();
  await expect(overlay(page)).toHaveCount(0);
  await page.keyboard.press("c");
  expect(await page.evaluate(() => (window as unknown as { pageKeys: string[] }).pageKeys)).toEqual(["c"]);
});

test("a page that frames the panel itself gets a blank page", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await waitForLink(env);
  await openPanel(env, page);
  await page.evaluate((id) => {
    const f = document.createElement("iframe");
    f.id = "evil";
    f.src = `chrome-extension://${id}/sidepanel/index.html?tab=1#${"0".repeat(48)}`;
    document.body.append(f);
  }, EXTENSION_ID);
  const evil = page.frameLocator("#evil");
  await expect(evil.locator("#app")).toBeAttached();
  await page.waitForTimeout(500);
  await expect(evil.locator("#app")).toBeEmpty();
});

test("the panel still works as a tab", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await waitForLink(env);
  const panel = await openPanelTab(env, page);
  await expect(panel.getByTestId("agent-prompt")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Close panel" })).toHaveCount(0);
});
