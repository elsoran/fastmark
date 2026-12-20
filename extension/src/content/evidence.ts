// Screenshots and errors attached to new items (ARCHITECTURE.md: Captured data).
import { isCapturedError, isRecord } from "../shared/guards";
import type { CapturedError, Item, Rect, Viewport } from "../shared/item";
import { rpc } from "./rpc";

export interface Shot {
  role: "crop" | "before" | "after" | "viewport";
  dataUrl: string;
  width: number;
  height: number;
}

export interface Evidence {
  screenshots: Shot[];
  errors: CapturedError[];
}

// ---------- errors from the MAIN-world collector ----------

const errors: CapturedError[] = [];
let listening = false;

export function listenForErrors(): void {
  if (listening) return;
  listening = true;
  addEventListener("message", (e) => {
    if (e.source !== window) return;
    const d: unknown = e.data;
    if (!isRecord(d)) return;
    if (d.__fastmark === "error" && isCapturedError(d.entry)) add([d.entry]);
    if (d.__fastmark === "errors" && Array.isArray(d.entries)) add(d.entries);
  });
  window.postMessage({ __fastmark: "errors?" }, "*");
}

function add(list: unknown[]): void {
  for (const e of list) {
    if (!isCapturedError(e)) continue;
    if (errors.some((x) => x.at === e.at && x.message === e.message)) continue;
    errors.push({ type: e.type, message: e.message.slice(0, 500), source: e.source?.slice(0, 200), status: typeof e.status === "number" ? e.status : undefined, at: e.at });
  }
  errors.sort((a, b) => (a.at < b.at ? -1 : 1));
  while (errors.length > 50) errors.shift();
}

/** Errors from the 60 seconds before `at`. */
export function recentErrors(at = Date.now()): CapturedError[] {
  return errors.filter((e) => {
    const t = Date.parse(e.at);
    return t <= at && at - t <= 60_000;
  });
}

// ---------- screenshots ----------

let viewportZoom = 1;
export function setZoom(z: number): void {
  viewportZoom = z || 1;
}

export function currentViewport(): Viewport {
  const de = document.documentElement;
  return {
    width: innerWidth,
    height: innerHeight,
    dpr: devicePixelRatio,
    zoom: viewportZoom,
    emulated: false,
    mobile: false,
    colorScheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    scrollX: Math.round(scrollX),
    scrollY: Math.round(scrollY),
    scrollWidth: Math.round(de?.scrollWidth || innerWidth),
    scrollHeight: Math.round(de?.scrollHeight || innerHeight),
  };
}

const PAD = 24;

/** Crop for a target box (+24px), or 600×400 around a point; viewport coords, clamped. */
export function cropRect(target: DOMRect | Rect | null, point: { x: number; y: number } | null, vw = innerWidth, vh = innerHeight): Rect {
  let r: Rect;
  if (target) {
    const t = "left" in target ? { x: target.left, y: target.top, width: target.width, height: target.height } : target;
    r = { x: t.x - PAD, y: t.y - PAD, width: t.width + 2 * PAD, height: t.height + 2 * PAD };
  } else {
    const p = point ?? { x: vw / 2, y: vh / 2 };
    r = { x: p.x - 300, y: p.y - 200, width: 600, height: 400 };
  }
  const x = Math.max(0, r.x);
  const y = Math.max(0, r.y);
  return { x, y, width: Math.max(1, Math.min(vw, r.x + r.width) - x), height: Math.max(1, Math.min(vh, r.y + r.height) - y) };
}

/** Regions to pixelate: visible password inputs, including open shadow roots and same-origin iframes. */
export function redactions(): Rect[] {
  const out: Rect[] = [];
  const visit = (root: ParentNode, dx: number, dy: number): void => {
    for (const el of root.querySelectorAll("*")) {
      if (el instanceof HTMLInputElement && el.type === "password") {
        const r = el.getBoundingClientRect();
        const left = r.left + dx;
        const top = r.top + dy;
        if (r.width && r.height && top + r.height > 0 && left + r.width > 0 && top < innerHeight && left < innerWidth) {
          out.push({ x: left - 2, y: top - 2, width: r.width + 4, height: r.height + 4 });
        }
      } else if (el instanceof HTMLIFrameElement) {
        let doc: Document | null = null;
        try {
          doc = el.contentDocument;
        } catch {
          doc = null;
        }
        if (doc) {
          const fr = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          visit(
            doc,
            dx + fr.left + el.clientLeft + (parseFloat(cs.paddingLeft) || 0),
            dy + fr.top + el.clientTop + (parseFloat(cs.paddingTop) || 0),
          );
        }
      }
      if (el.shadowRoot) visit(el.shadowRoot, dx, dy);
    }
  };
  visit(document, 0, 0);
  return out;
}

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

let hiding = 0;
let shownVisibility = "";
/** Overlay elements hidden for captures in progress, with how many captures hide each. */
const hidden = new Map<HTMLElement | SVGElement, { count: number; prev: string }>();

function overlaps(a: DOMRect, r: Rect): boolean {
  return a.width > 0 && a.height > 0 && a.right > r.x && a.bottom > r.y && a.left < r.x + r.width && a.top < r.y + r.height;
}

/** Hide the overlay parts inside the crop, so the rest (toolbar, panel, other pins) doesn't blink. */
function hideIn(root: ShadowRoot, rect: Rect, keep: HTMLElement | null | undefined): (HTMLElement | SVGElement)[] {
  const out: (HTMLElement | SVGElement)[] = [];
  for (const el of root.querySelectorAll<HTMLElement | SVGElement>("*")) {
    if (keep && (el === keep || keep.contains(el))) continue;
    const box = el.getBoundingClientRect();
    if (el instanceof HTMLStyleElement || !overlaps(box, rect)) continue;
    // Full-viewport layers (pins, drawings, the click catcher): hide what's in them, not the layer.
    if (box.left <= 0 && box.top <= 0 && box.right >= innerWidth && box.bottom >= innerHeight && el !== keep) continue;
    const h = hidden.get(el);
    if (h) h.count++;
    else hidden.set(el, { count: 1, prev: el.style.visibility });
    el.style.visibility = "hidden";
    out.push(el);
  }
  return out;
}

function unhide(els: (HTMLElement | SVGElement)[]): void {
  for (const el of els) {
    const h = hidden.get(el);
    if (!h || --h.count > 0) continue;
    el.style.visibility = h.prev;
    hidden.delete(el);
  }
}

/**
 * Capture the visible tab and crop. Fastmark UI is hidden during capture,
 * except an element passed in `keep` (draw strokes being captured). With the
 * overlay's `root`, only the parts that overlap the crop are hidden.
 */
export async function screenshot(
  host: HTMLElement,
  rect: Rect,
  opts: { keep?: HTMLElement | null; mark?: { x: number; y: number }; root?: ShadowRoot | null; includeViewport?: boolean } = {},
): Promise<(Omit<Shot, "role"> & { viewport?: Omit<Shot, "role"> }) | null> {
  // Captures can overlap (a before-shot still running when another starts):
  // hide once, restore when the last one finishes. Only overlay pieces inside
  // the requested crop are hidden; hiding the whole viewport for the context
  // shot made the toolbar and pins blink visibly after every mark.
  const parts = opts.root ? hideIn(opts.root, rect, opts.keep) : null;
  if (!parts) {
    if (hiding++ === 0) shownVisibility = host.style.visibility;
    host.style.visibility = "hidden";
  }
  const prevKeep = opts.keep?.style.visibility;
  if (opts.keep) opts.keep.style.visibility = "visible";
  try {
    await frame();
    await frame();
    const r = await rpc<{
      dataUrl?: string;
      width?: number;
      height?: number;
      viewport?: Omit<Shot, "role">;
      error?: string;
    }>({
      t: "capture",
      req: {
        rect,
        viewportWidth: innerWidth,
        redact: redactions(),
        ...(opts.mark ? { mark: opts.mark } : {}),
        ...(opts.includeViewport ? { includeViewport: true } : {}),
      },
    });
    if (!r?.dataUrl) {
      if (__DEV__) console.warn("fastmark: screenshot skipped:", r?.error);
      return null;
    }
    return { dataUrl: r.dataUrl, width: r.width!, height: r.height!, ...(r.viewport ? { viewport: r.viewport } : {}) };
  } finally {
    if (opts.keep) opts.keep.style.visibility = prevKeep ?? "";
    if (parts) unhide(parts);
    else if (--hiding === 0) host.style.visibility = shownVisibility;
  }
}

export interface EvidenceOptions {
  host: HTMLElement;
  screenshots: boolean;
  point: { x: number; y: number } | null;
  target: Element | null;
  keep?: HTMLElement | null;
  /** The overlay's shadow root: hide only what overlaps the crop. */
  root?: ShadowRoot | null;
  createdAt?: number;
  /** Crop around this viewport rect (+24px) instead of the target's box. */
  rect?: Rect;
}

export async function collectEvidence(item: Item, o: EvidenceOptions): Promise<Evidence> {
  const out: Evidence = { screenshots: [], errors: recentErrors(o.createdAt ?? Date.now()) };
  if (!o.screenshots) return out;
  const box = o.rect ?? (item.kind === "comment" ? null : o.target?.getBoundingClientRect() ?? null);
  // A comment's crop is centred on the click; ring that point so the agent sees exactly where it was.
  const mark = item.kind === "comment" && !o.rect && o.point ? o.point : undefined;
  const shot = await screenshot(o.host, cropRect(box, o.point), { keep: o.keep, mark, root: o.root, includeViewport: true });
  if (shot) {
    out.screenshots.push({ role: "crop", dataUrl: shot.dataUrl, width: shot.width, height: shot.height });
    if (shot.viewport) out.screenshots.push({ role: "viewport", ...shot.viewport });
  }
  return out;
}
