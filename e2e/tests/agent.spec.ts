import { expect, test } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { arm, startSession, launch, openPanel, openSite, overlay, waitForLink, type Env } from "../lib/harness";

let env: Env;
test.beforeEach(async () => {
  env = await launch();
});
test.afterEach(async () => {
  await env?.close();
});

type ToolResult = { content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[]; isError?: boolean };

async function mcp(link: string): Promise<{ client: Client; call(name: string, args?: Record<string, unknown>): Promise<ToolResult> }> {
  const client = new Client({ name: "e2e", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(link + "mcp")));
  return { client, call: async (name, args = {}) => (await client.callTool({ name, arguments: args })) as ToolResult };
}

const text = (r: ToolResult) => r.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");

async function comment(env: Env, x: number, y: number, body: string): Promise<void> {
  const page = env.ctx.pages().find((p) => p.url().startsWith(env.site))!;
  const root = overlay(page);
  const n = await root.locator(".pin").count();
  await page.keyboard.press("c");
  await page.mouse.click(x, y);
  const composer = root.getByRole("dialog", { name: "New comment" });
  await composer.locator("textarea").fill(body);
  await composer.locator("textarea").press("Enter");
  await expect(root.locator(".pin")).toHaveCount(n + 1);
  await page.keyboard.press("Escape");
}

test("an MCP client does the whole workflow, with images and a question", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  const root = overlay(page);
  await comment(env, 300, 60, "Make the title bigger");
  await page.keyboard.press("s");
  await expect(root.getByText("Sent 1 item")).toBeVisible();

  const { client, call } = await mcp(link);
  // Server instructions are the index's two instruction lines.
  const index = await (await fetch(link)).text();
  expect(client.getInstructions()).toBe(index.split("\n").slice(1, 3).join("\n"));
  const tools = (await client.listTools()).tools.map((t) => t.name).sort();
  expect(tools).toEqual(["ask", "claim", "errors", "get_feedback", "list_feedback", "resolve", "wait"]);

  const list = text(await call("list_feedback"));
  const id = /([0-9A-HJKMNP-TV-Z]{26}) · comment/.exec(list)![1];
  const got = await call("get_feedback", { id });
  expect(text(got)).toContain("Comment: Make the title bigger");
  const img = got.content.find((c) => c.type === "image");
  expect(img && img.type === "image" && img.mimeType).toBe("image/png");

  await call("claim", { id });
  await call("ask", { id, question: "32px or 40px?", choices: ["32px", "40px"] });
  const pin = root.locator(".pin");
  await expect(pin.locator(".q")).toHaveText("?");
  // Desktop notification for the question (on by default).
  await expect
    .poll(() => env.sw.evaluate(() => new Promise<string[]>((r) => chrome.notifications.getAll((n) => r(Object.keys(n))))))
    .toContain(`q-${id}`);

  // Answer with a choice from the pin's card; wait returns it.
  const waiting = call("wait", { timeout: 20 });
  await pin.click();
  const card = root.getByRole("dialog", { name: "Item" });
  await card.getByRole("button", { name: "40px" }).click();
  expect(text(await waiting)).toContain("40px");
  await expect(pin).toHaveClass(/tone-claimed/);

  await call("resolve", { id, summary: "Title is 40px now." });
  await expect(pin).toHaveClass(/tone-resolved/);
  const errs = await call("errors", { url: env.site + "/" });
  expect(errs.isError).toBeFalsy();

  // Agents can't touch unknown items.
  const bad = await call("claim", { id: "01ARZ3NDEKTSV4RRFFQ69G5FAV" });
  expect(bad.isError).toBe(true);
  await client.close();
});

test("with questions off, ask is gone from the index and the tool list", async () => {
  await env.sw.evaluate(() => (self as unknown as { fastmarkTest: { settings(p: object): Promise<void> } }).fastmarkTest.settings({ allowQuestions: false }));
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  const index = await (await fetch(link)).text();
  expect(index).not.toContain("/ask");
  const { client } = await mcp(link);
  expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("ask");
  await client.close();
});

test("accept all on the resolved tab archives every resolved item", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  await comment(env, 300, 60, "First resolved mark");
  await comment(env, 320, 130, "Second resolved mark");
  await page.keyboard.press("s");
  await expect(overlay(page).getByText("Sent 2 items")).toBeVisible();
  const { client, call } = await mcp(link);
  const ids = [
    ...new Set(
      Array.from(text(await call("list_feedback")).matchAll(/([0-9A-HJKMNP-TV-Z]{26})/g), (m) => m[1]!),
    ),
  ];
  expect(ids).toHaveLength(2);
  for (const id of ids) {
    await call("claim", { id });
    await call("resolve", { id, summary: "Fixed in the test." });
  }

  const panel = await openPanel(env, page);
  await panel.getByRole("tab", { name: "Resolved" }).click();
  await expect(panel.locator("[data-item]")).toHaveCount(2);
  await expect(panel.getByTestId("accept-all")).toBeVisible();
  await panel.getByTestId("accept-all").click();
  await expect(panel.locator("[data-item]")).toHaveCount(0);
  await expect(panel.getByTestId("accept-all")).toHaveCount(0);
  expect(text(await call("list_feedback"))).toContain("0 open items");
  await client.close();
});

test("reopen from the panel sends the item back with the note", async () => {
  const page = await openSite(env);
  await arm(env, page);
  await startSession(env, page);
  const link = await waitForLink(env);
  await comment(env, 300, 60, "Tighten the header");
  await page.keyboard.press("s");
  await expect(overlay(page).getByText("Sent 1 item")).toBeVisible();
  const { client, call } = await mcp(link);
  const id = /([0-9A-HJKMNP-TV-Z]{26}) · comment/.exec(text(await call("list_feedback")))![1];
  await call("claim", { id });
  await call("resolve", { id, summary: "Header padding is 8px." });

  const panel = await openPanel(env, page);
  const row = panel.locator(`[data-item="${id}"]`);
  await panel.getByRole("tab", { name: "Resolved" }).click();
  await expect(row).toContainText("Header padding is 8px.");
  await row.getByRole("button", { name: "Reopen" }).click();
  await row.locator("textarea").fill("Still too tall on mobile");
  await row.locator("textarea").press("Enter");
  await panel.getByRole("tab", { name: "Open" }).click();
  await expect(row).toContainText("Reopened");
  const details = text(await call("get_feedback", { id }));
  expect(details).toMatch(/# Item .* · reopened/);
  expect(details).toContain("Still too tall on mobile");
  await client.close();
});
