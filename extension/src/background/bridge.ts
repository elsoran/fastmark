// Native messaging connection to the bridge. One port is one session.
import { envelope, HOST_NAME, type Envelope, type Reply, type Requests, type SessionState } from "../shared/protocol";
import { isEnvelope, isItem, isReply, isSessionState } from "../shared/guards";
import type { Item } from "../shared/item";
import type { AppStatus } from "../shared/messages";

export interface PortLike {
  postMessage(msg: unknown): void;
  disconnect(): void;
  onMessage: { addListener(cb: (msg: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

export interface BridgeEvents {
  onStatus(status: AppStatus, error?: string): void;
  onSession(state: SessionState | null): void;
  onItem(item: Item): void;
}

const MISSING = /not found|forbidden|has exited|Specified native messaging host/i;

export class Bridge {
  private port: PortLike | null = null;
  private pending = new Map<string, { resolve: (r: Reply) => void; timer: ReturnType<typeof setTimeout> }>();
  private seq = 0;
  private ready: Promise<boolean> | null = null;
  status: AppStatus = "unknown";
  session: SessionState | null = null;

  constructor(
    private connectNative: (name: string) => PortLike,
    private events: BridgeEvents,
    private lastError: () => string | undefined,
  ) {}

  get connected(): boolean {
    return this.port !== null && this.status === "ready";
  }

  /** Connect (starting a session) if not connected. Resolves true when ready. */
  connect(hello: Requests["hello"]): Promise<boolean> {
    if (this.port && this.ready) return this.ready;
    this.setStatus("connecting");
    let port: PortLike;
    try {
      port = this.connectNative(HOST_NAME);
    } catch (e) {
      this.setStatus("missing", String(e));
      return Promise.resolve(false);
    }
    this.port = port;
    port.onMessage.addListener((m) => {
      if (isEnvelope(m)) this.receive(m);
    });
    port.onDisconnect.addListener(() => this.disconnected(port));
    this.ready = this.request("hello", hello, 15000).then((r) => {
      if (r.error) {
        this.setStatus(MISSING.test(r.error) ? "missing" : "error", r.error);
        return false;
      }
      this.setStatus("ready");
      return true;
    });
    return this.ready;
  }

  /** End the session: closing the port makes the bridge exit on stdin EOF. */
  disconnect(reason = "ended"): void {
    const p = this.port;
    if (!p) return;
    this.port = null;
    this.ready = null;
    p.disconnect();
    this.failPending("disconnected");
    const prev = this.session;
    this.session = prev
      ? { ...prev, ended: true, reason, link: "", prompt: "", tunnel: "off", deadLinks: [...(prev.deadLinks ?? []), ...(prev.link ? [prev.link] : [])] }
      : null;
    this.events.onSession(this.session);
    this.setStatus("unknown");
  }

  request<K extends keyof Requests>(type: K, payload: Requests[K], timeoutMs = 30000): Promise<Reply> {
    const port = this.port;
    if (!port) return Promise.resolve({ error: "not connected" });
    const id = `r${++this.seq}`;
    return new Promise<Reply>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ error: "timed out" });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      try {
        port.postMessage(envelope(type, id, payload));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ error: String(e) });
      }
    });
  }

  private receive(e: Envelope): void {
    if (!e || e.v !== 1) return;
    if (e.id && this.pending.has(e.id)) {
      const p = this.pending.get(e.id)!;
      this.pending.delete(e.id);
      clearTimeout(p.timer);
      p.resolve(isReply(e.payload) ? e.payload : {});
      return;
    }
    switch (e.type) {
      case "session.state":
        if (!isSessionState(e.payload)) return;
        this.session = e.payload;
        this.events.onSession(this.session);
        if (this.session.ended) this.disconnect(this.session.reason);
        break;
      case "item.update":
        if (isItem(e.payload)) this.events.onItem(e.payload);
        break;
    }
  }

  private disconnected(port: PortLike): void {
    if (this.port !== port) return;
    const err = this.lastError();
    const wasReady = this.status === "ready";
    this.port = null;
    this.ready = null;
    this.failPending(err ?? "disconnected");
    if (!wasReady && err) {
      this.setStatus(MISSING.test(err) ? "missing" : "error", err);
    } else {
      this.setStatus("unknown");
    }
    if (this.session && !this.session.ended) {
      const prev = this.session;
      this.session = { ...prev, ended: true, reason: prev.reason ?? "app closed", link: "", prompt: "", tunnel: "off", deadLinks: [...(prev.deadLinks ?? []), ...(prev.link ? [prev.link] : [])] };
      this.events.onSession(this.session);
    }
  }

  private failPending(error: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve({ error });
      this.pending.delete(id);
    }
  }

  private setStatus(s: AppStatus, err?: string): void {
    this.status = s;
    this.events.onStatus(s, err);
  }
}
