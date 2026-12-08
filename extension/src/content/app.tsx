// The overlay UI: toolbar, pins, composer and item cards, inside the shadow root.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { TargetedKeyboardEvent } from "preact";
import { CHIPS, STATUS_LABEL, tone, now, type Chip, type Item } from "../shared/item";
import { ulid } from "../shared/ulid";
import { elementAt, elementContext, resolveSelector, selectorFor, usefulTarget } from "./context";
import { collectEvidence, currentViewport, type Shot } from "./evidence";
import { rpc } from "./rpc";
import { SlideOver } from "./panel";
import { isLocalhost, screenshotsOn } from "../shared/settings";
import { HELP } from "../shared/help";
import { type Draft, type Mode, type Store, useStore } from "./store";
import { DrawLayer, PickLayer, SavedDrawings, TextLayer } from "./modes";
import type { ViewportOp, ViewportState } from "../background/viewport";

const ICON = (d: string) => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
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
      {s.widthInput && <WidthInput store={store} />}
      {s.draft && <Composer store={store} />}
      {s.openItem && <ItemCard store={store} id={s.openItem} />}
      <Toolbar store={store} />
      {s.help && <Help store={store} />}
      <AskErrorCapture store={store} />
      {s.toast && <div class="toast glass">{s.toast}</div>}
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
      style={{ left: `${p.x}px`, top: `${p.y}px` }}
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
    __glassmark?: boolean;
  }
}

function Composer({ store }: { store: Store }) {
  const s = useStore(store);
  const d = s.draft!;
  const ref = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useLayoutEffect(() => ref.current?.focus(), []);
  const pos = clampBox(d.x, d.y, 320, 170);

  const doSave = async () => {
    const comment = (ref.current?.value ?? "").trim();
    if (!comment || busy) return;
    setBusy(true);
    const error = await saveDraft(store, d, comment);
    setBusy(false);
    if (error) setErr(error);
  };
  const save = () => store.track(doSave());

  const onKey = (e: TargetedKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      store.set({ draft: null });
    }
  };

  return (
    <div class="popover glass" style={{ left: `${pos.left}px`, top: `${pos.top}px` }} role="dialog" aria-label="New comment">
      <textarea
        ref={ref}
        class="field"
        data-glassmark-field
        placeholder="What should change?"
        onKeyDown={onKey}
      />
      <div class="row">
        {CHIPS.map((c) => (
          <button
            class="btn chip"
            aria-pressed={d.chip === c}
            onClick={() => store.set((st) => ({ draft: { ...st.draft!, chip: st.draft!.chip === c ? undefined : (c as Chip) } }))}
          >
            {c}
          </button>
        ))}
      </div>
      {err && <div class="meta" role="alert">{err}</div>}
      <div class="row end">
        <button class="btn" onClick={() => store.set({ draft: null })}>
          Cancel <kbd>Esc</kbd>
        </button>
        <button class="btn primary" disabled={busy} onClick={save}>
          Save <kbd>↵</kbd>
        </button>
      </div>
    </div>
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
    chip: d.chip,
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
  const shots = shotsOn ? [...ev.screenshots, ...extraShots] : [];
  const res = await rpc<{ item?: Item; error?: string }>({ t: "save", item: { ...item, errors: ev.errors }, screenshots: shots });
  if (!res || res.error) return res?.error ?? "Glassmark couldn't save this item";
  store.set((st) => ({
    draft: null,
    items: upsert(st.items, res.item!),
    ...(d.kind === "draw" ? { draw: { ...st.draw, strokes: [], current: null } } : {}),
    ...(d.kind === "pick" ? { pick: { el: null, extra: [] } } : {}),
  }));
}

export function upsert(items: Item[], it: Item): Item[] {
  const rest = items.filter((x) => x.id !== it.id);
  return it.status === "accepted" ? rest : [...rest, it];
}

function ItemCard({ store, id }: { store: Store; id: string }) {
  const s = useStore(store);
  const item = s.items.find((i) => i.id === id);
  const [reopen, setReopen] = useState(false);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  if (!item) return null;
  const p = anchorPoint(item);
  const pos = clampBox(p.x, p.y, 320, 260);
  const close = () => store.set({ openItem: null });
  const question = item.status === "needs_input";

  const sendReply = async () => {
    const body = replyRef.current?.value.trim();
    if (!body) return;
    const r = await rpc<{ error?: string }>({ t: "reply", id: item.id, body });
    if (r?.error) store.toast(r.error);
    else if (replyRef.current) replyRef.current.value = "";
  };

  return (
    <div class="popover glass" style={{ left: `${pos.left}px`, top: `${pos.top}px` }} role="dialog" aria-label="Item">
      <div class="row">
        <span class={`badge tone-${tone(item.status)}`}>
          <span class="dot" /> {item.status === "claimed" ? "Agent working" : STATUS_LABEL[item.status]}
        </span>
        {item.chip && <span class="meta">· {item.chip}</span>}
      </div>
      <div>{item.comment}</div>
      {item.thread.length > 0 && (
        <div class="thread">
          {item.thread.map((m) => (
            <div class={`msg ${m.author}`}>
              <div class="who">{m.author === "agent" ? (m.kind === "question" ? "Agent asks" : "Agent") : "You"}</div>
              {m.body}
              {m.choices && m.choices.length > 0 && question && (
                <div class="row" style={{ marginTop: "4px" }}>
                  {m.choices.map((c) => (
                    <button class="btn chip" onClick={() => rpc({ t: "reply", id: item.id, body: c })}>
                      {c}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {item.resolution && (
        <div class="resolution">
          <div class="who meta">Agent's summary</div>
          {item.resolution.summary}
        </div>
      )}
      {item.status !== "draft" && item.status !== "resolved" && (
        <textarea
          ref={replyRef}
          class="field"
          data-glassmark-field
          rows={2}
          placeholder={question ? "Answer the agent" : "Note for the agent"}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              sendReply();
            } else if (e.key === "Escape") close();
          }}
        />
      )}
      {item.status === "resolved" && reopen && (
        <textarea ref={noteRef} class="field" data-glassmark-field rows={2} placeholder="What's still wrong? (optional)" />
      )}
      <div class="row end">
        <button class="btn" onClick={close}>
          Close
        </button>
        {item.status === "resolved" && !reopen && (
          <>
            <button class="btn" onClick={() => setReopen(true)}>
              Reopen
            </button>
            <button class="btn primary" onClick={async () => { await rpc({ t: "accept", id: item.id }); close(); }}>
              Accept
            </button>
          </>
        )}
        {item.status === "resolved" && reopen && (
          <button class="btn primary" onClick={async () => { await rpc({ t: "reopen", id: item.id, note: noteRef.current?.value }); close(); }}>
            Reopen
          </button>
        )}
      </div>
    </div>
  );
}

function Toolbar({ store }: { store: Store }) {
  const s = useStore(store);
  const session = s.snapshot.session;
  let status = "";
  if (s.snapshot.app === "missing") status = "App not installed";
  else if (s.snapshot.app === "connecting" || session?.tunnel === "starting") status = "Starting…";
  else if (session?.tunnel === "down") status = "Link down, retrying";
  else if (session?.ended) status = "Session ended";
  return (
    <div class="toolbar glass" role="toolbar" aria-label="Glassmark" data-viewport={s.vp.emulated ? (s.vp.mobile ? "device" : "emulated") : "native"}>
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
      {status && <span class="label">{status}</span>}
    </div>
  );
}

/** Error capture is on for localhost; other sites are asked once. */
function AskErrorCapture({ store }: { store: Store }) {
  const s = useStore(store);
  const site = s.snapshot.settings.sites[location.origin];
  if (s.snapshot.app === "unknown" || site?.errorCapture !== undefined || isLocalhost(location.origin) || s.hidden) return null;
  const answer = (on: boolean) => rpc({ t: "errorCapture", on });
  return (
    <div class="ask glass" role="dialog" aria-label="Error capture">
      <span>Attach this site's browser errors to your items?</span>
      <button class="btn primary" onClick={() => answer(true)}>
        Yes
      </button>
      <button class="btn" onClick={() => answer(false)}>
        No
      </button>
    </div>
  );
}

/** Run a viewport op in the service worker and keep the overlay's state in step. */
export async function viewport(store: Store, op: ViewportOp): Promise<void> {
  const r = await rpc<ViewportState & { error?: string; needsPermission?: boolean }>({ t: "viewport", op });
  if (!r) return;
  store.set({ vp: { emulated: r.emulated, mobile: r.mobile } });
  if (r.error) store.toast(`Viewport: ${r.error}`);
  else if (r.needsPermission) store.toast("Allow narrow widths in the window that opened");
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

function WidthInput({ store }: { store: Store }) {
  const ref = useRef<HTMLInputElement>(null);
  const [device, setDevice] = useState(store.state.vp.mobile);
  useLayoutEffect(() => {
    // Set once: a value prop would reset the field on every re-render.
    if (ref.current) ref.current.value = String(Math.round(innerWidth));
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const apply = () => {
    const width = Number(ref.current?.value);
    if (!Number.isFinite(width) || width <= 0) return;
    store.set({ widthInput: false });
    viewport(store, { kind: "set", width, device, inner: { width: innerWidth, height: innerHeight } });
  };
  return (
    <div class="popover glass width-input" role="dialog" aria-label="Exact width">
      <div class="row">
        <input
          ref={ref}
          class="field"
          type="number"
          min={200}
          max={4000}
          data-glassmark-field
          aria-label="Width in CSS pixels"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              apply();
            } else if (e.key === "Escape") {
              e.preventDefault();
              store.set({ widthInput: false });
            }
          }}
        />
        <span class="meta">px</span>
      </div>
      <label class="row meta">
        <input type="checkbox" checked={device} onChange={(e) => setDevice((e.target as HTMLInputElement).checked)} />
        Exact device (pixel ratio, touch, mobile layout)
      </label>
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
    <div class="help glass" role="dialog" aria-label="Glassmark keys" onClick={() => store.set({ help: false })}>
      <h2>Glassmark keys</h2>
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
