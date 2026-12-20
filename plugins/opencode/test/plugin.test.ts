import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFastmarkPlugin, parseConnectCommandArgs } from "../src/index.js";
import { extractImagePaths, normalizeSessionUrl, parseLocalStatus, type LocalStatus } from "../src/client.js";

interface RegisteredTool {
  name: string;
  execute: (
    input: unknown,
    context: unknown,
  ) => Promise<{ content?: unknown; metadata?: Record<string, unknown> }>;
}

interface RegisteredCommand {
  name: string;
  description?: string;
  execute: (input: {
    sessionID: string;
    prompt: { text: string; files?: unknown[] };
    delivery: "steer" | "queue";
  }) => Promise<void>;
}

function makePluginCtx() {
  const tools = new Map<string, RegisteredTool>();
  const commands = new Map<string, RegisteredCommand>();
  const prompt = vi.fn().mockResolvedValue({});
  const synthetic = vi.fn().mockResolvedValue({});
  const ctx = {
    location: {
      directory: "/repo",
      project: { id: "proj", directory: "/repo", canonical: "/repo" },
    },
    options: {},
    session: { prompt, synthetic },
    event: {
      subscribe: (options?: { signal?: AbortSignal }) =>
        (async function* () {
          await new Promise<void>((resolve) => {
            if (options?.signal?.aborted) {
              resolve();
              return;
            }
            options?.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
        })(),
    },
    command: {
      transform: async (callback: (editor: unknown) => void) => {
        const editor = {
          add: (c: RegisteredCommand) => commands.set(c.name, c),
        };
        callback(editor);
        return { dispose: async () => {} };
      },
    },
    tool: {
      transform: async (callback: (editor: unknown) => void) => {
        const editor = {
          add: (t: RegisteredTool) => tools.set(t.name, t),
          update: () => {},
          remove: () => {},
          list: () => [...tools.values()],
          get: (id: string) => tools.get(id),
          namespace: () => {},
        };
        callback(editor);
        return { dispose: async () => {} };
      },
    },
  };
  return { ctx, tools, commands, prompt, synthetic };
}

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

interface MockServer {
  baseUrl: string;
  pushEvent: (ev: {
    items?: Array<{ id: string; kind: string; status: string; path?: string; comment?: string }>;
    replies?: Array<{ id: string; question: string; reply: string }>;
  }) => void;
  endSession: () => void;
  close: () => Promise<void>;
  calls: Array<{ method: string; url: string; body?: string }>;
}

async function startMockFastmark(secret = "testsecret123"): Promise<MockServer> {
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  let ended = false;
  let cursor = 0;
  const queue: Array<{
    cursor: number;
    items: Array<{ id: string; kind: string; status: string; path?: string; comment?: string }>;
    replies: Array<{ id: string; question: string; reply: string }>;
  }> = [];
  let waiter: (() => void) | null = null;

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = Buffer.concat(chunks).toString("utf8");
    const rawUrl = req.url ?? "/";
    calls.push({ method: req.method ?? "GET", url: rawUrl, body: body || undefined });

    if (ended) {
      res.writeHead(410, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "session ended" }));
      return;
    }

    const prefix = `/s/${secret}/`;
    if (!rawUrl.startsWith(prefix)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }

    const rel = rawUrl.slice(prefix.length);
    const [path, qs] = rel.split("?");
    const params = new URLSearchParams(qs ?? "");

    if (path === "") {
      res.writeHead(200, { "content-type": "text/markdown" });
      res.end("# Fastmark review session\n");
      return;
    }

    if (path === "items") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          items: [
            {
              id: "item0001",
              kind: "comment",
              status: "sent",
              path: "/settings",
              comment: "Align header button",
            },
          ],
        }),
      );
      return;
    }

    if (path === "items/item0001") {
      const full = params.get("detail") === "full";
      res.writeHead(200, { "content-type": "text/markdown" });
      res.end(
        [
          "# Item item0001",
          "",
          "Comment: Align header button",
          "![crop](items/item0001/crop.png)",
          "![viewport](items/item0001/viewport.png)",
          full ? "\n## Computed styles\ndisplay: flex" : "",
        ].join("\n"),
      );
      return;
    }

    if (path === "items/item0001/crop.png" || path === "items/item0001/viewport.png") {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(TINY_PNG);
      return;
    }

    if (
      path === "items/item0001/claim" ||
      path === "items/item0001/ask" ||
      path === "items/item0001/resolve"
    ) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (path === "errors") {
      res.writeHead(200, { "content-type": "text/markdown" });
      res.end("No recent errors.\n");
      return;
    }

    if (path === "wait") {
      const timeoutSec = Number(params.get("timeout") ?? "0");
      const since = Number(params.get("since") ?? String(cursor));
      const deliver = () => {
        const ready = queue.filter((e) => e.cursor > since);
        const items = ready.flatMap((e) => e.items);
        const replies = ready.flatMap((e) => e.replies);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ items, replies, cursor }));
      };
      if (timeoutSec === 0 || queue.some((e) => e.cursor > since)) {
        deliver();
        return;
      }
      const timer = setTimeout(() => {
        waiter = null;
        if (!res.writableEnded) deliver();
      }, Math.min(timeoutSec * 1000, 1500));
      waiter = () => {
        clearTimeout(timer);
        waiter = null;
        if (!res.writableEnded) deliver();
      };
      req.on("close", () => {
        clearTimeout(timer);
        if (waiter) waiter = null;
      });
      return;
    }

    res.writeHead(404);
    res.end("not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("failed to bind");
  const baseUrl = `http://127.0.0.1:${addr.port}/s/${secret}/`;

  return {
    baseUrl,
    calls,
    pushEvent(ev) {
      cursor += 1;
      queue.push({
        cursor,
        items: ev.items ?? [],
        replies: ev.replies ?? [],
      });
      waiter?.();
    },
    endSession() {
      ended = true;
      waiter?.();
    },
    async close() {
      waiter?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function makeToolCtx(sessionID = "sess-1") {
  return {
    sessionID,
    messageID: "msg-1",
    agent: "build",
    id: "call-1",
    signal: new AbortController().signal,
    progress: vi.fn().mockResolvedValue(undefined),
  };
}

describe("opencode-fastmark helpers", () => {
  it("normalizes direct URLs and pasted handoff prompts", () => {
    expect(normalizeSessionUrl("http://127.0.0.1:51234/s/abc_123")).toBe(
      "http://127.0.0.1:51234/s/abc_123/",
    );
    expect(
      normalizeSessionUrl(
        "Connect to my Fastmark review session: https://demo.trycloudflare.com/s/xyz-987/ Read it with curl.",
      ),
    ).toBe("https://demo.trycloudflare.com/s/xyz-987/");
  });

  it("extracts crop only in lean mode and crop + viewport in full mode, ignoring external or traversal links", () => {
    const md = [
      "![crop](items/a/crop.png)",
      "![vp](items/a/viewport.png)",
      "Images: items/a/crop.png · items/a/viewport.png",
      "![evil](https://evil.example/leak.png)",
      "![traversal](items/../secret.png)",
      "[plain link](items/a/other.png)",
    ].join("\n");
    expect(extractImagePaths(md, "lean")).toEqual(["items/a/crop.png"]);
    expect(extractImagePaths(md, "full")).toEqual(["items/a/crop.png", "items/a/viewport.png"]);
  });

  it("parses status --json and rejects legacy human output", () => {
    expect(
      parseLocalStatus('{"active":true,"localLink":"http://127.0.0.1:1/s/abc/"}'),
    ).toMatchObject({ active: true, localLink: "http://127.0.0.1:1/s/abc/" });
    expect(parseLocalStatus('{"active":false}')).toEqual({ active: false });
    expect(parseLocalStatus("Session running (pid 42)\nLink: http://127.0.0.1/s/abc/")).toBeNull();
    expect(parseLocalStatus("No review session is running.")).toBeNull();
    expect(parseLocalStatus("{not json")).toBeNull();
  });

  it("parses /fastmark arguments into a remote URL or local site origin", () => {
    expect(parseConnectCommandArgs("")).toEqual({});
    expect(parseConnectCommandArgs("  https://demo.trycloudflare.com/s/xyz-987/  ")).toEqual({
      url: "https://demo.trycloudflare.com/s/xyz-987/",
    });
    expect(
      parseConnectCommandArgs(
        "Connect to my Fastmark review session: https://demo.trycloudflare.com/s/xyz-987/ Read it with curl.",
      ),
    ).toEqual({
      url: "Connect to my Fastmark review session: https://demo.trycloudflare.com/s/xyz-987/ Read it with curl.",
    });
    expect(parseConnectCommandArgs("localhost:3000")).toEqual({ origin: "localhost:3000" });
  });
});

describe("opencode-fastmark plugin", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  it("handles multisite disambiguation before connecting", async () => {
    const status: LocalStatus = {
      active: true,
      sites: [
        {
          origin: "http://localhost:3000",
          localLink: "http://127.0.0.1:1111/s/aaa/",
          link: "",
          openItems: 2,
          agentConnected: false,
        },
        {
          origin: "http://localhost:5173",
          localLink: "http://127.0.0.1:1111/s/bbb/",
          link: "",
          openItems: 1,
          agentConnected: false,
        },
      ],
    };

    const plugin = createFastmarkPlugin({ discover: async () => status });
    const { ctx, tools } = makePluginCtx();
    const cleanup = await plugin.setup(ctx as never);
    cleanups.push(async () => {
      await cleanup?.();
    });

    const res = await tools.get("fastmark_connect")!.execute({}, makeToolCtx());
    expect(typeof res.content).toBe("string");
    expect(res.content).toContain("Multiple sites are active");
    expect(res.content).toContain("http://localhost:3000");
    expect(res.content).toContain("http://localhost:5173");
  });

  it("registers /fastmark to connect directly and hand open items to the session", async () => {
    const srv = await startMockFastmark();
    cleanups.push(() => srv.close());

    const status: LocalStatus = {
      active: true,
      localBaseUrl: srv.baseUrl,
      sites: [
        {
          origin: "http://localhost:3000",
          localLink: srv.baseUrl,
          link: "",
          openItems: 1,
          agentConnected: false,
        },
      ],
    };

    const plugin = createFastmarkPlugin({
      discover: async () => status,
      watcherTimeoutSeconds: 2,
    });
    const { ctx, tools, commands, prompt, synthetic } = makePluginCtx();
    const cleanup = await plugin.setup(ctx as never);
    cleanups.push(async () => {
      await cleanup?.();
    });

    const command = commands.get("fastmark");
    expect(command?.description).toBe("Connect to the active Fastmark review session");

    await command!.execute({
      sessionID: "sess-cmd",
      prompt: { text: "" },
      delivery: "steer",
    });

    expect(prompt).not.toHaveBeenCalled();
    expect(synthetic).toHaveBeenCalledTimes(1);
    const call = synthetic.mock.calls[0]![0] as { sessionID: string; text: string; delivery: string };
    expect(call.sessionID).toBe("sess-cmd");
    expect(call.delivery).toBe("steer");
    expect(call.text).toContain("Connected to Fastmark (http://localhost:3000)");
    expect(call.text).toContain("item0001");

    const list = await tools.get("fastmark_list")!.execute({}, makeToolCtx("sess-cmd"));
    expect(list.content).toContain("item0001");
    await tools.get("fastmark_disconnect")!.execute({}, makeToolCtx("sess-cmd"));
  });

  it("lets /fastmark connect directly with a remote URL argument", async () => {
    const srv = await startMockFastmark();
    cleanups.push(() => srv.close());

    const plugin = createFastmarkPlugin({
      discover: async () => {
        throw new Error("discovery should not run when /fastmark has a URL");
      },
      watcherTimeoutSeconds: 2,
    });
    const { ctx, tools, commands, prompt, synthetic } = makePluginCtx();
    const cleanup = await plugin.setup(ctx as never);
    cleanups.push(async () => {
      await cleanup?.();
    });

    await commands.get("fastmark")!.execute({
      sessionID: "sess-url",
      prompt: { text: srv.baseUrl },
      delivery: "queue",
    });

    expect(prompt).not.toHaveBeenCalled();
    expect(synthetic).toHaveBeenCalledTimes(1);
    const call = synthetic.mock.calls[0]![0] as { sessionID: string; text: string; delivery: string };
    expect(call.sessionID).toBe("sess-url");
    expect(call.delivery).toBe("queue");
    expect(call.text).toContain(`Connected to Fastmark (${srv.baseUrl})`);
    expect(call.text).toContain("item0001");

    const list = await tools.get("fastmark_list")!.execute({}, makeToolCtx("sess-url"));
    expect(list.content).toContain("item0001");
    await tools.get("fastmark_disconnect")!.execute({}, makeToolCtx("sess-url"));
  });

  it("auto-connects, attaches screenshots in fastmark_get, and wakes session on live Chrome marks", async () => {
    const srv = await startMockFastmark();
    cleanups.push(() => srv.close());

    const status: LocalStatus = {
      active: true,
      localBaseUrl: srv.baseUrl,
      sites: [
        {
          origin: "http://localhost:3000",
          localLink: srv.baseUrl,
          link: "",
          openItems: 1,
          agentConnected: false,
        },
      ],
    };

    const plugin = createFastmarkPlugin({
      discover: async () => status,
      watcherTimeoutSeconds: 2,
    });
    const { ctx, tools, prompt, synthetic } = makePluginCtx();
    const cleanup = await plugin.setup(ctx as never);
    cleanups.push(async () => {
      await cleanup?.();
    });

    const toolCtx = makeToolCtx("sess-live");
    const connected = await tools.get("fastmark_connect")!.execute({}, toolCtx);
    expect(connected.content).toContain("Connected to Fastmark");
    expect(connected.content).toContain("item0001");

    // fastmark_get in lean mode attaches crop.png only; full mode attaches crop.png + viewport.png
    const lean = await tools.get("fastmark_get")!.execute({ id: "item0001" }, toolCtx);
    const leanContent = lean.content as Array<{ type: string; name?: string; uri?: string }>;
    const leanFiles = leanContent.filter((part) => part.type === "file");
    expect(leanFiles).toHaveLength(1);
    expect(leanFiles[0]!.name).toBe("crop.png");
    expect(leanFiles[0]!.uri).toMatch(/^data:image\/png;base64,/);

    const full = await tools.get("fastmark_get")!.execute(
      { id: "item0001", detail: "full" },
      toolCtx,
    );
    const fullContent = full.content as Array<{ type: string }>;
    expect(fullContent.filter((part) => part.type === "file")).toHaveLength(2);

    // Claim -> Ask -> Resolve
    await tools.get("fastmark_claim")!.execute({ id: "item0001" }, toolCtx);
    await tools.get("fastmark_ask")!.execute(
      { id: "item0001", question: "Keep 16px gap?", choices: ["Yes (16px)", "Use 12px"] },
      toolCtx,
    );
    await tools.get("fastmark_resolve")!.execute(
      { id: "item0001", summary: "Aligned header button", files: ["src/Header.tsx"] },
      toolCtx,
    );

    // Push a brand-new mark from Chrome and verify the background watcher wakes the connected session
    srv.pushEvent({
      items: [
        {
          id: "item0002",
          kind: "text",
          status: "sent",
          path: "/pricing",
          comment: "Change heading copy",
        },
      ],
    });

    await vi.waitFor(
      () => {
        expect(synthetic).toHaveBeenCalledTimes(1);
      },
      { timeout: 2_000 },
    );
    expect(prompt).not.toHaveBeenCalled();
    const callArg = synthetic.mock.calls[0]![0];
    expect(callArg.sessionID).toBe("sess-live");
    expect(callArg.text).toContain("item0002");
    expect(callArg.text).toContain("Change heading copy");

    await tools.get("fastmark_disconnect")!.execute({}, toolCtx);
  });
});
