// Viewport control (ARCHITECTURE.md: Viewport). Every width is rendered inside the tab with
// debugger emulation; the browser window is never resized. Widths wider than
// the tab are scaled down to fit.
import type { Action } from "../shared/keys";
import { isBoolean, isFiniteNumber, isRecord } from "../shared/guards";

const MIN_WIDTH = 200;
const MAX_WIDTH = 4000;

export interface Inner {
  width: number;
  height: number;
}

export interface ViewportState {
  emulated: boolean;
  mobile: boolean;
  /** Emulated size in CSS px, and whether the height was set (else it fills the tab). */
  width?: number;
  height?: number;
  fixedHeight?: boolean;
  scale?: number;
}

/**
 * "set" comes from the device toolbar: `height` null means fill the tab,
 * undefined keeps the current choice; `device` undefined keeps the current one.
 */
export type ViewportOp =
  | { kind: Action; inner: Inner }
  | { kind: "set"; width: number; height?: number | null; device?: boolean; inner: Inner }
  | { kind: "drag"; width: number; inner: Inner };

interface Emulation {
  width: number;
  height: number;
  fixedHeight: boolean;
  mobile: boolean;
  dpr: number;
  scale: number;
}

/** What a target size asks for: `height` null fills the tab. */
export interface Target {
  width: number;
  height: number | null;
  device: boolean;
}

/** The current size: emulated, or the tab's own. */
export interface Current extends Inner {
  fixedHeight: boolean;
  mobile: boolean;
}

const emulated = new Map<number, Emulation>(); // tabId
const tabInner = new Map<number, Inner>(); // tabId → the tab's own (un-emulated) inner size
const attached = new Set<number>(); // tabs we've already attached chrome.debugger to in this SW lifetime
const touchState = new Map<number, boolean>(); // last touch-emulation flag sent per tab

const clamp = (w: number) => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(w)));

/** Target size for an op, from the current size and presets. */
export function target(op: ViewportOp, presets: number[], cur: Current): Target | "restore" | null {
  const height = cur.fixedHeight ? cur.height : null;
  const keep = (width: number): Target => ({ width: clamp(width), height, device: cur.mobile });
  switch (op.kind) {
    case "set":
      return {
        width: clamp(op.width),
        height: op.height === undefined ? height : op.height === null ? null : clamp(op.height),
        device: op.device ?? cur.mobile,
      };
    case "drag":
      return keep(op.width);
    case "viewportRestore":
      return "restore";
    case "narrow10":
      return keep(cur.width - 10);
    case "widen10":
      return keep(cur.width + 10);
    case "narrow100":
      return keep(cur.width - 100);
    case "widen100":
      return keep(cur.width + 100);
    case "swap":
      return { width: clamp(cur.height), height: clamp(cur.width), device: cur.mobile };
    default: {
      const m = /^preset([1-6])$/.exec(op.kind);
      if (!m) return null;
      const w = presets[Number(m[1]) - 1];
      return w ? { width: clamp(w), height, device: false } : null;
    }
  }
}

/** DPR for "Exact device": phone-sized widths get 3, tablets 2. */
export function deviceDpr(width: number): number {
  return width <= 480 ? 3 : 2;
}

export function stateOf(tabId: number | undefined): ViewportState {
  const e = tabId === undefined ? undefined : emulated.get(tabId);
  if (!e) return { emulated: false, mobile: false };
  return { emulated: true, mobile: e.mobile, width: e.width, height: e.height, fixedHeight: e.fixedHeight, scale: e.scale };
}

// The service worker can be stopped between ops: keep the emulation state in
// session storage so the next op knows the tab's own size and current target.
const KEY = "fm.viewport";

function isStoredInner(value: unknown): value is Inner {
  return isRecord(value) && isFiniteNumber(value.width) && isFiniteNumber(value.height);
}

function isStoredEmulation(value: unknown): value is Emulation {
  return (
    isRecord(value) &&
    isFiniteNumber(value.width) &&
    isFiniteNumber(value.height) &&
    isBoolean(value.fixedHeight) &&
    isBoolean(value.mobile) &&
    isFiniteNumber(value.dpr) &&
    isFiniteNumber(value.scale)
  );
}

let loaded: Promise<void> | undefined;
export function ready(): Promise<void> {
  loaded ??= (async () => {
    try {
      const stored: unknown = (await chrome.storage.session.get(KEY))[KEY];
      if (isRecord(stored)) {
        const em: unknown = stored.em;
        if (Array.isArray(em)) {
          for (const entry of em) {
            if (Array.isArray(entry) && entry.length === 2 && isFiniteNumber(entry[0]) && isStoredEmulation(entry[1]) && !emulated.has(entry[0])) {
              emulated.set(entry[0], entry[1]);
            }
          }
        }
        const inner: unknown = stored.inner;
        if (Array.isArray(inner)) {
          for (const entry of inner) {
            if (Array.isArray(entry) && entry.length === 2 && isFiniteNumber(entry[0]) && isStoredInner(entry[1]) && !tabInner.has(entry[0])) {
              tabInner.set(entry[0], entry[1]);
            }
          }
        }
      }
    } catch {
      /* no session storage (tests) */
    }
    listenForDetach();
  })();
  return loaded;
}
function persist(): void {
  chrome.storage?.session?.set({ [KEY]: { em: [...emulated], inner: [...tabInner] } }).catch(() => {});
}

function message(e: unknown): string {
  return String(e instanceof Error ? e.message : e);
}

export function isEmulated(tabId: number | undefined): boolean {
  return tabId !== undefined && emulated.has(tabId);
}

async function send(tabId: number, method: string, params?: object): Promise<unknown> {
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

/** Attach unless already attached (cached in memory for sub-50ms drag/resize). */
async function attach(tabId: number): Promise<void> {
  if (attached.has(tabId)) return;
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (e) {
    if (!/already attached/i.test(message(e))) throw e;
  }
  attached.add(tabId);
}

async function emulate(tabId: number, e: Emulation): Promise<void> {
  await attach(tabId);
  emulated.set(tabId, e);
  persist();
  const prevTouch = touchState.get(tabId);
  const ops: Promise<unknown>[] = [
    send(tabId, "Emulation.setDeviceMetricsOverride", {
      width: e.width,
      height: e.height,
      deviceScaleFactor: e.mobile ? e.dpr : 0,
      mobile: e.mobile,
      scale: e.scale,
    }),
  ];
  if (prevTouch !== e.mobile) {
    touchState.set(tabId, e.mobile);
    ops.push(send(tabId, "Emulation.setTouchEmulationEnabled", { enabled: e.mobile, maxTouchPoints: e.mobile ? 5 : 1 }));
  }
  await Promise.all(ops);
}

const queues = new Map<number, Promise<unknown>>();
/** Serialize viewport/debugger operations per tab so overlapping ops never race or desync. */
function serialize<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(tabId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.then(
    () => {
      if (queues.get(tabId) === tail) queues.delete(tabId);
    },
    () => {
      if (queues.get(tabId) === tail) queues.delete(tabId);
    },
  );
  queues.set(tabId, tail);
  return next;
}

async function stopEmulationUnlocked(tabId: number): Promise<void> {
  await ready();
  if (!emulated.has(tabId) && !attached.has(tabId)) return;
  emulated.delete(tabId);
  tabInner.delete(tabId);
  attached.delete(tabId);
  touchState.delete(tabId);
  persist();
  try {
    await send(tabId, "Emulation.clearDeviceMetricsOverride");
    await send(tabId, "Emulation.setTouchEmulationEnabled", { enabled: false });
    await chrome.debugger.detach({ tabId });
  } catch {
    /* already detached */
  }
}

export async function stopEmulation(tabId: number): Promise<void> {
  return serialize(tabId, () => stopEmulationUnlocked(tabId));
}

/** A screenshot of the emulated viewport (captureVisibleTab would show the whole window). */
export async function captureEmulated(tabId: number): Promise<string> {
  const r = await send(tabId, "Page.captureScreenshot", { format: "png" });
  if (!isRecord(r) || typeof r.data !== "string") throw new Error("screenshot failed");
  return `data:image/png;base64,${r.data}`;
}

/**
 * Emulation for a target size inside a tab of `real` size. With no height
 * the page fills the tab: wider than the tab is scaled down to fit and the
 * height grows so the scaled page still fills it. With a height, the whole
 * width × height box is scaled down until it fits the tab.
 */
export function fit(t: Target, real: Inner): Emulation {
  const dpr = t.device ? deviceDpr(t.width) : 0;
  if (t.height === null) {
    const scale = Math.min(1, real.width / t.width);
    return { width: t.width, height: Math.round(real.height / scale), fixedHeight: false, mobile: t.device, dpr, scale };
  }
  const scale = Math.min(1, real.width / t.width, real.height / t.height);
  return { width: t.width, height: t.height, fixedHeight: true, mobile: t.device, dpr, scale };
}

/**
 * Apply a viewport op to a tab. `inner` is the page's current inner size as
 * the content script sees it (emulated size while emulating). Returns the new
 * state.
 */
export async function viewportOp(
  tab: chrome.tabs.Tab | undefined,
  op: ViewportOp,
  presets: number[],
): Promise<ViewportState & { error?: string }> {
  if (tab?.id === undefined) return { ...stateOf(undefined), error: "no tab" };
  const tabId = tab.id;
  return serialize(tabId, async () => {
    await ready();
    const em = emulated.get(tabId);
    // The content script sees the emulated size while emulating, so remember
    // the tab's own size from before.
    if (!em) tabInner.set(tabId, { ...op.inner });
    const real = tabInner.get(tabId) ?? op.inner;
    const cur: Current = em ?? { ...op.inner, fixedHeight: false, mobile: false };
    const t = target(op, presets, cur);
    if (!t) return stateOf(tabId);
    try {
      if (t === "restore") {
        await stopEmulationUnlocked(tabId);
        return stateOf(tabId);
      }
      listenForDetach();
      await emulate(tabId, fit(t, real));
      return stateOf(tabId);
    } catch (e) {
      attached.delete(tabId);
      touchState.delete(tabId);
      await stopEmulationUnlocked(tabId).catch(() => {});
      return { ...stateOf(tabId), error: message(e) };
    }
  });
}

let detachListener = false;
function listenForDetach(): void {
  if (detachListener || !chrome.debugger) return;
  detachListener = true;
  chrome.debugger.onDetach.addListener((src) => {
    if (src.tabId !== undefined) {
      attached.delete(src.tabId);
      touchState.delete(src.tabId);
      if (emulated.delete(src.tabId)) {
        tabInner.delete(src.tabId);
        persist();
        onDetached?.(src.tabId);
      }
    }
  });
}

/** Called when the user closes the debugging bar (emulation ends). */
export let onDetached: ((tabId: number) => void) | undefined;
export function setOnDetached(fn: (tabId: number) => void): void {
  onDetached = fn;
}

globalThis.chrome?.tabs?.onRemoved.addListener((tabId) => {
  attached.delete(tabId);
  touchState.delete(tabId);
  if (emulated.delete(tabId) || tabInner.delete(tabId)) persist();
});

if (globalThis.chrome?.storage?.session) void ready();
