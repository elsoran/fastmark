import { expect, test } from "@playwright/test";
import { Agent } from "../lib/agent";
import { arm, startSession, launch, openPanel, openSite, overlay, session, waitForLink, type Env } from "../lib/harness";

let env: Env;
test.beforeEach(async () => {
  env = await launch();
});
test.afterEach(async () => {
  await env?.close();
});

test("comment, send, and a full agent round trip", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const root = overlay(page);
  await expect(root.getByRole("toolbar", { name: "Fastmark" })).toBeVisible();

  // Starting the session creates a link and prompt.
  const link = await waitForLink(env);
  const s = await session(env);
  expect(s!.prompt).toBe(`Connect to my Fastmark review session: ${link} Read it with curl, follow the instructions there, and wait for my feedback.`);
  expect(s!.tunnel).toBe("up");

  // Typing in page inputs never triggers Fastmark.
  await page.locator("#subject").click();
  await page.keyboard.type("cms");
  await expect(page.locator("#subject")).toHaveValue("cms");
  await expect(root.getByRole("button", { name: "Comment" })).toHaveAttribute("aria-pressed", "false");
  await page.locator("h1").click();

  // Fastmark keys don't reach page shortcuts; other keys do.
  await page.evaluate(() => ((window as unknown as { pageKeys: string[] }).pageKeys = []));
  await page.keyboard.press("c");
  await page.keyboard.press("x");
  expect(await page.evaluate(() => (window as unknown as { pageKeys: string[] }).pageKeys)).toEqual(["x"]);
  await expect(root.getByRole("button", { name: "Comment" })).toHaveAttribute("aria-pressed", "true");

  // Comment mode: click the card, type, Enter saves a draft pin.
  const card = page.getByTestId("card");
  const box = (await card.boundingBox())!;
  await page.mouse.click(box.x + 40, box.y + 10);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await expect(composer).toBeVisible();
  await composer.locator("textarea").fill("Card padding is cramped on mobile; match the list view.");
  await composer.locator("textarea").press("Enter");
  await expect(composer).toBeHidden();
  const pin = root.locator(".pin");
  await expect(pin).toHaveCount(1);
  await expect(pin).toHaveClass(/draft/);

  // Drafts aren't visible to agents until sent.
  const agent = new Agent(link);
  expect((await agent.index()).text).toContain("0 open items");
  await page.keyboard.press("Escape");
  await page.keyboard.press("s");
  await expect(root.getByText("Sent 1 item")).toBeVisible();
  await expect(pin).not.toHaveClass(/draft/);

  const index = await agent.index();
  expect(index.type).toContain("text/markdown");
  expect(index.text).toContain("1 open item");
  const [id] = Agent.ids(index.text);
  expect(index.text).toContain(`${id} · comment · / · Card padding is cramped on mobile; match the list view.`);
  await expect.poll(async () => (await session(env))?.agentConnected).toBe(true);

  const details = await agent.get(`items/${id}`);
  expect(details.text).toContain("Comment: Card padding is cramped on mobile; match the list view.");
  expect(details.text).toContain('[data-testid=\\"card\\"]'.replace(/\\/g, ""));

  // Claim shows "agent working" on the pin; ask shows "?" and a panel question.
  expect((await agent.post(`items/${id}/claim`)).status).toBe(200);
  await expect(pin).toHaveClass(/tone-claimed/);
  expect((await agent.post(`items/${id}/ask`, { question: "Match the list view's 16px padding?", choices: ["Yes", "Use 12px"] })).status).toBe(200);
  await expect(pin.locator(".q")).toHaveText("?");

  const panel = await openPanel(env, page);
  const q = panel.locator(`[data-item="${id}"]`);
  await expect(q).toContainText("Match the list view's 16px padding?");
  const waiting = agent.wait(20);
  await q.locator("textarea").fill("Yes, 16px");
  await q.locator("textarea").press("Enter");
  const w = await waiting;
  expect(w.replies).toEqual([{ id, question: "Match the list view's 16px padding?", reply: "Yes, 16px" }]);
  await expect(pin).toHaveClass(/tone-claimed/);

  // Resolve: the page shows the summary; Accept archives.
  expect((await agent.post(`items/${id}/resolve`, { summary: "Card padding now 16px like the list view.", files: ["Card.tsx"] })).status).toBe(200);
  await expect(pin).toHaveClass(/tone-resolved/);
  await page.bringToFront();
  await pin.click();
  const itemCard = root.getByRole("dialog", { name: "Item" });
  await expect(itemCard).toContainText("Card padding now 16px like the list view.");
  await itemCard.getByRole("button", { name: "Accept" }).click();
  await expect(pin).toHaveCount(0);
  expect((await agent.index()).text).toContain("0 open items");
});

test("reopen sends the item back with a note", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  const agent = new Agent(link);
  const root = overlay(page);
  await page.keyboard.press("c");
  await page.mouse.click(300, 60);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await composer.locator("textarea").fill("Make the title bigger");
  await page.keyboard.press("Enter");
  await expect(root.locator(".pin")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("s");
  await expect(root.getByText("Sent 1 item")).toBeVisible();
  const [id] = Agent.ids((await agent.index()).text);
  await agent.post(`items/${id}/claim`);
  await agent.post(`items/${id}/resolve`, { summary: "Title is 32px now." });
  await root.locator(".pin").click();
  const card = root.getByRole("dialog", { name: "Item" });
  await card.getByRole("button", { name: "Reopen" }).click();
  await card.locator("textarea").fill("Still too small on mobile");
  const waiting = agent.wait(20);
  await card.getByRole("button", { name: "Reopen" }).click();
  const w = await waiting;
  expect([...w.items.map((i) => i.id), ...w.replies.map((r) => r.id)]).toContain(id);
  await expect.poll(async () => (await agent.index()).text).toContain(`${id} · comment · / · Make the title bigger (reopened)`);
  expect((await agent.get(`items/${id}`)).text).toContain("reviewer: Still too small on mobile");
});

test("marking does not trigger page capture pointerdown/mousedown menu-close handlers", async () => {
  const page = await openSite(env);
  await arm(env, page);
  const root = overlay(page);
  await page.evaluate(() => {
    const menu = document.createElement("div");
    menu.id = "open-menu";
    menu.textContent = "Open menu item";
    menu.style.cssText = "position:fixed;left:300px;top:100px;width:220px;height:80px;background:#fff;border:1px solid #ccc";
    document.body.append(menu);
    (window as unknown as { menuCloses: number }).menuCloses = 0;
    for (const t of ["pointerdown", "mousedown"]) {
      document.addEventListener(
        t,
        (e) => {
          const m = document.getElementById("open-menu");
          if (m && e.target instanceof Node && !m.contains(e.target)) {
            (window as unknown as { menuCloses: number }).menuCloses += 1;
          }
        },
        true,
      );
    }
  });
  await page.keyboard.press("c");
  await page.mouse.click(320, 120);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await expect(composer).toBeVisible();
  await composer.locator("textarea").click();
  await composer.locator("textarea").fill("Keep the page menu open while marking");
  await composer.locator("textarea").press("Enter");
  await expect(root.locator(".pin")).toHaveCount(1);
  expect(await page.evaluate(() => (window as unknown as { menuCloses: number }).menuCloses)).toBe(0);
  await page.keyboard.press("Escape");
});

test("shortcut letters type normally in the comment editor even after clicking the field", async () => {
  const page = await openSite(env);
  await arm(env, page);
  const root = overlay(page);
  await page.keyboard.press("c");
  await page.mouse.click(300, 60);
  const composer = root.getByRole("dialog", { name: "New comment" });
  const field = composer.locator("textarea");
  await expect(field).toBeFocused();
  await page.keyboard.type("ht cpdt s m ? ` ");
  await field.click();
  await page.keyboard.type("ht");
  await expect(field).toHaveValue("ht cpdt s m ? ` ht");
  await field.press("Escape");
});

test("submitting a mark does not flash the toolbar during screenshot capture", async () => {
  const page = await openSite(env);
  await arm(env, page);
  const root = overlay(page);
  await page.evaluate(() => {
    const shadow = document.querySelector("fastmark-root")!.shadowRoot!;
    const toolbar = shadow.querySelector(".toolbar")!;
    (window as unknown as { toolbarHides: number }).toolbarHides = 0;
    new MutationObserver(() => {
      if (toolbar instanceof HTMLElement && toolbar.style.visibility === "hidden") {
        (window as unknown as { toolbarHides: number }).toolbarHides += 1;
      }
    }).observe(toolbar, { attributes: true, attributeFilter: ["style"] });
  });
  await page.keyboard.press("c");
  await page.mouse.click(300, 60);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await composer.locator("textarea").fill("No toolbar flash while saving");
  await composer.locator("textarea").press("Enter");
  await expect(root.locator(".pin")).toHaveCount(1);
  expect(await page.evaluate(() => (window as unknown as { toolbarHides: number }).toolbarHides)).toBe(0);
  await page.keyboard.press("Escape");
});

test("comment box stays fully inside the viewport at window edges even as it grows", async () => {
  const page = await openSite(env);
  await arm(env, page);
  const root = overlay(page);
  const vp = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  await page.keyboard.press("c");
  await page.mouse.click(vp.w - 10, vp.h - 10);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await expect(composer).toBeVisible();
  const checkInside = async () => {
    const box = (await composer.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(19);
    expect(box.y).toBeGreaterThanOrEqual(19);
    expect(box.x + box.width).toBeLessThanOrEqual(vp.w - 19);
    expect(box.y + box.height).toBeLessThanOrEqual(vp.h - 19);
  };
  await checkInside();
  const initial = (await composer.boundingBox())!;
  const field = composer.locator("textarea");
  await field.fill(Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n"));
  await checkInside();
  const grown = (await composer.boundingBox())!;
  expect(grown.height).toBeGreaterThan(initial.height + 100);
  expect(
    await field.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && getComputedStyle(el).overflowY !== "auto"),
  ).toBe(true);
  await field.press("Escape");
});

test("focusing a mark editor keeps open page menus/modals from seeing focusout", async () => {
  const page = await openSite(env);
  await arm(env, page);
  const root = overlay(page);
  await page.evaluate(() => {
    const menu = document.createElement("div");
    menu.id = "open-menu";
    menu.textContent = "Open menu";
    menu.style.cssText = "position:fixed;left:320px;top:90px;padding:8px 12px;background:#fff;border:1px solid #ccc";
    document.body.append(menu);
    (window as unknown as { menuCloses: number }).menuCloses = 0;
    document.addEventListener("focusout", () => {
      (window as unknown as { menuCloses: number }).menuCloses += 1;
    });
  });
  await page.keyboard.press("c");
  await page.mouse.click(300, 60);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await expect(composer).toBeVisible();
  await expect(composer.locator("textarea")).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { menuCloses: number }).menuCloses)).toBe(0);
  await composer.locator("textarea").fill("Keep the menu open");
  await composer.locator("textarea").press("Escape");
});

test("toolbar stays above a modal dialog", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await expect(overlay(page).getByRole("toolbar", { name: "Fastmark" })).toBeVisible();
  await page.click("#open-dialog");
  await expect(page.locator("#dlg")).toBeVisible();
  // Read the browser's top-layer order: Fastmark's stage must be last (topmost).
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  await expect
    .poll(async () => {
      const { nodeIds } = await cdp.send("DOM.getTopLayerElements");
      const names = [];
      for (const nodeId of nodeIds) {
        const { node } = await cdp.send("DOM.describeNode", { nodeId });
        const attrs = node.attributes ?? [];
        const ci = attrs.indexOf("class");
        names.push(`${node.localName}.${ci >= 0 ? attrs[ci + 1] : ""}`);
      }
      return names.filter((n) => !n.startsWith("::")).join(" < ");
    })
    .toBe("dialog. < div.stage");
});

test("hide markup and help", async () => {
  const page = await openSite(env);
  await arm(env, page);
  const root = overlay(page);
  await page.keyboard.press("?");
  await expect(root.getByRole("dialog", { name: "Fastmark keys" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(root.getByRole("dialog", { name: "Fastmark keys" })).toBeHidden();
  await page.keyboard.press("h");
  await expect(root.locator(".stage")).toHaveAttribute("data-hidden", "");
});
