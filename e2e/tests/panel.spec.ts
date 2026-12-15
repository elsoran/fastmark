import { expect, test } from "@playwright/test";
import { EXTENSION_ID, arm, launch, openPanel, openPanelTab, openSite, overlay, waitForLink, type Env } from "../lib/harness";

let env: Env;
test.beforeEach(async () => {
  env = await launch();
});
test.afterEach(async () => {
  await env?.close();
});

test("opening Fastmark shows the panel docked on the right and keeps keys from the page", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await waitForLink(env);
  const panel = await openPanel(env, page);
  // Connected, the session folds into a labeled pill; clicking shows the prompt card.
  await expect(panel.getByTestId("session-card")).toBeHidden();
  await panel.getByTestId("session-indicator").click();
  await expect(panel.getByTestId("agent-prompt")).toBeVisible();
  await expect(panel.getByRole("button", { name: "End session" })).toBeVisible();

  const box = await overlay(page).getByTestId("slideover").boundingBox();
  const width = page.viewportSize()?.width ?? (await page.evaluate(() => innerWidth));
  expect(box!.x + box!.width).toBeGreaterThan(width - 20);
  expect(box!.x).toBeGreaterThan(width / 3);

  // Typing in the panel never reaches the page's key handlers.
  await panel.getByRole("button", { name: "Live" }).click();
  await page.keyboard.type("cs");
  expect(await page.evaluate(() => (window as unknown as { pageKeys: string[] }).pageKeys)).toEqual([]);

  // Esc on the page switches tools without closing Fastmark.
  await page.mouse.click(30, 400);
  await page.keyboard.press("c");
  await page.keyboard.press("Escape");
  await expect(overlay(page).getByTestId("slideover")).toHaveAttribute("data-open", "");

  // Close button on the panel bar closes Fastmark completely.
  await overlay(page).getByTestId("panel-bar").getByRole("button", { name: "Close Fastmark" }).click();
  await expect(overlay(page)).toHaveCount(0);
});

test("the streamlined menu navigates and Close Fastmark disarms the tab", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await waitForLink(env);
  const panel = await openPanel(env, page);
  await panel.getByRole("button", { name: "Menu" }).click();
  await expect(panel.getByText("No marks yet")).toHaveCount(0);
  await panel.getByRole("button", { name: /^Settings/ }).click();
  await expect(panel.getByText(/Local only/)).toBeVisible();
  await page.keyboard.press("Escape");
  await panel.getByRole("button", { name: /^Shortcuts/ }).click();
  await expect(panel.getByText(/Open or close Fastmark/)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(panel.getByTestId("panel-menu")).toHaveCount(0);
  await expect(panel.getByText("No marks yet")).toBeVisible();
  await panel.getByRole("button", { name: "Menu" }).click();
  await panel.getByRole("button", { name: "Close Fastmark" }).click();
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
  await panel.getByTestId("session-indicator").click();
  await expect(panel.getByTestId("agent-prompt")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Close Fastmark" })).toHaveCount(0);
});

test("the panel window moves, resizes, docks left or right, and persists across reloads", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await waitForLink(env);
  await openPanel(env, page);
  const root = overlay(page);
  const win = root.getByTestId("slideover");
  const bar = root.getByTestId("panel-bar");

  // Dock left snaps cleanly to the left edge.
  await bar.getByRole("button", { name: "Dock left" }).click();
  await expect(win).toHaveAttribute("data-side", "left");
  const leftBox = (await win.boundingBox())!;
  expect(leftBox.x).toBeLessThan(20);

  // Drag the bar into the middle: the window floats where it's dropped.
  const b = (await bar.boundingBox())!;
  await page.mouse.move(b.x + 40, b.y + 10);
  await page.mouse.down();
  await page.mouse.move(260, 120, { steps: 6 });
  await page.mouse.up();
  await expect(win).toHaveAttribute("data-floating", "");
  const moved = (await win.boundingBox())!;
  expect(Math.abs(moved.x - 220)).toBeLessThan(6);
  expect(Math.abs(moved.y - 110)).toBeLessThan(6);

  // Drag the corner: it resizes.
  const c = (await root.getByTestId("panel-resize").boundingBox())!;
  await page.mouse.move(c.x + 8, c.y + 8);
  await page.mouse.down();
  await page.mouse.move(c.x + 8 + 60, c.y + 8 - 100, { steps: 6 });
  await page.mouse.up();
  const resized = (await win.boundingBox())!;
  expect(Math.round(resized.width - moved.width)).toBe(60);
  expect(Math.round(moved.height - resized.height)).toBe(100);

  // Reload: Fastmark reopens with the panel in the same place.
  await expect.poll(() => env.sw.evaluate((origin) => chrome.storage.local.get(`fm.panelWin:${origin}`), new URL(env.site).origin)).toMatchObject({
    [`fm.panelWin:${new URL(env.site).origin}`]: { box: { width: Math.round(resized.width) } },
  });
  await page.reload();
  await expect(overlay(page).getByTestId("slideover")).toHaveAttribute("data-open", "");
  const again = (await overlay(page).getByTestId("slideover").boundingBox())!;
  expect(Math.abs(again.x - resized.x)).toBeLessThan(4);
  expect(Math.abs(again.width - resized.width)).toBeLessThan(4);

  // Dock right returns it to the right edge.
  await overlay(page).getByRole("button", { name: "Dock right" }).click();
  await expect(overlay(page).getByTestId("slideover")).toHaveAttribute("data-side", "right");
  await expect(overlay(page).getByTestId("slideover")).not.toHaveAttribute("data-floating", "");
});
