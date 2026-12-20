import { FastmarkClient, FastmarkError, type WaitResponse } from "./client.js";

export interface WatcherCallbacks {
  onUpdate: (update: WaitResponse, prompt: string) => Promise<void> | void;
  onEnded?: (reason: string) => Promise<void> | void;
  onError?: (err: unknown) => void;
}

export interface WatcherOptions {
  timeoutSeconds?: number;
  initialCursor?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

export function formatWaitPrompt(update: WaitResponse, origin?: string): string {
  const lines: string[] = [];
  const label = origin ? ` (${origin})` : "";
  lines.push(`New Fastmark browser feedback arrived${label}:`);

  if (update.items.length > 0) {
    lines.push("");
    lines.push("Items:");
    for (const it of update.items) {
      const path = it.path ? ` on ${it.path}` : "";
      const comment = it.comment ? ` — ${it.comment}` : "";
      lines.push(`- ${it.id} [${it.kind}, ${it.status}]${path}${comment}`);
    }
  }

  if (update.replies.length > 0) {
    lines.push("");
    lines.push("Reviewer replies:");
    for (const r of update.replies) {
      lines.push(`- ${r.id} (Q: ${r.question}) -> ${r.reply}`);
    }
  }

  lines.push("");
  lines.push(
    "Inspect each item with `fastmark_get`, call `fastmark_claim` before editing, ask with `fastmark_ask` if ambiguous, and finish with `fastmark_resolve`.",
  );
  return lines.join("\n");
}

export class SessionWatcher {
  private readonly client: FastmarkClient;
  private readonly callbacks: WatcherCallbacks;
  private readonly timeoutSeconds: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;

  private controller: AbortController | null = null;
  private cursor: number | undefined;
  private running = false;

  constructor(
    client: FastmarkClient,
    callbacks: WatcherCallbacks,
    options?: WatcherOptions,
  ) {
    this.client = client;
    this.callbacks = callbacks;
    this.timeoutSeconds = options?.timeoutSeconds ?? 45;
    this.cursor = options?.initialCursor;
    this.baseBackoffMs = options?.baseBackoffMs ?? 1_000;
    this.maxBackoffMs = options?.maxBackoffMs ?? 10_000;
  }

  get isRunning(): boolean {
    return this.running;
  }

  get currentCursor(): number | undefined {
    return this.cursor;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.controller = new AbortController();
    void this.loop(this.controller.signal);
  }

  stop(): void {
    this.running = false;
    if (this.controller) {
      this.controller.abort();
      this.controller = null;
    }
  }

  private async loop(signal: AbortSignal): Promise<void> {
    let backoffMs = this.baseBackoffMs;
    let localFailures = 0;
    const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(
      this.client.baseUrl,
    );
    while (this.running && !signal.aborted) {
      try {
        const res = await this.client.wait(
          { timeout: this.timeoutSeconds, since: this.cursor },
          signal,
        );
        backoffMs = this.baseBackoffMs;
        localFailures = 0;

        if (signal.aborted || !this.running) break;

        if (res.items.length > 0 || res.replies.length > 0) {
          const prompt = formatWaitPrompt(res, this.client.origin);
          await this.callbacks.onUpdate(res, prompt);
        }
        // Advance only after delivery succeeds, so a failed prompt is replayed instead of lost.
        this.cursor = res.cursor;
      } catch (err: unknown) {
        if (signal.aborted || !this.running) break;

        if (err instanceof FastmarkError && err.ended) {
          this.running = false;
          this.controller = null;
          await this.callbacks.onEnded?.("Fastmark review session ended in the browser.");
          break;
        }

        this.callbacks.onError?.(err);
        if (isLoopback && !(err instanceof FastmarkError)) {
          localFailures += 1;
          if (localFailures >= 3) {
            this.running = false;
            this.controller = null;
            await this.callbacks.onEnded?.("Local Fastmark bridge is no longer reachable.");
            break;
          }
        }
        await sleep(backoffMs, signal);
        backoffMs = Math.min(this.maxBackoffMs, backoffMs * 2);
      }
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
