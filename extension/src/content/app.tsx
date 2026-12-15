// The overlay UI: toolbar, pins, composer and item cards, inside the shadow root.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { STATUS_LABEL, recommendedChoiceIndex, tone, now, type Item } from "../shared/item";
import { ulid } from "../shared/ulid";
import { elementAt, elementContext, resolveSelector, selectorFor, shortLabel, usefulTarget } from "./context";
import { EditorBox } from "./editor";
import { collectEvidence, currentViewport, type Shot } from "./evidence";
import { rpc } from "./rpc";
import { SlideOver, setPanel } from "./panel";
import { screenshotsOn } from "../shared/settings";
import { HELP } from "../shared/help";
import { type Draft, type Mode, type Store, useStore } from "./store";
import { DrawLayer, PickLayer, SavedDrawings, TextLayer } from "./modes";
import type { ViewportOp, ViewportState } from "../background/viewport";

const ICON = (d: string) => (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d={d} />
  </svg>
);

/** Mode toggles; with none on, the page works as normal (Mouse). */
const MODES: { mode: Mode; label: string; key: string; icon: string }[] = [
  { mode: "comment", label: "Comment", key: "C", icon: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" },
  { mode: "pick", label: "Pick", key: "P", icon: "M4 4l6.5 16 2.3-6.7L19.5 11zM13 13l6 6" },
  { mode: "draw", label: "Draw", key: "D", icon: "M15.5 4.5l4 4L8 20H4v-4zM13 7l4 4" },
  { mode: "text", label: "Text", key: "T", icon: "M5 6V4h14v2M12 4v16M9 20h6" },
];

function samePage(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname;
  } catch {
    return false;
  }
}

/** Items to show as pins on this page, numbered in creation order. */
export function pagePins(items: Item[], href: string): { item: Item; n: number }[] {
  return items
    .filter((i) => i.status !== "accepted" && samePage(i.url, href))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
    .map((item, idx) => ({ item, n: idx + 1 }));
}

/** Viewport position of an item's anchor (element + offset, else document point). */
export function anchorPoint(item: Item): { x: number; y: number } {
  const a = item.anchor;
  const el = a.selector ? resolveSelector(a.selector, item.targets[0]?.shadowHosts) : null;
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.width || r.height) {
      const px = a.offsetPct?.x ?? 0.5;
      const py = a.offsetPct?.y ?? 0.5;
      return { x: r.left + px * r.width, y: r.top + py * r.height };
    }
  }
  return { x: a.docPoint.x - scrollX, y: a.docPoint.y - scrollY };
}

function clampBox(x: number, y: number, w: number, h: number): { left: number; top: number } {
  const left = Math.max(12, Math.min(x + 14, innerWidth - w - 12));
  let top = y + 14;
  if (top + h > innerHeight - 70) top = Math.max(12, y - h - 14);
  return { left, top };
}

function useTick(store: Store, items: Item[]): number {
  // Re-render pins on scroll/resize (rAF-throttled) and when anchored elements resize.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (items.length === 0) return;
    let raf = 0;
    const bump = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setTick((t) => t + 1);
      });
    };
    addEventListener("scroll", bump, { capture: true, passive: true });
    addEventListener("resize", bump, { passive: true });
    const ro = new ResizeObserver(bump);
    for (const it of items) {
      const el = resolveSelector(it.anchor.selector, it.targets[0]?.shadowHosts);
      if (el) ro.observe(el);
    }
    return () => {
      removeEventListener("scroll", bump, { capture: true } as EventListenerOptions);
      removeEventListener("resize", bump);
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [store, items]);
  return tick;
}

export function App({ store }: { store: Store }) {
  const s = useStore(store);
  const pins = pagePins(s.items, location.href);
  useTick(store, s.items);
  return (
    <>
      <div class="pins markup">
        {pins.map(({ item, n }) => (
          <Pin key={item.id} item={item} n={n} onOpen={() => store.set({ openItem: item.id, draft: null })} />
        ))}
      </div>
      <SavedDrawings items={pins.map((p) => p.item)} />
      {s.mode === "comment" && !s.draft && <CaptureLayer store={store} />}
      {s.mode === "pick" && <PickLayer store={store} />}
      {s.mode === "draw" && <DrawLayer store={store} />}
      <TextLayer store={store} />
      <ResizeHandle store={store} />
      <DeviceBar store={store} />
      {s.draft && <Composer store={store} />}
      {s.openItem && <ItemCard store={store} id={s.openItem} />}
      <Toolbar store={store} />
      {s.help && <Help store={store} />}
      {s.toast && <div class="toast">{s.toast}</div>}
      <SlideOver store={store} />
    </>
  );
}

function Pin({ item, n, onOpen }: { item: Item; n: number; onOpen: () => void }) {
  const p = anchorPoint(item);
  if (p.x < -20 || p.y < -20 || p.x > innerWidth + 20 || p.y > innerHeight + 20) return null;
  return (
    <button
      class={`pin tone-${tone(item.status)}${item.status === "draft" ? " draft" : ""}`}
      style={{ transform: `translate3d(${Math.round(p.x)}px, ${Math.round(p.y)}px, 0)` }}
      title={`${n}. ${STATUS_LABEL[item.status]}: ${item.comment}`}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
    >
      {n}
      {item.status === "needs_input" && <span class="q">?</span>}
    </button>
  );
}

function CaptureLayer({ store }: { store: Store }) {
  return (
    <div
      class="capture"
      onPointerDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.preventDefault();
        const hit = elementAt(e.clientX, e.clientY, store.host);
        if (!hit) return;
        const el = usefulTarget(hit, e.clientX, e.clientY, store.host);
        store.set({ draft: { el, x: e.clientX, y: e.clientY, kind: "comment", comment: "" }, openItem: null });
      }}
    />
  );
}

declare global {
  interface Window {
    __fastmark?: boolean;
  }
}

const KIND_TITLE: Record<Draft["kind"], string> = { comment: "Comment", pick: "Pick", draw: "Drawing", text: "Text" };

function Composer({ store }: { store: Store }) {
  const s = useStore(store);
  const d = s.draft!;
  const pos = clampBox(d.x, d.y, 320, 190);
  const extra = d.extra?.length ? ` +${d.extra.length}` : "";
  const title = d.kind === "pick" ? `Pick · ${shortLabel(d.el)}${extra}` : KIND_TITLE[d.kind];

  const doSave = (value: string) => {
    const comment = value.trim();
    if (!comment) return;
    // Dismiss the composer immediately (<5ms) so saving feels instant and screenshots stay clean.
    store.set((st) => ({
      draft: null,
      ...(d.kind === "pick" ? { pick: { el: null, extra: [] } } : {}),
      ...(d.kind === "draw" ? { draw: st.draw } : {}),
    }));
    store.track(
      saveDraft(store, d, comment).then((error) => {
        if (error) store.toast(error);
      }),
    );
  };
  return (
    <EditorBox
      label="New comment"
      title={title}
      left={pos.left}
      top={pos.top}
      placeholder="What should change?"
      action="Save"
      onSave={doSave}
      onCancel={() => store.set({ draft: null })}
    />
  );
}

/** Build the item for a draft, attach evidence, and save it. Returns an error message on failure. */
export async function saveDraft(store: Store, d: Draft, comment: string, extraShots: Shot[] = []): Promise<string | undefined> {
  const el = d.el;
  const r = el.getBoundingClientRect();
  const item: Item = {
    id: ulid(),
    kind: d.kind,
    status: "draft",
    comment,
    site: location.origin,
    url: location.href,
    title: document.title.slice(0, 200),
    viewport: currentViewport(store.state.vp.emulated, store.state.vp.mobile),
    targets: [el, ...(d.extra ?? [])].map(elementContext),
    anchor: {
      selector: selectorFor(el),
      offsetPct: { x: r.width ? (d.x - r.left) / r.width : 0.5, y: r.height ? (d.y - r.top) / r.height : 0.5 },
      docPoint: { x: Math.round(d.x + scrollX), y: Math.round(d.y + scrollY) },
      ...(d.textQuote ? { textQuote: d.textQuote } : {}),
    },
    ...(d.textEdit ? { textEdit: d.textEdit } : {}),
    ...(d.drawing ? { drawing: d.drawing } : {}),
    screenshots: [],
    errors: [],
    thread: [],
    createdAt: now(),
    updatedAt: now(),
  };
  const settings = store.state.snapshot.settings;
  const shotsOn = screenshotsOn(settings, location.origin);
  const ev = await collectEvidence(item, {
    host: store.host,
    root: store.root,
    screenshots: shotsOn && d.kind !== "text",
    point: { x: d.x, y: d.y },
    target: el,
    rect: d.crop,
    keep: d.kind === "draw" ? store.root.querySelector<HTMLElement>(".draw-live") : null,
  });
  const optimistic: Item = { ...item, errors: ev.errors };
  // Drop the pin immediately right after screenshot capture, before bridge persistence finishes.
  store.set((st) => ({
    draft: null,
    items: upsert(st.items, optimistic),
    ...(d.kind === "draw" ? { draw: { ...st.draw, strokes: [], current: null } } : {}),
    ...(d.kind === "pick" ? { pick: { el: null, extra: [] } } : {}),
  }));
  const shots = shotsOn ? [...ev.screenshots, ...extraShots] : [];
  const res = await rpc<{ item?: Item; error?: string }>({ t: "save", item: optimistic, screenshots: shots });
  if (!res || res.error) {
    store.set((st) => ({ items: st.items.filter((x) => x.id !== optimistic.id) }));
    return res?.error ?? "Fastmark couldn't save this item";
  }
  store.set((st) => ({ items: upsert(st.items, res.item!) }));
}

export function upsert(items: Item[], it: Item): Item[] {
  const rest = items.filter((x) => x.id !== it.id);
  return it.status === "accepted" ? rest : [...rest, it];
}

function ItemCard({ store, id }: { store: Store; id: string }) {
  const s = useStore(store);
  const item = s.items.find((i) => i.id === id);
  const [reopen, setReopen] = useState(false);
  if (!item) return null;
  const p = anchorPoint(item);
  const pos = clampBox(p.x, p.y, 320, 260);
  const close = () => store.set({ openItem: null });
  const question = item.status === "needs_input";

  const sendReply = async (value: string) => {
    const body = value.trim();
    if (!body) return;
    const r = await rpc<{ error?: string }>({ t: "reply", id: item.id, body });
    if (r?.error) store.toast(r.error);
    else close();
  };

  const hasThread = item.thread.length > 0;
  const hasRes = !!item.resolution;
  const head = (
    <div class="tl">
      <div class="tl-row">
        <div class="tl-gutter">
          <span class="tl-avatar">Y</span>
          {(hasThread || hasRes) && <span class="tl-stem" />}
        </div>
        <div class="tl-content">
          <div class="tl-top">
            <span class="tl-name">You</span>
          </div>
          <div class="tl-text">{item.comment}</div>
        </div>
      </div>
      {item.thread.map((m, idx) => {
        const isLast = idx === item.thread.length - 1 && !hasRes;
        const isAgent = m.author === "agent";
        const isAsk = isAgent && m.kind === "question";
        const recIdx = m.choices ? recommendedChoiceIndex(m.choices) : -1;
        return (
          <div class="tl-row">
            <div class="tl-gutter">
              <span class={`tl-avatar${isAsk ? " agent-needs" : ""}`}>{isAgent ? "A" : "Y"}</span>
              {!isLast && <span class="tl-stem" />}
            </div>
            <div class="tl-content">
              <div class="tl-top">
                <span class={`tl-name${isAsk ? " needs" : ""}`}>{isAgent ? (isAsk ? "Agent asks" : "Agent") : "You"}</span>
              </div>
              <div class="tl-text">{m.body}</div>
              {m.choices && m.choices.length > 0 && question && (
                <div class="tl-actions">
                  {m.choices.map((c, ci) => (
                    <button
                      class={`btn${ci === recIdx ? " primary" : ""}`}
                      onClick={() => {
                        rpc({ t: "reply", id: item.id, body: c });
                        close();
                      }}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        );
      })}
      {item.resolution && (
        <div class="tl-row">
          <div class="tl-gutter">
            <span class="tl-avatar agent-ok">A</span>
          </div>
          <div class="tl-content">
            <div class="tl-top">
              <span class="tl-name ok">Agent resolved</span>
            </div>
            <div class="tl-text">{item.resolution.summary}</div>
          </div>
        </div>
      )}
    </div>
  );
  const status = item.status === "claimed" ? "Agent working" : STATUS_LABEL[item.status];

  // Open items take a note or an answer; a resolved one being reopened takes what's still wrong.
  if (item.status !== "draft" && item.status !== "resolved") {
    return (
      <EditorBox label="Item" title={status} left={pos.left} top={pos.top} placeholder={question ? "Answer the agent" : "Note for the agent"} action="Send" onSave={sendReply} onCancel={close}>
        {head}
      </EditorBox>
    );
  }
  if (item.status === "resolved" && reopen) {
    return (
      <EditorBox
        label="Item"
        title="Reopen"
        left={pos.left}
        top={pos.top}
        placeholder="What's still wrong? (optional)"
        action="Reopen"
        onSave={async (v) => {
          await rpc({ t: "reopen", id: item.id, note: v.trim() || undefined });
          close();
        }}
        onCancel={() => setReopen(false)}
      >
        {head}
      </EditorBox>
    );
  }
  return (
    <div class="popover surface editor" style={{ left: `${pos.left}px`, top: `${pos.top}px` }} role="dialog" aria-label="Item">
      <div class="meta editor-title">{status}</div>
      {head}
      <div class="row end">
        {item.status === "draft" && (
          <button
            class="btn"
            onClick={async () => {
              await rpc({ t: "discard", id: item.id });
              close();
            }}
          >
            Delete
          </button>
        )}
        <button class="btn" onClick={close}>
          Close <kbd>Esc</kbd>
        </button>
        {item.status === "resolved" && (
          <>
            <button class="btn" onClick={() => setReopen(true)}>
              Reopen
            </button>
            <button class="btn primary" onClick={async () => { await rpc({ t: "accept", id: item.id }); close(); }}>
              Accept
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function Toolbar({ store }: { store: Store }) {
  const s = useStore(store);
  const session = s.snapshot.session;
  const draftCount = s.items.filter((i) => i.status === "draft").length;
  let status = "";
  if (s.snapshot.app === "missing") status = "App not installed";
  else if (s.snapshot.app === "connecting" || session?.tunnel === "starting") status = "Starting…";
  else if (session?.tunnel === "down") status = "Link down, retrying";
  else if (session?.ended) status = "Session ended";
  return (
    <div class="toolbar surface" role="toolbar" aria-label="Fastmark" data-viewport={s.vp.emulated ? (s.vp.mobile ? "device" : "emulated") : "native"}>
      {MODES.map((m) => (
        <button
          class="btn icon"
          aria-pressed={s.mode === m.mode}
          aria-label={m.label}
          title={`${m.label} (${m.key})`}
          onClick={() => store.setMode(s.mode === m.mode ? "mouse" : m.mode)}
        >
          {ICON(m.icon)}
        </button>
      ))}
      {!s.panel && (
        <>
          <span class="sep" />
          <button class="btn icon" aria-label="Open panel" title="Open panel (L)" onClick={() => setPanel(store, true)}>
            {ICON("M4 4h16v16H4zM14 4v16")}
          </button>
        </>
      )}
      {draftCount > 0 && (
        <>
          <span class="sep" />
          <button class="btn primary" title="Send drafts (S)" onClick={() => sendAll(store)}>
            Send {draftCount}
          </button>
        </>
      )}
      {status && <span class="label">{status}</span>}
    </div>
  );
}

let panelAutoHidden = false;

/** Run a viewport op in the service worker and keep the overlay's state in step. */
export async function viewport(store: Store, op: ViewportOp): Promise<void> {
  const r = await rpc<ViewportState & { error?: string }>({ t: "viewport", op });
  if (!r) return;
  const vp = { emulated: r.emulated, mobile: r.mobile, width: r.width, height: r.height, fixedHeight: r.fixedHeight, scale: r.scale };
  const narrow = vp.emulated && (vp.width ?? innerWidth) < 760;
  if (narrow && store.state.panel) {
    panelAutoHidden = true;
    store.set({ vp, panel: false });
  } else if (!narrow && panelAutoHidden) {
    panelAutoHidden = false;
    store.set({ vp });
    setPanel(store, true);
  } else {
    store.set({ vp });
  }
  if (r.error) store.toast(`Viewport sizes failed: ${r.error}`);
}

/** Drag the viewport's right edge to resize it live. */
function ResizeHandle({ store }: { store: Store }) {
  const drag = useRef<{ busy: boolean; next: number | null } | null>(null);
  const push = async () => {
    const d = drag.current;
    if (!d || d.busy || d.next === null) return;
    const width = d.next;
    d.next = null;
    d.busy = true;
    await viewport(store, { kind: "drag", width, inner: { width: innerWidth, height: innerHeight } });
    d.busy = false;
    push();
  };
  return (
    <div
      class="vp-handle markup"
      title="Drag to resize the viewport"
      style={{ left: `${innerWidth - 7}px` }}
      onPointerDown={(e) => {
        e.preventDefault();
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
        drag.current = { busy: false, next: null };
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        drag.current.next = Math.round(e.clientX + 4);
        push();
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
    />
  );
}

/** The always-on device bar's three width presets (CSS px). */
export const DEVICE_PRESETS = [
  { label: "Mobile", width: 375, device: true, icon: "M7 3h10a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3zM11 18h2" },
  { label: "Tablet", width: 768, device: true, icon: "M4.5 4h15a1.5 1.5 0 0 1 1.5 1.5v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-13A1.5 1.5 0 0 1 4.5 4zM11 17h2" },
  { label: "Desktop", width: 1280, device: false, icon: "M3 5h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM8 20h8M12 17v3" },
] as const;

const RESET = "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5";

/**
 * Compact always-on viewport bar: icon presets (Mobile, Tablet, Desktop),
 * custom width input, and reset. Sizes emulate inside the tab without resizing
 * the browser window.
 */
function DeviceBar({ store }: { store: Store }) {
  const s = useStore(store);
  const vp = s.vp;
  const w = useRef<HTMLInputElement>(null);
  const [, redraw] = useState(0);
  useEffect(() => {
    const onResize = () => redraw((n) => n + 1);
    addEventListener("resize", onResize);
    return () => removeEventListener("resize", onResize);
  }, []);
  const width = vp.emulated && vp.width ? vp.width : Math.round(innerWidth);
  useLayoutEffect(() => {
    const active = store.root?.activeElement;
    if (w.current && active !== w.current) w.current.value = String(width);
  });
  const inner = () => ({ width: innerWidth, height: innerHeight });
  const set = (op: { width: number; device?: boolean }) => viewport(store, { kind: "set", width: op.width, height: null, device: op.device, inner: inner() });
  const apply = () => {
    const nw = Number(w.current?.value);
    if (!Number.isFinite(nw) || nw <= 0) return;
    set({ width: nw });
  };
  const active = (p: (typeof DEVICE_PRESETS)[number]) => vp.emulated && vp.width === p.width;
  return (
    <div class="device-bar surface markup" role="toolbar" aria-label="Viewport" data-viewport={vp.emulated ? (vp.mobile ? "device" : "emulated") : "native"}>
      {DEVICE_PRESETS.map((p) => (
        <button class="btn icon" aria-label={p.label} aria-pressed={!!active(p)} title={`${p.label} (${p.width}px)`} onClick={() => set({ width: p.width, device: p.device })}>
          {ICON(p.icon)}
        </button>
      ))}
      <span class="sep" />
      <label class="vp-w" title="Custom viewport width (W)">
        <input
          ref={w}
          type="number"
          min={200}
          max={4000}
          data-fastmark-field
          aria-label="Width"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              apply();
              (e.currentTarget as HTMLInputElement).blur();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              (e.currentTarget as HTMLInputElement).blur();
              redraw((n) => n + 1);
            }
          }}
        />
        <span>px</span>
      </label>
      {vp.emulated && vp.scale !== undefined && vp.scale < 1 && <span class="meta">{Math.round(vp.scale * 100)}%</span>}
      {vp.emulated && (
        <button class="btn icon" aria-label="Reset" title="Reset to tab width (0)" onClick={() => viewport(store, { kind: "viewportRestore", inner: inner() })}>
          {ICON(RESET)}
        </button>
      )}
    </div>
  );
}

export async function sendAll(store: Store): Promise<void> {
  await Promise.allSettled([...store.saving]);
  const r = await rpc<{ sent: number; error?: string }>({ t: "send" });
  store.toast(r?.error ?? (r?.sent ? `Sent ${r.sent} item${r.sent === 1 ? "" : "s"}` : "No drafts to send"));
}


function Help({ store }: { store: Store }) {
  return (
    <div class="help surface" role="dialog" aria-label="Fastmark keys" onClick={() => store.set({ help: false })}>
      <h2>Fastmark keys</h2>
      <dl>
        {HELP.map(([k, v]) => (
          <>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </>
        ))}
      </dl>
    </div>
  );
}
