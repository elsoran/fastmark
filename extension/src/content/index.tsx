// Content script entry: mounts the overlay in a closed shadow root on armed tabs.
import { render } from "preact";
import { glassCSS } from "../ui/glass.css";
import { legibleAlpha, pageColorAt, parseColor } from "../ui/contrast";
import { buildKeyMap, isEditableTarget, keyEventPath, resolveKey, type Action } from "../shared/keys";
import type { Broadcast, Snapshot } from "../shared/messages";
import type { Item } from "../shared/item";
import { App, sendAll, upsert, viewport } from "./app";
import { elementAt } from "./context";
import { overlayCSS } from "./overlay.css";
import { rpc } from "./rpc";
import { Store, type Mode } from "./store";
import { handleModeKey } from "./modes";
import { listenForErrors, setZoom } from "./evidence";
import { panelCSS, restorePanel, setPanel } from "./panel";


function sheet(css: string): CSSStyleSheet | null {
  try {
    const s = new CSSStyleSheet();
    s.replaceSync(css);
    return s;
  } catch {
    return null;
  }
}

class Overlay {
  store = new Store();
  host: HTMLElement;
  root: ShadowRoot;
  stage: HTMLDivElement;
  private keyMap = buildKeyMap({});
  private cleanups: (() => void)[] = [];

  constructor() {
    this.host = document.createElement("glassmark-root");
    this.host.setAttribute("style", "all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;");
    this.root = this.host.attachShadow({ mode: __DEV__ ? "open" : "closed" });
    const css = [glassCSS, overlayCSS, panelCSS];
    const sheets = css.map(sheet).filter((x): x is CSSStyleSheet => !!x);
    if (sheets.length === css.length) {
      this.root.adoptedStyleSheets = sheets;
    } else {
      const style = document.createElement("style");
      style.textContent = css.join("");
      this.root.append(style);
    }
    this.stage = document.createElement("div");
    this.stage.className = "stage";
    this.stage.setAttribute("popover", "manual");
    this.root.append(this.stage);
    this.store.host = this.host;
    this.store.root = this.root;
  }

  mount(openPanel = false): void {
    document.documentElement.append(this.host);
    this.show();
    render(<App store={this.store} />, this.stage);
    this.isolateEvents();
    this.watch();
    this.listen();
    this.store.subscribe(() => this.sync());
    listenForErrors();
    rpc<number>({ t: "zoom" }).then((z) => setZoom(z));
    rpc<{ emulated: boolean; mobile: boolean }>({ t: "viewportState" }).then((vp) => vp && this.store.set({ vp }));
    rpc<Snapshot>({ t: "snapshot" }).then((s) => s && this.apply(s));
    rpc<Item[]>({ t: "items", site: location.origin }).then((items) => items && this.store.set({ items }));
    if (openPanel) setPanel(this.store, true);
    restorePanel(this.store);
  }

  show(): void {
    try {
      if (this.stage.matches(":popover-open")) this.stage.hidePopover();
      this.stage.showPopover();
    } catch {
      /* not connected yet */
    }
  }

  /** Keep page handlers from seeing events that start inside Glassmark UI. */
  private isolateEvents(): void {
    const stop = (e: Event) => e.stopPropagation();
    for (const t of ["keydown", "keyup", "keypress", "input", "focusin", "focusout", "pointerdown", "pointerup", "pointermove", "mousedown", "mouseup", "click", "dblclick", "contextmenu", "wheel", "touchstart", "touchend"]) {
      this.root.addEventListener(t, stop);
    }
  }

  private watch(): void {
    // Re-attach if the page removes us; re-show above newly opened modal dialogs.
    const mo = new MutationObserver((records) => {
      if (!this.host.isConnected) {
        document.documentElement.append(this.host);
        this.show();
        return;
      }
      for (const r of records) {
        if (r.type === "attributes" && r.target instanceof HTMLDialogElement && r.target.open) {
          queueMicrotask(() => this.show());
          return;
        }
        if (r.type === "childList") {
          for (const n of r.addedNodes) {
            if (n instanceof HTMLElement && (n.matches("dialog[open]") || n.matches("[popover]"))) {
              queueMicrotask(() => this.show());
              return;
            }
          }
        }
      }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
    // showModal() doesn't always change attributes before paint; also catch focus moving into a dialog.
    const onFocus = (e: FocusEvent) => {
      const t = e.target as Element | null;
      if (t && t.closest?.("dialog")) this.show();
    };
    document.addEventListener("focusin", onFocus, true);
    this.cleanups.push(() => mo.disconnect(), () => document.removeEventListener("focusin", onFocus, true));

    const mq = [matchMedia("(prefers-color-scheme: dark)")];
    const onScheme = () => this.applyTheme();
    for (const m of mq) m.addEventListener("change", onScheme);
    this.cleanups.push(() => mq.forEach((m) => m.removeEventListener("change", onScheme)));

    this.watchBlurCost();
  }

  /** Pause blur while scrolling if frames run long (spec 5.7 guardrail). */
  private watchBlurCost(): void {
    let last = 0;
    let slow = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let raf = 0;
    const frame = (t: number) => {
      if (last && t - last > 16.7) slow++;
      last = t;
      if (slow >= 3) this.host.setAttribute("data-blur-paused", "");
      raf = requestAnimationFrame(frame);
    };
    const onScroll = () => {
      if (!raf) {
        last = 0;
        slow = 0;
        raf = requestAnimationFrame(frame);
      }
      clearTimeout(timer);
      timer = setTimeout(() => {
        cancelAnimationFrame(raf);
        raf = 0;
        this.host.removeAttribute("data-blur-paused");
        this.checkContrast();
      }, 200);
    };
    addEventListener("scroll", onScroll, { capture: true, passive: true });
    this.cleanups.push(() => removeEventListener("scroll", onScroll, { capture: true } as EventListenerOptions));
  }

  /** Raise surface alpha where text would be under 4.5:1 against the page. */
  checkContrast(): void {
    const settings = this.store.state.snapshot.settings;
    if (settings.theme === "solid") return;
    const dark = this.host.getAttribute("data-appearance") === "dark";
    const text: [number, number, number] = dark ? [241, 243, 246] : [17, 21, 28];
    const surface: [number, number, number] = dark ? [24, 26, 30] : [255, 255, 255];
    for (const el of this.root.querySelectorAll<HTMLElement>(".glass")) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      const below = elementAt(r.left + r.width / 2, r.top + r.height / 2, this.host);
      const page = pageColorAt(below);
      const base = parseColor(getComputedStyle(el).backgroundColor)?.a ?? 0.55;
      const a = legibleAlpha(text, surface, page, Math.min(base, 0.55));
      el.style.setProperty("--surface", `rgba(${surface.join(",")},${a})`);
    }
  }

  private applyTheme(): void {
    const s = this.store.state.snapshot.settings;
    const dark = s.appearance === "dark" || (s.appearance === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
    this.host.setAttribute("data-appearance", dark ? "dark" : "light");
    this.host.setAttribute("data-theme", s.theme);
    this.host.style.setProperty("--accent", s.accent);
  }

  private apply(snapshot: Snapshot): void {
    this.keyMap = buildKeyMap(snapshot.settings.keys);
    this.store.set({ snapshot });
    this.applyTheme();
    requestAnimationFrame(() => this.checkContrast());
  }

  private lastHidden = false;
  private sync(): void {
    // Centred UI only moves aside for the docked panel; a floating window goes where you put it.
    this.stage.toggleAttribute("data-panel", this.store.state.panel && !this.store.state.panelWin.box);
    const h = this.store.state.hidden;
    if (h !== this.lastHidden) {
      this.lastHidden = h;
      this.stage.toggleAttribute("data-hidden", h);
    }
  }

  private listen(): void {
    const onMsg = (msg: Broadcast) => {
      switch (msg.t) {
        case "state":
          this.apply(msg.snapshot);
          break;
        case "item":
          if (msg.item.site === location.origin) this.store.set((s) => ({ items: upsert(s.items, msg.item) }));
          break;
        case "items":
          this.store.set({ items: msg.items.filter((i) => i.site === location.origin) });
          break;
        case "toast":
          this.toast(msg.text);
          break;
        case "focusItem":
          this.focusItem(msg.id);
          break;
        case "disarm":
          this.destroy();
          break;
        case "viewport":
          this.store.set({ vp: { emulated: msg.state.emulated, mobile: msg.state.mobile } });
          break;
        case "panel":
          // From the panel's close button or Escape, or the toolbar icon (toggle).
          setPanel(this.store, msg.open ?? !this.store.state.panel);
          if (!this.store.state.panel) (document.activeElement as HTMLElement | null)?.blur?.();
          break;
      }
    };
    chrome.runtime.onMessage.addListener(onMsg);
    this.cleanups.push(() => chrome.runtime.onMessage.removeListener(onMsg));

    const onKey = (e: KeyboardEvent) => this.onKey(e);
    addEventListener("keydown", onKey, true);
    this.cleanups.push(() => removeEventListener("keydown", onKey, true));

    // Reviewer activity (for the bridge's idle timer), at most every 10 s.
    let lastPing = 0;
    const ping = () => {
      const t = Date.now();
      if (t - lastPing > 10000) {
        lastPing = t;
        rpc({ t: "activity" }).catch(() => {});
      }
    };
    for (const ev of ["pointerdown", "keydown", "wheel"]) addEventListener(ev, ping, { capture: true, passive: true });
    this.cleanups.push(() => ["pointerdown", "keydown", "wheel"].forEach((ev) => removeEventListener(ev, ping, { capture: true } as EventListenerOptions)));
  }

  toast(text: string): void {
    this.store.toast(text);
  }

  private focusItem(id: string): void {
    const it = this.store.state.items.find((i) => i.id === id);
    if (!it) return;
    const el = document.querySelector(it.anchor.selector);
    if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
    else scrollTo({ top: it.anchor.docPoint.y - innerHeight / 2, behavior: "smooth" });
    this.store.set({ openItem: id, draft: null, hidden: false });
  }

  private onKey(e: KeyboardEvent): void {
    const st = this.store.state;
    const site = st.snapshot.settings.sites[location.origin];
    // Typing in an editable field (the page's or Glassmark's own) is never a shortcut.
    if (isEditableTarget(keyEventPath(e, this.host, this.root))) return;
    // Mode-specific keys first (draw tools, pick navigation, text toggle).
    if (handleModeKey(this, e)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    const action = resolveKey(e, { armed: true, mode: st.mode, passNext: st.passNext, passKeysInMouse: !!site?.passKeysInMouse }, this.keyMap);
    if (st.passNext && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) {
      this.store.set({ passNext: false });
      return;
    }
    if (!action) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.run(action);
  }

  run(action: Action): void {
    const st = this.store.state;
    const setMode = (mode: Mode) => this.store.setMode(mode);
    switch (action) {
      case "escape":
        // Esc on the page never closes the panel, so switching tools keeps it open (L or ✕ close it).
        if (st.help) this.store.set({ help: false });
        else if (st.draft || st.openItem) this.store.set({ draft: null, openItem: null });
        else setMode("mouse");
        break;
      case "mouse":
      case "comment":
      case "pick":
      case "draw":
      case "text":
        setMode(action);
        break;
      case "send":
        sendAll(this.store);
        break;
      case "panel":
        setPanel(this.store, !st.panel);
        break;
      case "hide":
        this.store.set({ hidden: !st.hidden });
        break;
      case "help":
        this.store.set({ help: !st.help });
        break;
      case "passthrough":
        this.store.set({ passNext: true });
        this.toast("Next key goes to the page");
        break;
      case "exactWidth":
        this.store.set({ widthInput: true, draft: null, openItem: null });
        break;
      default:
        viewport(this.store, { kind: action, inner: { width: innerWidth, height: innerHeight } });
    }
  }

  destroy(): void {
    for (const c of this.cleanups) c();
    render(null, this.stage);
    this.host.remove();
    window.__glassmark = false;
  }
}

async function boot(): Promise<void> {
  if (window.__glassmark) return;
  window.__glassmark = true;
  const r = await rpc<{ arm: boolean; panel?: boolean }>({ t: "shouldArm" }).catch(() => ({ arm: false, panel: false }));
  if (!r?.arm) {
    window.__glassmark = false;
    return;
  }
  const start = () => new Overlay().mount(!!r.panel);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
}

boot();
