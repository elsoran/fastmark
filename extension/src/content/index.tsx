// Content script entry: mounts the overlay in a closed shadow root on armed tabs.
import { render } from "preact";
import { themeCSS } from "../ui/theme.css";
import { buildKeyMap, isEditableTarget, keyEventPath, resolveKey, type Action } from "../shared/keys";
import type { Broadcast, Snapshot } from "../shared/messages";
import type { Item } from "../shared/item";
import { App, sendAll, upsert } from "./app";
import { overlayCSS } from "./overlay.css";
import { rpc } from "./rpc";
import { Store, type Mode } from "./store";
import { handleModeKey } from "./modes";
import { resolveSelector } from "./context";
import { listenForErrors, setZoom } from "./evidence";


function sheet(css: string): CSSStyleSheet | null {
  try {
    const s = new CSSStyleSheet();
    s.replaceSync(css);
    return s;
  } catch {
    return null;
  }
}

function stopEvent(e: Event): void {
  e.stopPropagation();
}

class Overlay {
  store = new Store();
  host: HTMLElement;
  root: ShadowRoot;
  stage: HTMLDivElement;
  private keyMap = buildKeyMap({});
  private cleanups: (() => void)[] = [];

  constructor() {
    this.host = document.createElement("fastmark-root");
    this.host.setAttribute("style", "all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;");
    this.root = this.host.attachShadow({ mode: __DEV__ ? "open" : "closed" });
    const css = [themeCSS, overlayCSS];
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

  mount(): void {
    document.querySelectorAll("fastmark-root").forEach((n) => n.remove());
    document.documentElement.append(this.host);
    this.show();
    render(<App store={this.store} />, this.stage);
    this.isolateEvents();
    this.watch();
    this.listen();
    this.store.subscribe(() => this.sync());
    listenForErrors();
    void rpc<number>({ t: "zoom" }).then((z) => setZoom(z));
    void rpc<Snapshot>({ t: "snapshot" }).then((s) => s && this.apply(s));
    void rpc<Item[]>({ t: "items", site: location.origin }).then((items) => items && this.store.set({ items }));
  }

  show(): void {
    try {
      if (this.stage.matches(":popover-open")) this.stage.hidePopover();
      this.stage.showPopover();
    } catch {
      /* not connected yet */
    }
  }

  /** Keep page handlers from seeing events that start inside Fastmark UI. */
  private isolateEvents(): void {
    for (const t of ["keydown", "keyup", "keypress", "input", "focusin", "focusout", "pointerdown", "pointerup", "pointermove", "mousedown", "mouseup", "click", "dblclick", "contextmenu", "wheel", "touchstart", "touchend"]) {
      this.root.addEventListener(t, stopEvent);
    }
    // Focusing an editor moves focus from the page into Fastmark's shadow root.
    // Stop those focus transitions at window capture so a page's open menu/modal
    // (which often closes on focusout) never sees them.
    const relatedToUs = (rt: EventTarget | null): boolean =>
      rt instanceof Node && (rt === this.host || this.host.contains(rt) || this.root.contains(rt));
    const focusGuard = (event: Event) => {
      const target = event.target;
      const related = event instanceof FocusEvent ? event.relatedTarget : null;
      const fromOrToUs =
        target === this.host ||
        (target instanceof Node && (target === this.root || this.root.contains(target))) ||
        relatedToUs(related);
      if (fromOrToUs) event.stopImmediatePropagation();
    };
    for (const t of ["focusin", "focusout", "focus", "blur"]) addEventListener(t, focusGuard, true);
    // Pointer presses inside Fastmark UI must not reach page document/window
    // capture listeners (menu/modal "click outside" handlers). Stopping them at
    // window capture keeps our click/input handlers working; drawing is exempt
    // because it needs the full pointer sequence.
    const pointerGuard = (event: Event) => {
      if (!(event instanceof MouseEvent) || !event.composedPath().includes(this.host)) return;
      const inner = this.root.elementFromPoint(event.clientX, event.clientY);
      if (inner?.closest(".draw-live.active")) return;
      if (event.type === "pointerdown" && inner?.closest(".capture")) event.preventDefault();
      event.stopImmediatePropagation();
    };
    for (const t of ["pointerdown", "mousedown"]) addEventListener(t, pointerGuard, true);
    this.cleanups.push(() => {
      for (const t of ["focusin", "focusout", "focus", "blur"]) removeEventListener(t, focusGuard, true);
      for (const t of ["pointerdown", "mousedown"]) removeEventListener(t, pointerGuard, true);
    });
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
      if (e.target instanceof Element && e.target.closest("dialog")) this.show();
    };
    document.addEventListener("focusin", onFocus, true);
    this.cleanups.push(() => mo.disconnect(), () => document.removeEventListener("focusin", onFocus, true));

    const mq = matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => this.applyTheme();
    mq.addEventListener("change", onScheme);
    this.cleanups.push(() => mq.removeEventListener("change", onScheme));
  }

  private applyTheme(): void {
    const s = this.store.state.snapshot.settings;
    const dark = s.appearance === "dark" || (s.appearance === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
    this.host.setAttribute("data-appearance", dark ? "dark" : "light");
  }

  private apply(snapshot: Snapshot): void {
    this.keyMap = buildKeyMap(snapshot.settings.keys);
    this.store.set({ snapshot });
    this.applyTheme();
  }

  private lastHidden = false;
  private sync(): void {
    const h = this.store.state.hidden;
    if (h !== this.lastHidden) {
      this.lastHidden = h;
      this.stage.toggleAttribute("data-hidden", h);
    }
  }

  private listen(): void {
    const onMsg = (msg: Broadcast, _sender: chrome.runtime.MessageSender, respond: (r?: unknown) => void) => {
      switch (msg.t) {
        case "state":
          this.apply(msg.snapshot);
          break;
        case "item":
          if (msg.item.site === location.origin) this.store.set((s) => ({ items: upsert(s.items, msg.item) }));
          break;
        case "itemDeleted":
          this.store.set((s) => ({
            items: s.items.filter((i) => i.id !== msg.id),
            openItem: s.openItem === msg.id ? null : s.openItem,
          }));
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
          respond({ ok: true });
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
    this.cleanups.push(() => ["pointerdown", "keydown", "wheel"].forEach((ev) => removeEventListener(ev, ping, { capture: true })));
  }

  toast(text: string): void {
    this.store.toast(text);
  }

  private focusItem(id: string): void {
    const it = this.store.state.items.find((i) => i.id === id);
    if (!it) return;
    const el = it.anchor.selector ? resolveSelector(it.anchor.selector, it.targets[0]?.shadowHosts) : null;
    if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
    else scrollTo({ top: it.anchor.docPoint.y - innerHeight / 2, behavior: "smooth" });
    this.store.set({ openItem: id, draft: null, hidden: false });
  }

  private onKey(e: KeyboardEvent): void {
    const st = this.store.state;
    const site = st.snapshot.settings.sites[location.origin];
    // Typing in an editable field (the page's or Fastmark's own) is never a shortcut.
    const active = this.root.activeElement;
    if ((active && isEditableTarget([active])) || isEditableTarget(keyEventPath(e, this.host, this.root))) return;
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
        // Esc on the page never closes the Side Panel, so switching tools keeps it open (Alt+Shift+M closes it).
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
        void sendAll(this.store);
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
    }
  }

  destroy(): void {
    for (const c of this.cleanups) c();
    window.postMessage({ __fastmark: "stop" }, "*");
    render(null, this.stage);
    this.host.remove();
    window.__fastmark = false;
  }
}

function startOverlay(): void {
  new Overlay().mount();
}

async function boot(): Promise<void> {
  if (window.__fastmark) return;
  window.__fastmark = true;
  const r = await rpc<{ arm: boolean }>({ t: "shouldArm" }).catch(() => ({ arm: false }));
  if (!r?.arm) {
    window.__fastmark = false;
    return;
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startOverlay, { once: true });
  else startOverlay();
}

void boot();
