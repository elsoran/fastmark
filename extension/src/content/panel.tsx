// The Glassmark panel as an in-page slide-over from the right edge (spec 5.4).
// It frames the extension's panel page, so its UI, keystrokes and data stay in
// the extension's origin; the page sees neither its contents nor its keys.
import { useEffect, useRef } from "preact/hooks";
import { newPanelToken, panelURL } from "../shared/panel";
import { rpc } from "./rpc";
import { useStore, type Store } from "./store";

export const panelCSS = /* css */ `
.slideover {
  position: fixed; top: 8px; right: 8px; bottom: 8px; width: 380px; max-width: calc(100vw - 16px);
  border-radius: 16px; overflow: hidden; pointer-events: auto;
  box-shadow: 0 12px 40px rgba(0,0,0,0.28), 0 0 0 1px var(--edge);
  transform: translateX(calc(100% + 16px)); visibility: hidden;
  transition: transform 220ms var(--ease), visibility 0s linear 220ms;
}
.slideover[data-open] { transform: none; visibility: visible; transition: transform 220ms var(--ease), visibility 0s; }
.slideover iframe { display: block; width: 100%; height: 100%; border: 0; background: transparent; color-scheme: normal; }
/* Centred UI (toolbar, toasts, prompts) stays put when the panel opens, and moves left only as far as it must to clear it (about 150px of half-width). */
.stage[data-panel] :is(.toolbar, .toast, .ask, .draw-hint, .help, .width-input) { left: min(50%, calc(100% - 396px - 150px)); }
@media (prefers-reduced-motion: reduce) { .slideover, .slideover[data-open] { transition: none; } }
`;

/** Get (once) the panel frame's URL, registering a fresh token for this tab. */
async function panelSrc(store: Store): Promise<void> {
  if (store.state.panelSrc) return;
  const token = newPanelToken();
  const r = await rpc<{ tabId?: number; error?: string }>({ t: "panelToken", token });
  if (r?.tabId === undefined) return store.toast("The panel could not open");
  store.set({ panelSrc: panelURL(chrome.runtime.getURL("sidepanel/index.html"), r.tabId, token) });
}

export function setPanel(store: Store, open: boolean): void {
  store.set({ panel: open, help: false });
  if (open) panelSrc(store);
}

export function SlideOver({ store }: { store: Store }) {
  const s = useStore(store);
  const frame = useRef<HTMLIFrameElement>(null);
  // Focus the panel when it opens, so typing goes there and not to the page.
  useEffect(() => {
    if (s.panel && s.panelSrc) frame.current?.focus();
  }, [s.panel, s.panelSrc]);
  if (!s.panelSrc) return null;
  return (
    <div class="slideover" data-open={s.panel ? "" : undefined} aria-hidden={!s.panel} data-testid="slideover">
      <iframe ref={frame} src={s.panelSrc} title="Glassmark panel" allow="clipboard-write" tabIndex={s.panel ? 0 : -1} />
    </div>
  );
}
