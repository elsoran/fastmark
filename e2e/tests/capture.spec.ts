import { expect, test } from "@playwright/test";
import { Agent } from "../lib/agent";
import { arm, startSession, launch, openSite, overlay, waitForLink, type Env } from "../lib/harness";

let env: Env;
test.beforeEach(async () => {
  env = await launch();
});
test.afterEach(async () => {
  await env?.close();
});

function pngSize(buf: Buffer): { w: number; h: number } {
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

test("items carry a cropped PNG and the page's recent errors", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  const root = overlay(page);

  // Make the page fail: console.error + a 500 from fetch with a query string.
  await page.click("[data-testid=ticket-save]");
  await page.evaluate(() => Promise.reject(new Error("async boom")).catch(() => {}));
  await page.evaluate(() => setTimeout(() => Promise.reject(new Error("unhandled boom"))));
  await page.waitForTimeout(300);

  await page.keyboard.press("c");
  const btn = (await page.getByTestId("ticket-save").boundingBox())!;
  await page.mouse.click(btn.x + 10, btn.y + 10);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await composer.locator("textarea").fill("Saving throws; fix the error");
  await composer.locator("textarea").press("Enter");
  // The overlay is hidden during capture, so wait for the pin rather than the composer.
  await expect(root.locator(".pin")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("s");
  await expect(root.getByText("Sent 1 item")).toBeVisible();

  const agent = new Agent(link);
  const [id] = Agent.ids((await agent.index()).text);
  const details = (await agent.get(`items/${id}`)).text;
  expect(details).toContain(`Images: items/${id}/crop.png`);
  expect(details).toMatch(/Errors \(last 60s\): <page>.*POST \/api\/tickets\/42 → 500/);
  expect(details).toContain("TypeError: Cannot read properties of undefined (reading 'priority')");
  expect(details).toContain("unhandled boom");
  expect(details).not.toContain("token=secret");

  const img = await fetch(`${link}items/${id}/crop.png`);
  expect(img.headers.get("content-type")).toBe("image/png");
  const { w, h } = pngSize(Buffer.from(await img.arrayBuffer()));
  // 600×400 CSS px around the point, at the device pixel ratio, clamped to the viewport.
  expect(Math.max(w, h)).toBeLessThanOrEqual(1600);
  expect(w).toBeGreaterThan(200);
  expect(h).toBeGreaterThan(100);

  const errs = (await agent.get(`errors?url=${encodeURIComponent(env.site + "/")}`)).text;
  expect(errs).toContain("POST /api/tickets/42 → 500");
});

test("password fields are redacted in screenshots", async () => {
  const page = await openSite(env);
  await page.evaluate(() => {
    const i = document.createElement("input");
    i.type = "password";
    i.id = "pw";
    i.value = "hunter2hunter2";
    i.style.cssText = "position:fixed;left:100px;top:300px;width:300px;height:40px;font-size:28px;background:#fff;color:#000;border:0";
    document.body.append(i);
  });
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  const root = overlay(page);
  // Plain screenshot of the field for comparison.
  const plain = await page.screenshot({ clip: { x: 100, y: 300, width: 300, height: 40 } });
  await page.keyboard.press("c");
  await page.mouse.click(250, 280);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await composer.locator("textarea").fill("Check the password field");
  await composer.locator("textarea").press("Enter");
  // The overlay is hidden during capture, so wait for the pin rather than the composer.
  await expect(root.locator(".pin")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("s");
  await expect(root.getByText("Sent 1 item")).toBeVisible();
  const agent = new Agent(link);
  const [id] = Agent.ids((await agent.index()).text);
  const shot = Buffer.from(await (await fetch(`${link}items/${id}/crop.png`)).arrayBuffer());
  await test.info().attach("crop.png", { body: shot, contentType: "image/png" });
  // The crop is 600×400 around (250,280), clamped to x ≥ 0 → (0,80) 550×400; the field sits at (100,220) in it.
  const cropped = await page.evaluate(async ({ b64, plainB64 }) => {
    const load = (src: string) => new Promise<HTMLImageElement>((r, j) => { const i = new Image(); i.onload = () => r(i); i.onerror = () => j(new Error("bad image")); i.src = src; });
    const a = await load(`data:image/png;base64,${b64}`);
    const p = await load(`data:image/png;base64,${plainB64}`);
    const k = devicePixelRatio; // image px per CSS px (zoom is 1); the crop may be trimmed at any edge
    const c = document.createElement("canvas");
    c.width = p.naturalWidth;
    c.height = p.naturalHeight;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(a, 100 * k, 220 * k, 300 * k, 40 * k, 0, 0, c.width, c.height);
    const got = ctx.getImageData(0, 0, c.width, c.height).data;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(p, 0, 0);
    const want = ctx.getImageData(0, 0, c.width, c.height).data;
    // Count dark (text) pixels in each: the redacted one must have far fewer crisp glyph pixels.
    const dark = (d: Uint8ClampedArray) => { let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 80 && d[i + 1] < 80 && d[i + 2] < 80) n++; return n; };
    return { redacted: dark(got), plain: dark(want) };
  }, { b64: shot.toString("base64"), plainB64: plain.toString("base64") });
  await test.info().attach("plain.png", { body: plain, contentType: "image/png" });
  expect(cropped.plain).toBeGreaterThan(50);
  expect(cropped.redacted).toBeLessThan(cropped.plain / 4);
});
