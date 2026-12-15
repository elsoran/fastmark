// Pick, Draw and Text modes (ARCHITECTURE.md: Modes), and their mode-specific keys.
import { h, type JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Item, Rect, Stroke, StrokeTool } from "../shared/item";
import { isEditableTarget } from "../shared/keys";
import { elementAt, resolveSelector, shortLabel } from "./context";
import { screenshot, type Shot } from "./evidence";
import { rpc } from "./rpc";
import { saveDraft, upsert } from "./app";
import { EditorBox } from "./editor";
import { useStore, type Store } from "./store";

const PAD = 24;

// ---------- Pick ----------

function pickLabel(el: Element): string {
  const r = el.getBoundingClientRect();
  return `${shortLabel(el)} ${Math.round(r.width)}×${Math.round(r.height)}`;
}

function lockPick(store: Store, el: Element): void {
  const extra = store.state.pick.extra.filter((x) => x !== el);
  const rects = [el, ...extra].map((e) => e.getBoundingClientRect());
  const crop = union(rects.map((r) => ({ x: r.left, y: r.top, width: r.width, height: r.height })));
  const r = el.getBoundingClientRect();
  store.set({ draft: { el, x: r.left, y: r.top, kind: "pick", comment: "", extra, crop }, openItem: null });
}

function Box({ el, label, extra }: { el: Element; label?: boolean; extra?: boolean }) {
  const r = el.getBoundingClientRect();
  const top = r.top > 22 ? r.top - 20 : r.bottom + 2;
  return h(
    "div",
    null,
    h("div", { class: `hover-box${extra ? " extra" : ""}`, style: { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` } }),
    label ? h("div", { class: "hover-label", style: { left: `${Math.max(0, r.left)}px`, top: `${top}px` } }, pickLabel(el)) : null,
  );
}

export function PickLayer({ store }: { store: Store }) {
  const s = useStore(store);
  const { el, extra } = s.pick;
  const locked = s.draft?.kind === "pick";
  const hoverRaf = useRef(0);
  const hoverPt = useRef<{ x: number; y: number } | null>(null);
  const flushedPt = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => () => cancelAnimationFrame(hoverRaf.current), []);
  const boxes: JSX.Element[] = [];
  for (const x of extra) boxes.push(h(Box, { el: x, extra: true }));
  const cur = locked ? s.draft!.el : el;
  if (cur) boxes.push(h(Box, { el: cur, label: !locked }));
  return h(
    "div",
    null,
    locked
      ? null
      : h("div", {
          class: "capture pick",
          onPointerMove: (e: PointerEvent) => {
            hoverPt.current = { x: e.clientX, y: e.clientY };
            if (hoverRaf.current) return;
            hoverRaf.current = requestAnimationFrame(() => {
              hoverRaf.current = 0;
              const pt = hoverPt.current;
              if (!pt) return;
              flushedPt.current = pt;
              const t = elementAt(pt.x, pt.y, store.host);
              if (t !== store.state.pick.el) store.set((st) => ({ pick: { ...st.pick, el: t } }));
            });
          },
          onPointerDown: (e: PointerEvent) => e.preventDefault(),
          onClick: (e: MouseEvent) => {
            e.preventDefault();
            const pending = hoverRaf.current !== 0;
            if (pending) {
              cancelAnimationFrame(hoverRaf.current);
              hoverRaf.current = 0;
            }
            const last = flushedPt.current;
            const moved = !last || Math.abs(e.clientX - last.x) > 1 || Math.abs(e.clientY - last.y) > 1;
            const t = pending || moved ? elementAt(e.clientX, e.clientY, store.host) : (store.state.pick.el ?? elementAt(e.clientX, e.clientY, store.host));
            if (!t) return;
            flushedPt.current = { x: e.clientX, y: e.clientY };
            if (e.shiftKey) {
              store.set((st) => {
                const has = st.pick.extra.includes(t);
                return { pick: { el: t, extra: has ? st.pick.extra.filter((x) => x !== t) : [...st.pick.extra, t] } };
              });
              return;
            }
            lockPick(store, t);
          },
        }),
    ...boxes,
  );
}

function pickKey(store: Store, e: KeyboardEvent): boolean {
  const st = store.state;
  if (st.draft) return false;
  const el = st.pick.el;
  if (!el) return false;
  let next: Element | null = null;
  switch (e.key) {
    case "ArrowUp":
      next = el.parentElement && el.parentElement !== document.documentElement ? el.parentElement : null;
      break;
    case "ArrowDown":
      next = el.firstElementChild;
      break;
    case "ArrowLeft":
      next = el.previousElementSibling;
      break;
    case "ArrowRight":
      next = el.nextElementSibling;
      break;
    case "Enter":
      lockPick(store, el);
      return true;
    default:
      return false;
  }
  if (next && next !== store.host) store.set((s) => ({ pick: { ...s.pick, el: next } }));
  return true;
}

// ---------- Draw ----------

const TOOL_KEYS: Record<string, StrokeTool> = { f: "pen", r: "rect", a: "arrow" };
const TOOL_LABEL: Record<StrokeTool, string> = { pen: "Pen", rect: "Box", arrow: "Arrow" };

function bboxOf(strokes: Stroke[]): Rect {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const s of strokes)
    for (const [x, y] of s.points) {
      x1 = Math.min(x1, x);
      y1 = Math.min(y1, y);
      x2 = Math.max(x2, x);
      y2 = Math.max(y2, y);
    }
  return { x: Math.round(x1), y: Math.round(y1), width: Math.round(x2 - x1), height: Math.round(y2 - y1) };
}

function union(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const x2 = Math.max(...rects.map((r) => r.x + r.width));
  const y2 = Math.max(...rects.map((r) => r.y + r.height));
  return { x, y, width: x2 - x, height: y2 - y };
}

function boxOf(s: Stroke): Rect {
  const [a, b] = [s.points[0], s.points[s.points.length - 1]];
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: Math.abs(a[0] - b[0]), height: Math.abs(a[1] - b[1]) };
}

function strokeEl(s: Stroke, i: number): JSX.Element | null {
  const p = s.points;
  if (!p.length) return null;
  switch (s.tool) {
    case "pen":
      return h("polyline", { key: i, class: "ink", points: p.map(([x, y]) => `${x},${y}`).join(" ") });
    case "rect": {
      const b = boxOf(s);
      return h("rect", { key: i, class: "ink", x: b.x, y: b.y, width: b.width, height: b.height, rx: 3 });
    }
    case "arrow": {
      const [x1, y1] = p[0];
      const [x2, y2] = p[p.length - 1];
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const head = (d: number) => `${x2 - 14 * Math.cos(ang + d)},${y2 - 14 * Math.sin(ang + d)}`;
      return h("g", { key: i, class: "ink" }, h("line", { x1, y1, x2, y2 }), h("polyline", { points: `${head(0.45)} ${x2},${y2} ${head(-0.45)}` }));
    }
  }
}

/** Strokes in document coordinates, drawn in a fixed SVG shifted by the scroll offset. */
function Strokes({ strokes, cls, onPointer }: { strokes: Stroke[]; cls: string; onPointer?: Record<string, (e: PointerEvent) => void> }) {
  return h(
    "svg",
    { class: cls, width: "100%", height: "100%", ...onPointer },
    h("g", { transform: `translate(${-scrollX} ${-scrollY})` }, strokes.map(strokeEl)),
  );
}

/**
 * SVG transform that maps a drawing's document coordinates onto the viewport.
 * `saved` is the anchor element's document box when the drawing was made; `now`
 * its current viewport box. The drawing moves (and, for an element about its size, scales) with it. With no
 * element (gone, or hidden) it stays at its document position.
 */
export function drawingTransform(saved: Rect | undefined, now: { left: number; top: number; width: number; height: number } | null, bbox: Rect, sx = scrollX, sy = scrollY): string {
  if (!saved || !now || saved.width < 1 || saved.height < 1 || now.width < 1 || now.height < 1) return `translate(${-sx} ${-sy})`;
  // Scale only with an element about the drawing's size; a big container (the body, a
  // section) that grows as content loads would stretch the drawing, so follow its position only.
  const near = saved.width <= Math.max(bbox.width, 40) * 3 && saved.height <= Math.max(bbox.height, 40) * 3;
  const kx = near ? now.width / saved.width : 1;
  const ky = near ? now.height / saved.height : 1;
  return `translate(${now.left} ${now.top}) scale(${kx} ${ky}) translate(${-saved.x} ${-saved.y})`;
}

function anchorBox(item: Item): DOMRect | null {
  const el = item.anchor.selector ? resolveSelector(item.anchor.selector, item.targets[0]?.shadowHosts) : null;
  return el ? el.getBoundingClientRect() : null;
}

/** Drawings of unresolved items, each following the element under its centre. */
export function SavedDrawings({ items }: { items: Item[] }) {
  const shown = items.filter((i) => i.drawing?.strokes.length && i.status !== "resolved" && i.status !== "accepted");
  if (!shown.length) return null;
  return h(
    "svg",
    { class: "drawing markup", width: "100%", height: "100%" },
    shown.map((i) => h("g", { key: i.id, transform: drawingTransform(i.targets[0]?.rect, anchorBox(i), i.drawing!.bbox) }, i.drawing!.strokes.map(strokeEl))),
  );
}

export function DrawLayer({ store }: { store: Store }) {
  const s = useStore(store);
  const { tool, strokes, current } = s.draw;
  const drafting = s.draft?.kind === "draw";
  const all = current ? [...strokes, current] : strokes;
  const doc = (e: PointerEvent): [number, number] => [Math.round(e.clientX + scrollX), Math.round(e.clientY + scrollY)];
  const handlers = drafting
    ? undefined
    : {
        onPointerDown: (e: PointerEvent) => {
          if (e.button !== 0) return;
          e.preventDefault();
          (e.currentTarget as Element).setPointerCapture(e.pointerId);
          const p = doc(e);
          store.set((st) => ({ draw: { ...st.draw, current: { tool: st.draw.tool, points: [p, p] } } }));
        },
        onPointerMove: (e: PointerEvent) => {
          const c = store.state.draw.current;
          if (!c) return;
          const p = doc(e);
          let points: [number, number][];
          if (c.tool === "pen") {
            const last = c.points[c.points.length - 1];
            if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 2) return;
            points = [...c.points, p];
          } else points = [c.points[0], p];
          store.set((st) => ({ draw: { ...st.draw, current: { ...c, points } } }));
        },
        onPointerUp: () => {
          const c = store.state.draw.current;
          if (!c) return;
          const b = bboxOf([c]);
          const keep = c.tool === "pen" ? c.points.length > 2 || b.width + b.height > 4 : b.width + b.height > 6;
          store.set((st) => ({ draw: { ...st.draw, current: null, strokes: keep ? [...st.draw.strokes, c] : st.draw.strokes } }));
        },
      };
  return h(
    "div",
    null,
    h(Strokes, { strokes: all, cls: `draw-live${drafting ? "" : " active"}`, onPointer: handlers }),
    drafting
      ? null
      : h(
          "div",
          { class: "draw-hint surface", role: "status" },
          (["pen", "rect", "arrow"] as StrokeTool[]).map((t) =>
            h("button", { class: "btn chip", "aria-pressed": tool === t, onClick: () => store.set((st) => ({ draw: { ...st.draw, tool: t } })) }, `${TOOL_LABEL[t]} ${Object.keys(TOOL_KEYS).find((k) => TOOL_KEYS[k] === t)!.toUpperCase()}`),
          ),
          h("span", { class: "meta" }, strokes.length ? "Enter to comment" : ""),
        ),
  );
}

function finishDrawing(store: Store): void {
  const { strokes } = store.state.draw;
  if (!strokes.length) return;
  const bbox = bboxOf(strokes);
  const vx = bbox.x - scrollX;
  const vy = bbox.y - scrollY;
  const cx = Math.min(innerWidth - 1, Math.max(0, vx + bbox.width / 2));
  const cy = Math.min(innerHeight - 1, Math.max(0, vy + bbox.height / 2));
  const el = elementAt(cx, cy, store.host) ?? document.body;
  store.set({
    draft: { el, x: vx, y: vy, kind: "draw", comment: "", drawing: { bbox, strokes }, crop: { x: vx, y: vy, width: bbox.width, height: bbox.height } },
    openItem: null,
  });
}

function drawKey(store: Store, e: KeyboardEvent): boolean {
  const st = store.state;
  if (st.draft) return false;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (TOOL_KEYS[k]) {
    store.set((s) => ({ draw: { ...s.draw, tool: TOOL_KEYS[k] } }));
    return true;
  }
  if (k === "z") {
    store.set((s) => ({ draw: { ...s.draw, strokes: s.draw.strokes.slice(0, -1) } }));
    return true;
  }
  if (k === "Enter") {
    finishDrawing(store);
    return true;
  }
  if (k === "Escape" && (st.draw.strokes.length || st.draw.current)) {
    store.set((s) => ({ draw: { ...s.draw, strokes: [], current: null } }));
    return true;
  }
  return false;
}

// ---------- Text ----------

interface Applied {
  item: Item;
  node: Text;
  start: number; // offset of the replacement in node.data
}

const QUOTE = 32;

/** Find the text node an edit belongs to, in its original or edited form. */
function locate(item: Item): { node: Text; start: number; edited: boolean } | null {
  const q = item.anchor.textQuote;
  const te = item.textEdit;
  if (!q || !te) return null;
  const forms = [
    { text: q.prefix + te.replacement + q.suffix, edited: true },
    { text: q.prefix + te.original + q.suffix, edited: false },
  ];
  const skip = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "TEMPLATE", "FASTMARK-ROOT"]);
  const search = (root: Node) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        for (let p = n.parentElement; p; p = p.parentElement) if (skip.has(p.tagName)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      for (const f of forms) {
        const i = n.data.indexOf(f.text);
        if (i >= 0) return { node: n, start: i + q.prefix.length, edited: f.edited };
      }
    }
    return null;
  };
  // The edited element first, then the rest of the page.
  const target = resolveSelector(item.anchor.selector, item.targets[0]?.shadowHosts);
  return (target && search(target)) || search(document.body);
}

function setText(a: Applied, edited: boolean): void {
  const te = a.item.textEdit!;
  const now = edited ? te.original : te.replacement;
  const want = edited ? te.replacement : te.original;
  const d = a.node.data;
  if (d.substr(a.start, now.length) === now) a.node.data = d.slice(0, a.start) + want + d.slice(a.start + now.length);
}

/**
 * Keeps saved text edits applied in the live DOM. If the app re-renders the
 * original text, the edit is re-applied; if the text changed otherwise, the
 * item is marked stale.
 */
class TextEdits {
  applied = new Map<string, Applied>();
  private observer: MutationObserver | null = null;
  private timer = 0;
  private busy = false;
  constructor(private store: Store) {}

  sync(items: Item[], showOriginal: boolean): void {
    const page = items.filter((i) => i.kind === "text" && i.textEdit && !i.textEdit.stale && i.status !== "accepted" && i.url.split("#")[0] === location.href.split("#")[0]);
    const ids = new Set(page.map((i) => i.id));
    for (const [id, a] of this.applied) {
      if (!ids.has(id)) {
        this.mutate(() => setText(a, false));
        this.applied.delete(id);
      }
    }
    for (const item of page) {
      const a = this.applied.get(item.id);
      if (a) a.item = item;
      else this.attach(item);
    }
    this.mutate(() => {
      for (const a of this.applied.values()) setText(a, !showOriginal);
    });
    this.watch();
  }

  private attach(item: Item): boolean {
    const hit = locate(item);
    if (!hit) return false;
    const a = { item, node: hit.node, start: hit.start };
    this.applied.set(item.id, a);
    if (!hit.edited && !this.store.state.showOriginal) this.mutate(() => setText(a, true));
    return true;
  }

  private mutate(fn: () => void): void {
    this.busy = true;
    try {
      fn();
    } finally {
      this.observer?.takeRecords();
      this.busy = false;
    }
  }

  private watch(): void {
    if (this.observer || !this.applied.size) return;
    this.observer = new MutationObserver(() => {
      if (this.busy) return;
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.check(), 50);
    });
    this.observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  }

  private check(): void {
    const showOriginal = this.store.state.showOriginal;
    for (const [id, a] of this.applied) {
      const te = a.item.textEdit!;
      const cur = showOriginal ? te.original : te.replacement;
      if (a.node.isConnected && a.node.data.substr(a.start, cur.length) === cur) continue;
      this.applied.delete(id);
      if (this.attach(a.item)) continue;
      // The page changed this text some other way: mark the edit stale.
      const item: Item = { ...a.item, textEdit: { ...te, stale: true } };
      rpc<{ item?: Item; error?: string }>({ t: "save", item, screenshots: [] }).then((r) => {
        if (r?.item) this.store.set((st) => ({ items: upsert(st.items, r.item!) }));
      });
    }
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
  }
}

interface Session {
  node: Text;
  start: number;
  original: string;
  full: string; // node.data before editing
  prefix: string;
  suffix: string;
  rect: Rect; // viewport, of the selection's element
  at: { x: number; y: number };
  before: Promise<Omit<Shot, "role"> | null>;
}

const NO_TEXT = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "TEMPLATE", "OPTION"]);

/** A page text node with visible, non-blank text, outside Fastmark and form fields. */
function editableText(n: Node, host: Element): n is Text {
  if (n.nodeType !== Node.TEXT_NODE || !(n as Text).data.trim()) return false;
  const el = n.parentElement;
  if (!el || host.contains(el) || NO_TEXT.has(el.tagName) || isEditableTarget([el])) return false;
  const r = document.createRange();
  r.selectNodeContents(n);
  const b = r.getBoundingClientRect();
  return b.width > 0 && b.height > 0;
}

/** The visible text under a viewport point: a text node of the element there, else its only text. */
export function textAt(x: number, y: number, host: Element): Text | null {
  const el = elementAt(x, y, host);
  if (!el) return null;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const found: Text[] = [];
  for (let n = walker.nextNode(); n && found.length < 400; n = walker.nextNode()) {
    if (!editableText(n, host)) continue;
    found.push(n as Text);
    const r = document.createRange();
    r.selectNodeContents(n);
    for (const b of r.getClientRects()) if (x >= b.left - 2 && x <= b.right + 2 && y >= b.top - 2 && y <= b.bottom + 2) return n as Text;
  }
  // Padding around a label or button: its text, when it has just one piece.
  return found.length === 1 ? found[0] : null;
}

/** Edit session for a whole text node (leading and trailing spaces kept out). */
function nodeSession(node: Text, at: { x: number; y: number }): Omit<Session, "before"> {
  const d = node.data;
  const start = d.length - d.trimStart().length;
  const original = d.trim();
  const end = start + original.length;
  return {
    node,
    start,
    original,
    full: d,
    prefix: d.slice(Math.max(0, start - QUOTE), start),
    suffix: d.slice(end, end + QUOTE),
    rect: viewRect(node.parentElement!),
    at,
  };
}

function textBox(node: Text): Rect {
  const r = document.createRange();
  r.selectNodeContents(node);
  const b = r.getBoundingClientRect();
  return { x: b.left, y: b.top, width: b.width, height: b.height };
}

/** An element's box in viewport coordinates, as screenshots crop. */
function viewRect(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

function padded(r: Rect): Rect {
  return { x: r.x - PAD, y: r.y - PAD, width: r.width + 2 * PAD, height: r.height + 2 * PAD };
}

export function TextLayer({ store }: { store: Store }) {
  const s = useStore(store);
  const edits = useRef<TextEdits | null>(null);
  edits.current ??= new TextEdits(store);
  const [session, setSession] = useState<Session | null>(null);
  const [hover, setHover] = useState<Text | null>(null);
  const hoverRaf = useRef(0);
  const hoverPt = useRef<{ x: number; y: number } | null>(null);
  const hoverRef = useRef<Text | null>(null);
  hoverRef.current = hover;
  useEffect(() => () => cancelAnimationFrame(hoverRaf.current), []);

  const open = (node: Text) => {
    const box = textBox(node);
    const base = nodeSession(node, { x: box.x, y: box.y + box.height });
    const settings = store.state.snapshot.settings;
    const shots = settings.screenshots && settings.sites[location.origin]?.screenshots !== false;
    const before = shots ? screenshot(store.host, padded(base.rect), { root: store.root }) : Promise.resolve(null);
    setHover(null);
    setSession({ ...base, before });
  };

  useEffect(() => edits.current!.sync(s.items, s.showOriginal), [s.items, s.showOriginal]);
  useEffect(() => () => edits.current!.stop(), []);

  useEffect(() => {
    if (s.mode !== "text" && session) {
      session.node.data = session.full;
      setSession(null);
    }
  }, [s.mode, session]);

  if (session) return h(TextEditor, { store, session, close: () => setSession(null) });
  if (s.mode !== "text" || s.draft) return null;
  // Like Pick: hover shows the text that would be edited; a click opens it (links and buttons don't fire).
  const hb = hover?.isConnected ? textBox(hover) : null;
  return h(
    "div",
    null,
    h("div", {
      class: "capture pick",
      "data-testid": "text-capture",
      onPointerMove: (e: PointerEvent) => {
        hoverPt.current = { x: e.clientX, y: e.clientY };
        if (hoverRaf.current) return;
        hoverRaf.current = requestAnimationFrame(() => {
          hoverRaf.current = 0;
          const pt = hoverPt.current;
          if (!pt) return;
          const t = textAt(pt.x, pt.y, store.host);
          if (t !== hoverRef.current) setHover(t);
        });
      },
      onPointerDown: (e: PointerEvent) => e.preventDefault(),
      onClick: (e: MouseEvent) => {
        e.preventDefault();
        if (hoverRaf.current) {
          cancelAnimationFrame(hoverRaf.current);
          hoverRaf.current = 0;
        }
        const t = textAt(e.clientX, e.clientY, store.host);
        if (t) open(t);
      },
    }),
    hb
      ? h(
          "div",
          null,
          h("div", { class: "hover-box", style: { left: `${hb.x - 3}px`, top: `${hb.y - 2}px`, width: `${hb.width + 6}px`, height: `${hb.height + 4}px` } }),
          h("div", { class: "hover-label", style: { left: `${Math.max(0, hb.x)}px`, top: `${hb.y > 22 ? hb.y - 22 : hb.y + hb.height + 4}px` } }, `${shortLabel(hover!.parentElement!)} · click to edit`),
        )
      : null,
  );
}

function TextEditor({ store, session, close }: { store: Store; session: Session; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const live = (value: string) => {
    const { node, start, original, full } = session;
    if (node.data !== full && !node.isConnected) return;
    node.data = full.slice(0, start) + value + full.slice(start + original.length);
  };
  const revert = () => {
    session.node.data = session.full;
    close();
  };
  const save = async (replacement: string, typed: string) => {
    if (busy) return;
    if (replacement === session.original) return revert();
    setBusy(true);
    live(replacement);
    const el = session.node.parentElement ?? document.body;
    const before = await session.before;
    await new Promise((r) => requestAnimationFrame(r));
    const after = before ? await screenshot(store.host, padded(viewRect(el)), { root: store.root }) : null;
    const shots: Shot[] = [];
    if (before) shots.push({ ...before, role: "before" });
    if (after) shots.push({ ...after, role: "after" });
    const comment = typed || `Change "${session.original}" to "${replacement}".`;
    const r = el.getBoundingClientRect();
    const error = await store.track(
      saveDraft(
        store,
        {
          el,
          x: Math.max(r.left, Math.min(session.at.x, r.right)),
          y: r.top,
          kind: "text",
          comment,
          textEdit: { original: session.original, replacement },
          textQuote: { exact: session.original, prefix: session.prefix, suffix: session.suffix },
        },
        comment,
        shots,
      ),
    );
    setBusy(false);
    if (error) {
      setErr(error);
      return;
    }
    close();
  };
  const left = Math.max(12, Math.min(session.at.x, innerWidth - 332));
  const top = session.at.y + 8 + 200 > innerHeight ? Math.max(12, session.at.y - 220) : session.at.y + 8;
  return h(EditorBox, {
    label: "Edit text",
    title: `Text · ${shortLabel(session.node.parentElement ?? document.body)}`,
    left,
    top,
    placeholder: "New text",
    initial: session.original,
    note: { label: "Note", placeholder: "Note for the agent (optional)" },
    action: "Save",
    busy,
    error: err,
    onInput: live,
    onSave: save,
    onCancel: revert,
  });
}

// ---------- keys ----------

/** Mode-specific keys. Returns true when the key was handled. */
export function handleModeKey(ov: { store: Store }, e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false;
  if (isEditableTarget(e.composedPath())) return false;
  const st = ov.store.state;
  if (st.passNext) return false;
  switch (st.mode) {
    case "pick":
      return pickKey(ov.store, e);
    case "draw":
      return drawKey(ov.store, e);
    case "text":
      if (e.key === "\\" && !st.draft) {
        ov.store.set({ showOriginal: !st.showOriginal });
        return true;
      }
      return false;
    default:
      return false;
  }
}
