// The Fastmark panel: an in-page window, docked on the right edge by default
// (ARCHITECTURE.md: Panel and threads). Drag its bar to float it, drag the corner to resize, pin it to
// have it open by itself on this site. It frames the extension's panel page,
// so its UI, keystrokes and data stay in the extension's origin; the page sees
// neither its contents nor its keys.
import { useEffect, useRef, useState } from "preact/hooks";
import { newPanelToken, panelURL } from "../shared/panel";
import { rpc } from "./rpc";
import { useStore, type PanelWin, type Store } from "./store";

export const panelCSS = /* css */ `
.slideover {
  position: fixed;
  top: 8px;
  right: 8px;
  bottom: 8px;
  width: 380px;
  max-width: calc(100vw - 16px);
  border-radius: var(--r-xl);
  overflow: hidden;
  pointer-events: auto;
  background: var(--bg-base);
  box-shadow: var(--elev-overlay);
  transform: translateX(calc(100% + 16px));
  visibility: hidden;
  will-change: transform;
  transition: transform 120ms var(--ease), visibility 0s linear 120ms;
  display: flex;
  flex-direction: column;
}
.slideover[data-open] { transform: none; visibility: visible; transition: transform 120ms var(--ease), visibility 0s; }
.slideover iframe { display: block; width: 100%; flex: 1; min-height: 0; border: 0; background: var(--bg-base); color-scheme: normal; }
.slideover[data-floating] { right: auto; bottom: auto; max-width: none; transition: visibility 0s linear 0s; }
.slideover[data-floating]:not([data-open]) { transform: none; }
.slideover[data-moving] iframe { pointer-events: none; }
.win-bar {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 26px;
  padding: 0 5px 0 10px;
  flex: none;
  background: var(--bg-layer-1);
  border-bottom: 0.5px solid var(--border-muted);
  color: var(--faint);
  cursor: grab;
  user-select: none;
  touch-action: none;
  font-size: 11px;
}
.slideover[data-moving] .win-bar { cursor: grabbing; }
.win-bar .grip { flex: 1; display: inline-flex; align-items: center; gap: 6px; font: 500 11px/1 var(--font-mono); color: var(--faint); letter-spacing: 0.02em; }
.win-bar button {
  all: unset;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 20px;
  border-radius: var(--r-sm);
  color: var(--muted);
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease);
}
.win-bar button:hover, .win-bar button:focus-visible { background: var(--hover); color: var(--text); }
.win-bar button svg { pointer-events: none; display: block; }
.win-bar button:focus-visible { box-shadow: 0 0 0 1.5px var(--accent-focus); }
.win-bar button[aria-pressed="true"] { color: var(--accent-ink); background: var(--accent-wash); }
.win-resize {
  position: absolute;
  right: 0;
  bottom: 0;
  width: 16px;
  height: 16px;
  cursor: nwse-resize;
  touch-action: none;
  z-index: 1;
  background: linear-gradient(135deg, transparent 52%, var(--border) 52%, var(--border) 60%, transparent 60%, transparent 72%, var(--border) 72%, var(--border) 80%, transparent 80%);
}
/* Centred UI (toolbar, toasts, prompts) stays put when the panel opens, and moves left only as far as it must to clear it (about 150px of half-width). */
.stage[data-panel] :is(.toolbar, .toast, .ask, .draw-hint, .help) { left: min(50%, calc(100% - 396px - 150px)); }
.stage[data-panel] .device-bar { left: calc((100% - 396px) / 2); max-width: calc(100% - 396px - 16px); }
@media (prefers-reduced-motion: reduce) { .slideover, .slideover[data-open] { transition: none; } }
`;

let panelSrcPending: Promise<void> | null = null;

/** Get (once) the panel frame's URL, registering a fresh token for this tab. */
async function panelSrc(store: Store, silent = false): Promise<void> {
  if (store.state.panelSrc) return;
  if (panelSrcPending) return panelSrcPending;
  panelSrcPending = (async () => {
    const token = newPanelToken();
    const r = await rpc<{ tabId?: number; error?: string }>({ t: "panelToken", token });
    if (r?.tabId === undefined) {
      if (!silent) store.toast("The panel could not open");
      return;
    }
    store.set({ panelSrc: panelURL(chrome.runtime.getURL("sidepanel/index.html"), r.tabId, token) });
  })().finally(() => {
    panelSrcPending = null;
  });
  return panelSrcPending;
}

/** Pre-warm the panel frame during idle time so opening it (L) slides in immediately (<16ms). */
export function warmPanel(store: Store): () => void {
  const run = () => {
    if (!store.state.panelSrc) panelSrc(store, true);
  };
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout: 250 });
    return () => cancelIdleCallback(id);
  }
  const id = window.setTimeout(run, 80);
  return () => clearTimeout(id);
}

const winKey = () => `fm.panelWin:${location.origin}`;
const MIN_W = 300;
const MIN_H = 240;

/** Keep a floating window on screen, at least its bar. */
export function clampBox(b: NonNullable<PanelWin["box"]>, vw = innerWidth, vh = innerHeight): NonNullable<PanelWin["box"]> {
  const width = Math.max(MIN_W, Math.min(b.width, vw - 16));
  const height = Math.max(MIN_H, Math.min(b.height, vh - 16));
  const x = Math.max(8 - width + 80, Math.min(b.x, vw - 80));
  const y = Math.max(0, Math.min(b.y, vh - 24));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function saveWin(store: Store, win: PanelWin): void {
  store.set({ panelWin: win });
  chrome.storage.local.set({ [winKey()]: win }).catch(() => {});
}

/** Load this site's window place; a pinned panel opens by itself. */
export async function restorePanel(store: Store): Promise<void> {
  const got = await chrome.storage.local.get(winKey()).catch(() => ({}) as Record<string, unknown>);
  const win = got[winKey()] as PanelWin | undefined;
  if (!win) return;
  store.set({ panelWin: { box: win.box ? clampBox(win.box) : null, pinned: !!win.pinned } });
  if (win.pinned && !store.state.panel) setPanel(store, true);
}

export function setPanel(store: Store, open: boolean): void {
  store.set({ panel: open, help: false });
  if (open) panelSrc(store);
}

type Gesture = { kind: "move" | "resize"; px: number; py: number; start: NonNullable<PanelWin["box"]> };

export function SlideOver({ store }: { store: Store }) {
  const s = useStore(store);
  const frame = useRef<HTMLIFrameElement>(null);
  const win = useRef<HTMLDivElement>(null);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  // Focus the panel when it opens, so typing goes there and not to the page.
  useEffect(() => {
    if (s.panel && s.panelSrc) frame.current?.focus();
  }, [s.panel, s.panelSrc]);
  // Keep a floating window on screen when the page resizes.
  useEffect(() => {
    const fit = () => {
      const b = store.state.panelWin.box;
      if (b) store.set((st) => ({ panelWin: { ...st.panelWin, box: clampBox(b) } }));
    };
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, [store]);
  if (!s.panelSrc) return null;
  const { box, pinned } = s.panelWin;

  const begin = (kind: Gesture["kind"]) => (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const r = win.current!.getBoundingClientRect();
    // Leaving the dock, the full-height window becomes a shorter one, so its corner stays in reach.
    const height = store.state.panelWin.box ? r.height : Math.min(r.height, 600);
    setGesture({ kind, px: e.clientX, py: e.clientY, start: { x: r.left, y: r.top, width: r.width, height } });
  };
  const move = (e: PointerEvent) => {
    if (!gesture) return;
    const dx = e.clientX - gesture.px;
    const dy = e.clientY - gesture.py;
    const b = gesture.start;
    const next = gesture.kind === "move" ? { ...b, x: b.x + dx, y: b.y + dy } : { ...b, width: b.width + dx, height: b.height + dy };
    store.set((st) => ({ panelWin: { ...st.panelWin, box: clampBox(next) } }));
  };
  const end = () => {
    if (!gesture) return;
    setGesture(null);
    saveWin(store, store.state.panelWin);
  };
  const style = box ? { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` } : undefined;
  return (
    <div
      ref={win}
      class="slideover"
      style={style}
      data-open={s.panel ? "" : undefined}
      data-floating={box ? "" : undefined}
      data-moving={gesture ? "" : undefined}
      aria-hidden={!s.panel}
      data-testid="slideover"
    >
      <div class="win-bar" data-testid="panel-bar" title="Drag to move" onPointerDown={begin("move")} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onDblClick={() => saveWin(store, { ...s.panelWin, box: null })}>
        <span class="grip" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor">
            <circle cx="5" cy="5" r="1.2" /><circle cx="11" cy="5" r="1.2" /><circle cx="5" cy="11" r="1.2" /><circle cx="11" cy="11" r="1.2" />
          </svg>
        </span>
        <button aria-pressed={pinned} title={pinned ? "Pinned: opens by itself on this site" : "Pin open on this site"} aria-label="Pin panel" onClick={() => saveWin(store, { ...s.panelWin, pinned: !pinned })}>
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9.5 2.5l4 4-1.5 1.5-1-1-3 3v2.5L6.5 11l-3 3-.5-.5 3-3L4.5 9H7l3-3-1-1z" />
          </svg>
        </button>
        {box && (
          <button title="Dock on the right (or double-click the bar)" aria-label="Dock panel" onClick={() => saveWin(store, { ...s.panelWin, box: null })}>
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
              <path d="M10 2.5v11" />
            </svg>
          </button>
        )}
        <button title="Close (Esc in the panel, or L)" aria-label="Close panel" onClick={() => setPanel(store, false)}>
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <iframe ref={frame} src={s.panelSrc} title="Fastmark panel" allow="clipboard-write" tabIndex={s.panel ? 0 : -1} />
      {box && <div class="win-resize" data-testid="panel-resize" title="Drag to resize" onPointerDown={begin("resize")} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />}
    </div>
  );
}
