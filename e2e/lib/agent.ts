// A scripted agent that only knows the handoff link, like a CLI agent with curl.
export class Agent {
  constructor(public base: string) {}

  async get(path: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string; type: string }> {
    const r = await fetch(this.base + path, { headers });
    return { status: r.status, text: await r.text(), type: r.headers.get("content-type") ?? "" };
  }

  async post(path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
    const r = await fetch(this.base + path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" } });
    return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, unknown> };
  }

  index() {
    return this.get("");
  }

  async wait(timeout = 10): Promise<{ items: { id: string; comment: string; status: string }[]; replies: { id: string; question?: string; reply: string }[]; cursor: number }> {
    const r = await this.get(`wait?timeout=${timeout}`);
    return JSON.parse(r.text);
  }

  /** Item IDs listed in the index. */
  static ids(index: string): string[] {
    return [...index.matchAll(/^\d+\. ([0-9A-HJKMNP-TV-Z]{26}) ·/gm)].map((m) => m[1]);
  }
}
