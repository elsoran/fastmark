import type { ViewportState } from "../background/viewport";
// Tiny observable store for the overlay.
import { useLayoutEffect, useState } from "preact/hooks";
import type { Item, Rect, Stroke, StrokeTool } from "../shared/item";
import type { Snapshot } from "../shared/messages";
import { withDefaults } from "../shared/settings";

export type Mode = "mouse" | "comment" | "pick" | "draw" | "text";

export interface DraftTarget {
  el: Element;
  x: number; // viewport point
  y: number;
  extra?: Element[]; // pick: shift+click additions
}

export interface Draft extends DraftTarget {
  kind: Item["kind"];
  comment: string;
  drawing?: Item["drawing"];
  textEdit?: Item["textEdit"];
  textQuote?: Item["anchor"]["textQuote"];
  /** Viewport rect to crop around instead of the element's box. */
  crop?: Rect;
}

export interface DrawState {
  tool: StrokeTool;
  strokes: Stroke[]; // document coordinates
  current: Stroke | null;
}

export interface OverlayState {
  mode: Mode;
  snapshot: Snapshot;
  items: Item[];
  draft: Draft | null;
  /** Pick mode: hovered element and Shift+click additions. */
  pick: { el: Element | null; extra: Element[] };
  draw: DrawState;
  /** Viewport emulation state for this tab. */
  vp: ViewportState;
  /** The viewport toolbar (W) is open. */
  deviceBar: boolean;
  /** Text mode: show original text instead of edits (\\ toggles). */
  showOriginal: boolean;
  openItem: string | null;
  /** The slide-over panel is open; panelSrc is its frame URL once registered. */
  panel: boolean;
  panelSrc: string | null;
  /** Where the panel window sits: null = docked on the right; pinned = opens by itself on this site. */
  panelWin: PanelWin;
  hidden: boolean;
  help: boolean;
  toast: string | null;
  passNext: boolean;
}

export interface PanelWin {
  box: { x: number; y: number; width: number; height: number } | null;
  pinned: boolean;
}

type Listener = () => void;

export class Store {
  host!: HTMLElement;
  root!: ShadowRoot;
  /** Saves in flight (screenshots take a moment); Send waits for them. */
  saving = new Set<Promise<unknown>>();
  track<T>(p: Promise<T>): Promise<T> {
    this.saving.add(p);
    const done = () => this.saving.delete(p);
    p.then(done, done);
    return p;
  }
  state: OverlayState = {
    mode: "mouse",
    snapshot: { app: "unknown", session: null, settings: withDefaults(undefined) },
    items: [],
    draft: null,
    pick: { el: null, extra: [] },
    draw: { tool: "pen", strokes: [], current: null },
    showOriginal: false,
    vp: { emulated: false, mobile: false },
    deviceBar: false,
    openItem: null,
    panel: false,
    panelSrc: null,
    panelWin: { box: null, pinned: false },
    hidden: false,
    help: false,
    toast: null,
    passNext: false,
  };
  private listeners = new Set<Listener>();

  set(patch: Partial<OverlayState> | ((s: OverlayState) => Partial<OverlayState>)): void {
    const p = typeof patch === "function" ? patch(this.state) : patch;
    this.state = { ...this.state, ...p };
    for (const l of this.listeners) l();
  }

  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  /** Show a toast for a few seconds; a newer toast restarts the timer. */
  toast(text: string): void {
    this.set({ toast: text });
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.set({ toast: null }), 3200);
  }

  /** Switch modes, dropping anything half-made in the old one. */
  setMode(mode: Mode): void {
    this.set(() => ({ mode, draft: null, openItem: null, pick: { el: null, extra: [] }, draw: { tool: "pen", strokes: [], current: null } }));
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

export function useStore(store: Store): OverlayState {
  const [snap, setSnap] = useState(store.state);
  useLayoutEffect(() => {
    if (store.state !== snap) setSnap(store.state);
    return store.subscribe(() => setSnap(store.state));
  }, [store]);
  return store.state;
}
