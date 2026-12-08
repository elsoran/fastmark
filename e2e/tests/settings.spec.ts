import { expect, test } from "@playwright/test";
import { Agent } from "../lib/agent";
import { arm, launch, overlay, waitForLink, type Env } from "../lib/harness";

let env: Env;
test.afterEach(async () => {
  await env?.close();
});

test("remapped keys work and the old key goes to the page", async () => {
  env = await launch();
  await env.sw.evaluate(async () => {
    const t = (self as unknown as { fastmarkTest: { settings(p: object): Promise<void> } }).fastmarkTest;
    const { settings } = (await chrome.storage.local.get("settings")) as { settings?: { keys?: Record<string, string> } };
    await t.settings({ keys: { ...settings?.keys, comment: "k" } });
  });
  const page = env.ctx.pages()[0] ?? (await env.ctx.newPage());
  await page.goto(env.site + "/");
  await arm(env, page);
  await page.keyboard.press("k");
  await expect(overlay(page).locator('[title="Comment (C)"]')).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await page.keyboard.press("c");
  expect(await page.evaluate(() => (window as unknown as { pageKeys: string[] }).pageKeys)).toEqual(["c"]);
});

test("other sites are asked before their errors are recorded", async () => {
  env = await launch();
  const page = env.ctx.pages()[0] ?? (await env.ctx.newPage());
  const site = env.site.replace("127.0.0.1", "shop.test");
  await page.goto(site + "/");
  await page.bringToFront();
  await arm(env, page);
  const link = await waitForLink(env);
  const root = overlay(page);
  const ask = root.getByRole("dialog", { name: "Error capture" });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Yes" }).click();
  await expect(ask).toBeHidden();
  await page.click("[data-testid=ticket-save]");
  await page.waitForTimeout(300);
  await page.keyboard.press("c");
  await page.mouse.click(300, 60);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await composer.locator("textarea").fill("Saving fails");
  await composer.locator("textarea").press("Enter");
  await expect(root.locator(".pin")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("s");
  await expect(root.getByText("Sent 1 item")).toBeVisible();
  const agent = new Agent(link);
  const [id] = Agent.ids((await agent.index()).text);
  expect((await agent.get(`items/${id}`)).text).toContain("POST /api/tickets/42 → 500");
});
