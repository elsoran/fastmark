// MAIN-world error collector (ARCHITECTURE.md: Captured data). Runs in the page's own world on
// allowed sites: wraps console.error/warn, listens for errors and unhandled
// rejections, and records failed fetch/XHR requests (method, URL without
// query, status). No bodies, headers or cookies. Keeps the last 50 and hands
// them to the Fastmark content script on request.
import { isRecord } from "../shared/guards";

type Entry = { type: "console" | "exception" | "rejection" | "request"; message: string; source?: string; status?: number; at: string };

declare global {
  interface Window {
    __fastmarkErrors?: boolean;
  }
}

const KEY = "__fastmarkErrors";
const now = () => new Date().toISOString();
const text = (a: unknown): string => {
  if (a instanceof Error) return `${a.name}: ${a.message}`;
  if (typeof a === "string") return a;
  try {
    return JSON.stringify(a);
  } catch {
    return String(a);
  }
};
const stripQuery = (u: string): string => {
  try {
    const x = new URL(u, location.href);
    return x.origin === location.origin ? x.pathname : `${x.origin}${x.pathname}`;
  } catch {
    return u.split(/[?#]/)[0];
  }
};

if (!window.__fastmarkErrors) {
  const buf: Entry[] = [];
  window.__fastmarkErrors = true;
  // Disarm stops buffering: the wrappers stay (removing them would be unsafe),
  // but nothing is collected or kept in page memory afterwards.
  let stopped = false;
  const push = (e: Entry) => {
    if (stopped) return;
    e.message = e.message.slice(0, 500);
    if (e.source) e.source = e.source.slice(0, 200);
    buf.push(e);
    if (buf.length > 50) buf.shift();
    window.postMessage({ __fastmark: "error", entry: e }, "*");
  };
  const frameOf = (err: unknown): string | undefined => {
    const stack = err instanceof Error ? err.stack : undefined;
    const m = stack?.split("\n").find((l) => /:\d+:\d+/.test(l) && !l.includes(KEY));
    const loc = m?.match(/\(?((?:https?:|webpack:|\/)[^()\s]+?):(\d+):\d+\)?$/);
    return loc ? `${loc[1].split("/").pop()}:${loc[2]}` : undefined;
  };

  for (const level of ["error", "warn"] as const) {
    const orig = console[level];
    console[level] = function (...args: unknown[]) {
      try {
        push({ type: "console", message: args.map(text).join(" "), source: frameOf(args.find((a) => a instanceof Error)), at: now() });
      } catch {
        /* never break the page */
      }
      return orig.apply(this, args);
    };
  }
  addEventListener("error", (e) => {
    if (!(e instanceof ErrorEvent)) return;
    push({ type: "exception", message: e.error ? text(e.error) : e.message, source: e.filename ? `${e.filename.split("/").pop()}:${e.lineno}` : undefined, at: now() });
  }, true);
  addEventListener("unhandledrejection", (e) => {
    push({ type: "rejection", message: text(e.reason), source: frameOf(e.reason), at: now() });
  });

  const origFetch = window.fetch;
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit) {
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const url = stripQuery(input instanceof Request ? input.url : String(input));
    try {
      const res = await origFetch.call(this, input, init);
      if (res.status >= 400) push({ type: "request", message: `${method} ${url}`, status: res.status, at: now() });
      return res;
    } catch (err) {
      push({ type: "request", message: `${method} ${url}`, status: 0, at: now() });
      throw err;
    }
  };

  // Extracted unbound so they can be invoked with the intercepted XHR instance.
  // oxlint-disable-next-line typescript/unbound-method
  const open = XMLHttpRequest.prototype.open;
  // oxlint-disable-next-line typescript/unbound-method
  const send = XMLHttpRequest.prototype.send;
  const meta = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    isAsync: boolean = true,
    user: string | null = null,
    password: string | null = null,
  ) {
    meta.set(this, { method: method.toUpperCase(), url: stripQuery(String(url)) });
    return open.call(this, method, url, isAsync, user, password);
  };
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const m = meta.get(this);
    if (m) {
      this.addEventListener("loadend", () => {
        if (this.status >= 400 || this.status === 0) push({ type: "request", message: `${m.method} ${m.url}`, status: this.status, at: now() });
      });
    }
    return send.call(this, body);
  };

  // The content script asks for the buffer when it starts, and stops it on disarm.
  addEventListener("message", (e) => {
    if (e.source !== window || !isRecord(e.data)) return;
    if (e.data.__fastmark === "stop") {
      stopped = true;
      buf.length = 0;
    } else if (e.data.__fastmark === "errors?") {
      window.postMessage({ __fastmark: "errors", entries: buf }, "*");
    }
  });
}
