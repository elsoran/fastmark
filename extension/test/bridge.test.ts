import { describe, expect, it } from "vitest";
import { Bridge, type PortLike } from "../src/background/bridge";
import type { Item } from "../src/shared/item";

class FakePort implements PortLike {
  sent: unknown[] = [];
  private msg: ((m: unknown) => void)[] = [];
  private disc: (() => void)[] = [];
  disconnected = false;
  postMessage(m: unknown) {
    this.sent.push(m);
  }
  disconnect() {
    this.disconnected = true;
  }
  onMessage = { addListener: (cb: (m: unknown) => void) => this.msg.push(cb) };
  onDisconnect = { addListener: (cb: () => void) => this.disc.push(cb) };
  emit(m: unknown) {
    this.msg.forEach((cb) => cb(m));
  }
  drop() {
    this.disc.forEach((cb) => cb());
  }
}

const hello = { version: "t", settings: { idleMinutes: 10, allowQuestions: true, localOnly: false, retentionDays: 30 } };

const item: Item = {
  id: "I",
  kind: "comment",
  status: "sent",
  comment: "Fix it",
  site: "https://example.test",
  url: "https://example.test/",
  title: "Example",
  viewport: { width: 1280, height: 800, dpr: 1, zoom: 1, emulated: false, mobile: false, colorScheme: "light" },
  targets: [],
  anchor: { selector: "body", docPoint: { x: 0, y: 0 } },
  screenshots: [],
  errors: [],
  thread: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function setup(lastError?: string) {
  const port = new FakePort();
  const events = { status: [] as string[], sessions: [] as unknown[], items: [] as unknown[] };
  const b = new Bridge(() => port, {
    onStatus: (s) => events.status.push(s),
    onSession: (s) => events.sessions.push(s),
    onItem: (i) => events.items.push(i),
  }, () => lastError);
  return { b, port, events };
}

describe("Bridge", () => {
  it("handshakes, correlates replies and forwards pushes", async () => {
    const { b, port, events } = setup();
    const ready = b.connect(hello);
    expect(port.sent[0]).toMatchObject({ v: 1, type: "hello", id: "r1", payload: hello });
    port.emit({ v: 1, type: "hello", id: "r1", payload: { ok: true } });
    expect(await ready).toBe(true);
    expect(b.connected).toBe(true);
    port.emit({ v: 1, type: "session.state", payload: { sessionId: "s", started: true, link: "https://x/s/y/", prompt: "p", tunnel: "up", localOnly: false, agentConnected: false, ended: false } });
    expect(b.session?.link).toBe("https://x/s/y/");
    port.emit({ v: 1, type: "item.update", payload: item });
    expect(events.items).toEqual([item]);
    const p = b.request("item.send", { ids: ["I"] });
    port.emit({ v: 1, type: "item.send", id: "r2", payload: { ok: true, sent: ["I"] } });
    expect(await p).toEqual({ ok: true, sent: ["I"] });
    port.emit({ v: 2, type: "item.update", payload: { ...item, id: "ignored" } });
    expect(events.items).toHaveLength(1);
  });

  it("reports a missing app", async () => {
    const { b, port, events } = setup("Specified native messaging host not found.");
    const ready = b.connect(hello);
    port.drop();
    expect(await ready).toBe(false);
    expect(events.status.at(-1)).toBe("missing");
  });

  it("marks the session ended and the link dead when the port drops", async () => {
    const { b, port } = setup();
    const ready = b.connect(hello);
    port.emit({ v: 1, type: "hello", id: "r1", payload: { ok: true } });
    await ready;
    port.emit({ v: 1, type: "session.state", payload: { sessionId: "s", started: true, link: "L", prompt: "p", tunnel: "up", localOnly: false, agentConnected: false, ended: false } });
    port.drop();
    expect(b.session).toMatchObject({ ended: true, link: "", deadLinks: ["L"] });
    expect(b.connected).toBe(false);
  });

  it("ends the session by closing the port", async () => {
    const { b, port } = setup();
    const ready = b.connect(hello);
    port.emit({ v: 1, type: "hello", id: "r1", payload: { ok: true } });
    await ready;
    b.disconnect();
    expect(port.disconnected).toBe(true);
    expect(b.connected).toBe(false);
  });
});
