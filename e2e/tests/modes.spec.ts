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

async function sendAndRead(page: import("@playwright/test").Page, link: string): Promise<{ id: string; details: string }> {
  const root = overlay(page);
  await page.keyboard.press("Escape");
  await page.keyboard.press("s");
  await expect(root.getByText("Sent 1 item")).toBeVisible();
  const agent = new Agent(link);
  const [id] = Agent.ids((await agent.index()).text);
  return { id, details: (await agent.get(`items/${id}`)).text };
}

test("pick: hover, arrow keys to the parent, Shift+click to add, click to lock", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  const root = overlay(page);
  await page.keyboard.press("p");
  const body = (await page.locator(".card-body").boundingBox())!;
  await page.mouse.move(body.x + 20, body.y + 8);
  await expect(root.locator(".hover-label")).toHaveText(/^p\.card-body \d+×\d+$/);
  await page.keyboard.press("ArrowUp");
  await expect(root.locator(".hover-label")).toHaveText(/^div\.card \d+×\d+$/);
  await page.keyboard.press("ArrowDown");
  await expect(root.locator(".hover-label")).toHaveText(/^p\.card-body/);
  expect(await page.evaluate(() => (window as unknown as { pageKeys: string[] }).pageKeys)).toEqual([]);

  const title = (await page.locator("#title").boundingBox())!;
  await page.mouse.move(title.x + 10, title.y + 10);
  await page.keyboard.down("Shift");
  await page.mouse.click(title.x + 10, title.y + 10);
  await page.keyboard.up("Shift");
  await expect(root.locator(".hover-box.extra")).toHaveCount(1);
  await page.mouse.click(body.x + 20, body.y + 8);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await composer.locator("textarea").fill("Both should use the same font");
  await composer.locator("textarea").press("Enter");
  await expect(root.locator(".pin")).toHaveCount(1);

  const { details } = await sendAndRead(page, link);
  expect(details).toMatch(/# Item \S+ · pick · sent/);
  expect(details).toContain(".card-body");
  expect(details).toContain("#title");
  expect(details).toContain("/crop.png");
});

test("draw: strokes, undo, a comment on the drawing, hidden once resolved", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  const root = overlay(page);
  await page.keyboard.press("d");
  const drag = async (x1: number, y1: number, x2: number, y2: number) => {
    await page.mouse.move(x1, y1);
    await page.mouse.down();
    await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 4 });
    await page.mouse.move(x2, y2, { steps: 4 });
    await page.mouse.up();
  };
  await drag(100, 120, 300, 160); // pen
  await page.keyboard.press("r");
  await drag(80, 100, 320, 180);
  await page.keyboard.press("a");
  await drag(400, 300, 320, 180);
  await page.keyboard.press("z"); // undo the arrow
  await expect(root.locator(".draw-live .ink")).toHaveCount(2);
  await page.keyboard.press("Enter");
  const composer = root.getByRole("dialog", { name: "New comment" });
  await composer.locator("textarea").fill("Too much space here");
  await composer.locator("textarea").press("Enter");
  await expect(root.locator(".pin")).toHaveCount(1);
  await expect(root.locator(".draw-live .ink")).toHaveCount(0);
  await expect(root.locator(".drawing .ink")).toHaveCount(2);

  const { id, details } = await sendAndRead(page, link);
  expect(details).toMatch(/· draw · sent/);
  expect(details).toMatch(/Drawing: 2 strokes over the Target/);
  expect(details).toContain(`Images: items/${id}/crop.png`);
  // Resolved items no longer show their drawing (the pin stays).
  const agent = new Agent(link);
  await agent.post(`items/${id}/claim`);
  await agent.post(`items/${id}/resolve`, { summary: "Tightened the spacing." });
  await expect(root.locator(".drawing .ink")).toHaveCount(0);
  await expect(root.locator(".pin")).toHaveCount(1);
  // Esc in stage 1 discards.
  await page.keyboard.press("d");
  await drag(500, 400, 600, 450);
  await expect(root.locator(".draw-live .ink")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(root.locator(".draw-live .ink")).toHaveCount(0);
});

test("text: pick any text, live edit with before/after images, re-applied after a re-render, toggled with backslash", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  const root = overlay(page);
  await page.keyboard.press("t");
  // Hover shows what would be edited; a click opens the whole text.
  await page.locator("#title").hover({ position: { x: 20, y: 12 }, force: true });
  await expect(root.locator(".hover-label")).toContainText("click to edit");
  await page.locator("#title").click({ position: { x: 20, y: 12 }, force: true });
  const editor = root.getByRole("dialog", { name: "Edit text" });
  const field = editor.getByRole("textbox", { name: "Edit text" });
  await expect(field).toHaveValue("Tickets");
  await field.fill("Support tickets");
  await expect(page.locator("#title")).toHaveText("Support tickets");
  // Same box as every mark: the field, an optional note, Cancel and Save.
  await expect(editor.getByRole("button", { name: "Cancel" })).toBeVisible();
  await editor.getByRole("textbox", { name: "Note" }).fill("Say what kind of tickets these are");
  await field.press("Enter");
  await expect(editor).toBeHidden();
  await expect(root.locator(".pin")).toHaveCount(1);

  // The app re-renders the original text: the edit comes back.
  await page.evaluate(() => (window as unknown as { rerender(t?: string): void }).rerender());
  await expect(page.locator("#title")).toHaveText("Support tickets");
  // Backslash shows the original, and back.
  await page.keyboard.press("\\");
  await expect(page.locator("#title")).toHaveText("Tickets");
  await page.keyboard.press("\\");
  await expect(page.locator("#title")).toHaveText("Support tickets");

  const { id, details } = await sendAndRead(page, link);
  expect(details).toMatch(/· text · sent/);
  expect(details).toContain('Text change: <page>"Tickets"</page> → "Support tickets"');
  expect(details).toContain("Comment: Say what kind of tickets these are");
  expect(details).toContain(`Images: items/${id}/before.png · items/${id}/after.png`);

  // Changed some other way: the edit is marked stale.
  await page.evaluate(() => (window as unknown as { rerender(t?: string): void }).rerender("Inbox"));
  await expect.poll(async () => (await new Agent(link).get(`items/${id}`)).text).toMatch(/stale/i);

  // Esc reverts an edit in progress.
  await page.keyboard.press("t");
  await page.locator("#dark-text").click({ position: { x: 10, y: 8 }, force: true });
  await root.getByRole("dialog", { name: "Edit text" }).getByRole("textbox", { name: "Edit text" }).fill("Light");
  await expect(page.locator("#dark-text")).toHaveText("Light");
  await page.keyboard.press("Escape");
  await expect(page.locator("#dark-text")).toHaveText("Dark section");

  // Button labels are text too, and clicking one to edit it doesn't press it.
  const pressed = await page.evaluate(() => {
    const b = document.querySelector<HTMLButtonElement>('[data-testid="ticket-save"]')!;
    (window as unknown as { pressed: number }).pressed = 0;
    b.addEventListener("click", () => (window as unknown as { pressed: number }).pressed++);
    return 0;
  });
  await page.getByTestId("ticket-save").click({ force: true });
  const label = root.getByRole("dialog", { name: "Edit text" }).getByRole("textbox", { name: "Edit text" });
  await expect(label).toHaveValue("Save changes");
  await label.fill("Save ticket");
  await expect(page.getByTestId("ticket-save")).toHaveText("Save ticket");
  expect(await page.evaluate(() => (window as unknown as { pressed: number }).pressed)).toBe(pressed);
  await label.press("Escape");
  await expect(page.getByTestId("ticket-save")).toHaveText("Save changes");
});
