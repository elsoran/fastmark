import { expect, test } from "@playwright/test";
import { Agent } from "../lib/agent";
import { arm, launch, openSite, overlay, waitForLink, type Env } from "../lib/harness";

let env: Env;
test.beforeEach(async () => {
  env = await launch();
});
test.afterEach(async () => {
  await env?.close();
});

const inner = (page: import("@playwright/test").Page) => page.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, coarse: matchMedia("(pointer: coarse)").matches }));

test("presets below 500px emulate; steps, exact device, and restore", async () => {
  const page = await openSite(env);
  await arm(env, page);
  const link = await waitForLink(env);
  const root = overlay(page);
  const bar = root.getByRole("toolbar", { name: "Glassmark" });
  const start = await inner(page);

  await page.keyboard.press("1");
  await expect.poll(async () => (await inner(page)).w).toBe(375);
  await expect(bar).toHaveAttribute("data-viewport", "emulated");
  await page.keyboard.press("]");
  await expect.poll(async () => (await inner(page)).w).toBe(385);
  await page.keyboard.press("[");
  await expect.poll(async () => (await inner(page)).w).toBe(375);

  // A comment made while emulated records it and still gets a screenshot.
  await page.keyboard.press("c");
  await page.mouse.click(120, 60);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await composer.locator("textarea").fill("Heading wraps on phones");
  await composer.locator("textarea").press("Enter");
  await expect(root.locator(".pin")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("s");
  await expect(root.getByText("Sent 1 item")).toBeVisible();
  const agent = new Agent(link);
  const [id] = Agent.ids((await agent.index()).text);
  const details = (await agent.get(`items/${id}`)).text;
  expect(details).toMatch(/viewport 375×\d+ @1x, emulated/);
  expect(details).toContain(`Images: items/${id}/crop.png`);

  // W: the viewport toolbar. Width typed by hand, then device mode (pixel ratio, touch, mobile layout).
  await page.keyboard.press("w");
  const vbar = root.getByRole("toolbar", { name: "Viewport" });
  await expect(vbar.getByRole("spinbutton", { name: "Width" })).toHaveValue("375");
  await vbar.getByRole("spinbutton", { name: "Width" }).fill("390");
  await vbar.getByRole("spinbutton", { name: "Width" }).press("Enter");
  await expect.poll(async () => (await inner(page)).w).toBe(390);
  await vbar.getByRole("button", { name: "Device mode" }).click();
  await expect.poll(() => inner(page)).toMatchObject({ w: 390, dpr: 3, coarse: true });
  await expect(bar).toHaveAttribute("data-viewport", "device");

  // 0 restores the original viewport and ends emulation.
  await page.keyboard.press("0");
  await expect.poll(() => inner(page)).toMatchObject({ w: start.w, dpr: start.dpr, coarse: false });
  await expect(bar).toHaveAttribute("data-viewport", "native");
  expect(await page.evaluate(() => (window as unknown as { pageKeys: string[] }).pageKeys)).toEqual([]);
});

test("wide widths render inside the tab without resizing the window", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await waitForLink(env);
  const bar = overlay(page).getByRole("toolbar", { name: "Glassmark" });
  const windowSize = () => env.sw.evaluate(async () => (await chrome.windows.getAll()).map((w) => [w.width, w.height, w.left, w.top, w.state]));
  const before = await windowSize();
  const start = await inner(page);
  // 1440 is wider than the test window: emulated and scaled down to fit.
  await page.keyboard.press("6");
  await expect.poll(async () => (await inner(page)).w).toBe(1440);
  await expect(bar).toHaveAttribute("data-viewport", "emulated");
  await page.keyboard.press("3");
  await expect.poll(async () => (await inner(page)).w).toBe(768);
  expect(await windowSize()).toEqual(before);
  await page.keyboard.press("0");
  await expect.poll(async () => (await inner(page)).w).toBe(start.w);
  await expect(bar).toHaveAttribute("data-viewport", "native");
});

test("viewport toolbar: presets with heights, typed size, rotate and reset", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await waitForLink(env);
  const root = overlay(page);
  const start = await inner(page);
  await root.getByRole("button", { name: "Viewport sizes" }).click();
  const vbar = root.getByRole("toolbar", { name: "Viewport" });
  await expect(vbar).toBeVisible();

  await vbar.getByRole("button", { name: "Mobile" }).click();
  await expect.poll(() => inner(page)).toMatchObject({ w: 375, h: 667, dpr: 3, coarse: true });
  await expect(vbar.getByRole("button", { name: "Mobile" })).toHaveAttribute("aria-pressed", "true");
  await expect(vbar.getByRole("spinbutton", { name: "Height" })).toHaveValue("667");

  await vbar.getByRole("button", { name: "Rotate" }).click();
  await expect.poll(() => inner(page)).toMatchObject({ w: 667, h: 375 });

  await vbar.getByRole("button", { name: "Desktop" }).click();
  await expect.poll(() => inner(page)).toMatchObject({ w: 1280, h: 800, dpr: start.dpr, coarse: false });

  await vbar.getByRole("spinbutton", { name: "Width" }).fill("500");
  await vbar.getByRole("spinbutton", { name: "Height" }).fill("600");
  await vbar.getByRole("spinbutton", { name: "Height" }).press("Enter");
  await expect.poll(() => inner(page)).toMatchObject({ w: 500, h: 600 });

  await vbar.getByRole("button", { name: "Reset" }).click();
  await expect.poll(() => inner(page)).toMatchObject({ w: start.w, h: start.h });
  await vbar.getByRole("button", { name: "Close viewport toolbar" }).click();
  await expect(vbar).toBeHidden();
});
