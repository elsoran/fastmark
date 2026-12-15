// Live HMR UI showcase (npm run preview:ui): renders the real production CSS
// for Fastmark's overlay, compact device bar, editor, Option C panel, session
// popover, and the full interactive Fastmark menu side-by-side.
import { render } from "preact";
import { useState } from "preact/hooks";
import { themeCSS } from "../src/ui/theme.css";
import { pageCSS } from "../src/ui/page.css";
import { overlayCSS } from "../src/content/overlay.css";
import { HELP } from "../src/shared/help";
import { recommendedChoiceIndex } from "../src/shared/item";

const sandboxCSS = /* css */ `
  .demo-shell { min-height: 100vh; padding: 24px 28px 44px; background: var(--bg-base); color: var(--text); }
  .demo-wrap { max-width: 1220px; width: 100%; margin: 0 auto; display: flex; flex-direction: column; gap: 24px; }
  .demo-top { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .demo-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 20px; align-items: start; }
  .demo-col { display: flex; flex-direction: column; gap: 12px; }
  .demo-label { font: 500 11px/1 var(--font-mono); text-transform: uppercase; letter-spacing: 0.06em; color: var(--faint); display: flex; align-items: center; gap: 8px; }
  .demo-tag { font: 500 10px/1 var(--font-mono); padding: 2px 6px; border-radius: var(--r-xs); background: var(--bg-layer-2); border: 0.5px solid var(--border); color: var(--muted); text-transform: none; letter-spacing: 0; }
  .demo-inline { position: static !important; transform: none !important; left: auto !important; top: auto !important; bottom: auto !important; width: fit-content; }
  .demo-pins { display: flex; flex-direction: row; gap: 14px; align-items: center; padding: 12px 14px; width: fit-content; }
  .demo-pins .pin { position: relative !important; margin: 0 !important; transform: none !important; }
  .panel-frame {
    border: 0.5px solid var(--border);
    border-radius: var(--r-xl);
    overflow: hidden;
    box-shadow: var(--elev-overlay);
    background: var(--bg-base);
  }
  .panel-frame .fm-page { min-height: 0; }
`;

const style = document.createElement("style");
style.textContent = themeCSS + pageCSS + overlayCSS + sandboxCSS;
document.head.append(style);

const BrandMark = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
    <rect x="0.5" y="0.5" width="19" height="19" rx="4" fill="#161616" stroke="currentColor" stroke-opacity="0.22" />
    <path d="M5.5 5h9v2.4H8.2v2.1h4.6v2.2H8.2V15H5.5V5z" fill="#f5f5f5" />
    <rect x="11.8" y="12.2" width="2.8" height="2.8" rx="0.5" fill="#5181c7" />
  </svg>
);

function autoSize(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
}

const Icon = ({ d, size = 16 }: { d: string; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

const PRESETS = [
  { id: "mobile", label: "Mobile", width: 375, icon: "M7 3h10a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3zM11 18h2" },
  { id: "tablet", label: "Tablet", width: 768, icon: "M4.5 4h15a1.5 1.5 0 0 1 1.5 1.5v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-13A1.5 1.5 0 0 1 4.5 4zM11 17h2" },
  { id: "desktop", label: "Desktop", width: 1280, icon: "M3 5h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM8 20h8M12 17v3" },
] as const;

type MenuView = "menu" | "site" | "shortcuts" | "settings" | "advanced" | "keys";
const VIEW_TITLE: Record<MenuView, string> = {
  menu: "Menu",
  site: "This site",
  shortcuts: "Shortcuts",
  settings: "Settings",
  advanced: "Advanced",
  keys: "Keys",
};

function NavRow({ label, detail, onClick }: { label: string; detail?: string; onClick: () => void }) {
  return (
    <button class="nav-row" onClick={onClick}>
      <span>{label}</span>
      <span class="muted small">
        {detail} <span aria-hidden="true">›</span>
      </span>
    </button>
  );
}

function MenuBody({ view, go, dark, setDark }: { view: MenuView; go: (v: MenuView) => void; dark: boolean; setDark: (d: boolean) => void }) {
  const [alwaysOn, setAlwaysOn] = useState(false);
  const [shots, setShots] = useState(true);
  const [errors, setErrors] = useState(true);
  const [passKeys, setPassKeys] = useState(false);
  const [allowQ, setAllowQ] = useState(true);
  const [notifyQ, setNotifyQ] = useState(true);
  const [copyStart, setCopyStart] = useState(true);
  const [localOnly, setLocalOnly] = useState(false);

  if (view === "menu") {
    return (
      <nav class="menu-page" data-testid="panel-menu">
        <NavRow label="This site" detail="app.example.com" onClick={() => go("site")} />
        <NavRow label="Shortcuts" onClick={() => go("shortcuts")} />
        <NavRow label="Settings" onClick={() => go("settings")} />
        <button class="nav-row danger">
          <span>Turn off on this tab</span>
        </button>
      </nav>
    );
  }
  if (view === "site") {
    return (
      <section class="card page">
        <label class="opt check">
          <input type="checkbox" checked={alwaysOn} onChange={(e) => setAlwaysOn((e.target as HTMLInputElement).checked)} />
          Always on for this site
        </label>
        <label class="opt check">
          <input type="checkbox" checked={shots} onChange={(e) => setShots((e.target as HTMLInputElement).checked)} />
          Screenshots
        </label>
        <label class="opt check">
          <input type="checkbox" checked={errors} onChange={(e) => setErrors((e.target as HTMLInputElement).checked)} />
          Capture browser errors
        </label>
        <label class="opt check">
          <input type="checkbox" checked={passKeys} onChange={(e) => setPassKeys((e.target as HTMLInputElement).checked)} />
          Pass single keys to the page in Mouse mode
        </label>
      </section>
    );
  }
  if (view === "shortcuts") {
    return (
      <section class="card page">
        <dl class="shortcuts small">
          {HELP.map(([k, v]) => (
            <>
              <dt>
                <kbd>{k}</kbd>
              </dt>
              <dd>{v}</dd>
            </>
          ))}
        </dl>
      </section>
    );
  }
  if (view === "settings") {
    return (
      <>
        <section class="card page">
          <label class="opt check">
            <input type="checkbox" checked={allowQ} onChange={(e) => setAllowQ((e.target as HTMLInputElement).checked)} />
            Agents may ask questions
          </label>
          <label class="opt check">
            <input type="checkbox" checked={notifyQ} onChange={(e) => setNotifyQ((e.target as HTMLInputElement).checked)} />
            Desktop notification for questions
          </label>
          <label class="opt check">
            <input type="checkbox" checked={copyStart} onChange={(e) => setCopyStart((e.target as HTMLInputElement).checked)} />
            Copy agent prompt on session start
          </label>
          <label class="opt check">
            <input type="checkbox" checked={shots} onChange={(e) => setShots((e.target as HTMLInputElement).checked)} />
            Screenshots
          </label>
          <label class="opt">
            <span>Session idle timeout</span>
            <span class="row">
              <input class="field" style={{ width: "64px" }} type="number" value="10" />
              <span class="muted small">min</span>
            </span>
          </label>
          <div class="opt">
            <span>Appearance</span>
            <div class="seg" role="radiogroup" aria-label="Appearance">
              <button class="btn" aria-pressed={!dark} onClick={() => setDark(false)}>
                Light
              </button>
              <button class="btn" aria-pressed={dark} onClick={() => setDark(true)}>
                Dark
              </button>
            </div>
          </div>
        </section>
        <nav class="menu-page">
          <NavRow label="Advanced" onClick={() => go("advanced")} />
        </nav>
      </>
    );
  }
  if (view === "advanced") {
    return (
      <>
        <section class="card page">
          <label class="opt check">
            <input type="checkbox" checked={localOnly} onChange={(e) => setLocalOnly((e.target as HTMLInputElement).checked)} />
            Local only (no tunnel; agents on this computer only).
          </label>
          <label class="opt">
            <span>Viewport presets</span>
            <input class="field" style={{ width: "160px" }} value="375, 430, 768, 1024, 1280, 1440" />
          </label>
          <label class="opt">
            <span>Keep resolved items</span>
            <span class="row">
              <input class="field" style={{ width: "64px" }} type="number" value="30" />
              <span class="muted small">days</span>
            </span>
          </label>
        </section>
        <nav class="menu-page">
          <NavRow label="Keys" onClick={() => go("keys")} />
        </nav>
      </>
    );
  }
  return (
    <section class="card page">
      <div class="keymap">
        {[
          ["Comment", "c"],
          ["Pick", "p"],
          ["Draw", "d"],
          ["Text", "t"],
          ["Send drafts", "s"],
          ["Panel", "l"],
          ["Hide markup", "h"],
          ["Focus width", "w"],
        ].map(([label, key]) => (
          <label class="opt" key={label}>
            <input class="field key" value={key} />
            <span class="small">{label}</span>
          </label>
        ))}
      </div>
    </section>
  );
}

function Showcase() {
  const [dark, setDark] = useState(true);
  const [activeMode, setActiveMode] = useState("comment");
  const [sendMode, setSendMode] = useState<"batch" | "live">("batch");
  const [width, setWidth] = useState<number | null>(375);
  const [connected, setConnected] = useState(true);
  const [sessionOpen, setSessionOpen] = useState(false);
  const [panelStack, setPanelStack] = useState<MenuView[]>([]);
  const [menuStack, setMenuStack] = useState<MenuView[]>(["menu"]);
  const [filter, setFilter] = useState("open");

  const choices = ["Top under nav", "Bottom bar"];
  const recIdx = recommendedChoiceIndex(choices);
  const panelView = panelStack[panelStack.length - 1];
  const menuView = menuStack[menuStack.length - 1];

  return (
    <div class="fm-page demo-shell" data-appearance={dark ? "dark" : "light"}>
      <div class="demo-wrap">
        <header class="demo-top">
          <div class="brand-mark">
            <BrandMark />
            <span>Fastmark · Live UI Preview</span>
          </div>
          <div class="row">
            <div class="seg" role="radiogroup" aria-label="Session state">
              <button class="btn" aria-pressed={connected} onClick={() => setConnected(true)}>
                Connected
              </button>
              <button class="btn" aria-pressed={!connected} onClick={() => setConnected(false)}>
                Waiting
              </button>
            </div>
            <div class="seg" role="radiogroup" aria-label="Appearance">
              <button class="btn" aria-pressed={dark} onClick={() => setDark(true)}>
                Dark
              </button>
              <button class="btn" aria-pressed={!dark} onClick={() => setDark(false)}>
                Light
              </button>
            </div>
          </div>
        </header>

        <div class="demo-grid">
          {/* Column 1: Overlay chrome */}
          <div class="demo-col">
            <div class="demo-label">
              Always-On Compact Device Bar <span class="demo-tag">icons + width</span>
            </div>
            <div class="device-bar surface demo-inline" role="toolbar" aria-label="Viewport">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  class="btn icon"
                  aria-label={p.label}
                  title={`${p.label} (${p.width}px)`}
                  aria-pressed={width === p.width}
                  onClick={() => setWidth(p.width)}
                >
                  <Icon d={p.icon} size={15} />
                </button>
              ))}
              <span class="sep" />
              <label class="vp-w" title="Custom viewport width (W)">
                <input
                  type="number"
                  min={200}
                  max={4000}
                  aria-label="Width"
                  value={width ?? 1440}
                  onInput={(e) => {
                    const n = Number((e.currentTarget as HTMLInputElement).value);
                    if (Number.isFinite(n) && n >= 200) setWidth(n);
                  }}
                />
                <span>px</span>
              </label>
              {width !== null && (
                <button class="btn icon" aria-label="Reset" title="Reset to tab width (0)" onClick={() => setWidth(null)}>
                  <Icon d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" size={14} />
                </button>
              )}
            </div>

            <div class="demo-label" style={{ marginTop: "6px" }}>
              Overlay Toolbar &amp; Status Pins
            </div>
            <div class="toolbar surface demo-inline" role="toolbar">
              {[
                ["comment", "Comment", "C", "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"],
                ["pick", "Pick", "P", "M4 4l6.5 16 2.3-6.7L19.5 11zM13 13l6 6"],
                ["draw", "Draw", "D", "M15.5 4.5l4 4L8 20H4v-4zM13 7l4 4"],
                ["text", "Text", "T", "M5 6V4h14v2M12 4v16M9 20h6"],
              ].map(([id, label, key, d]) => (
                <button key={id} class="btn icon" aria-pressed={activeMode === id} title={`${label} (${key})`} onClick={() => setActiveMode(id)}>
                  <Icon d={d} size={16} />
                </button>
              ))}
            </div>

            <div class="card demo-pins">
              <button class="pin tone-draft draft">1</button>
              <button class="pin tone-open">2</button>
              <button class="pin tone-claimed">3</button>
              <button class="pin tone-needs">
                4<span class="q">?</span>
              </button>
              <button class="pin tone-resolved">5</button>
            </div>

            <div class="demo-label" style={{ marginTop: "6px" }}>
              Unified Editor
            </div>
            <div class="popover surface editor demo-inline" style={{ width: "100%", maxWidth: "340px" }}>
              <div class="editor-title">Pick · button[data-testid="save"]</div>
              <textarea
                class="field"
                rows={2}
                defaultValue="Tighten horizontal padding to 12px and align with the secondary button."
                onInput={(e) => autoSize(e.currentTarget as HTMLTextAreaElement)}
              />
              <div class="row end">
                <button class="btn">
                  Cancel <kbd>Esc</kbd>
                </button>
                <button class="btn primary">
                  Save <kbd>↵</kbd>
                </button>
              </div>
            </div>
          </div>

          {/* Column 2: Interactive Option C Panel */}
          <div class="demo-col">
            <div class="demo-label">
              Fastmark Panel · Option C <span class="demo-tag">click ☰ or Connected ▾</span>
            </div>
            <div class="panel-frame">
              <div class="fm-page" data-appearance={dark ? "dark" : "light"}>
                <div class="panel-head">
                  {panelView ? (
                    <div class="row">
                      <button class="btn menu-btn" aria-label="Back" onClick={() => setPanelStack((s) => s.slice(0, -1))}>
                        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M10 3.5L5.5 8 10 12.5" />
                        </svg>
                      </button>
                      <strong>{VIEW_TITLE[panelView]}</strong>
                    </div>
                  ) : (
                    <div class="row between">
                      <span class="row">
                        <button class="btn menu-btn" aria-label="Menu" title="Menu" onClick={() => setPanelStack(["menu"])}>
                          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
                            <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
                          </svg>
                        </button>
                        <span class="brand-mark">
                          <BrandMark />
                          Fastmark
                        </span>
                      </span>
                      <span class="row">
                        <span class="session-ind" data-open={sessionOpen ? "" : undefined}>
                          <button
                            class={`btn session-pill${connected ? " on" : ""}`}
                            onClick={() => setSessionOpen((o) => !o)}
                            title={connected ? "Agent connected" : "Waiting for agent"}
                          >
                            <span class="dot" />
                            <span>{connected ? "Connected" : "Copy link"}</span>
                            <svg class="chev" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                              <path d="M4.5 6.5L8 10l3.5-3.5" />
                            </svg>
                          </button>
                          <div class="session-pop">
                            <div class="card">
                              <div class="row between">
                                <h2>Review session</h2>
                                <button class="btn" onClick={() => setSessionOpen(false)}>
                                  End session
                                </button>
                              </div>
                              <div class="prompt">Connect to my Fastmark review session: https://example.trycloudflare.com/s/demo/</div>
                              <div class="row">
                                <button class="btn primary">Copy agent prompt</button>
                                <span class="small muted">{connected ? "Agent connected" : "Waiting for agent"}</span>
                              </div>
                            </div>
                          </div>
                        </span>
                        <div class="seg">
                          <button class="btn" aria-pressed={sendMode === "batch"} onClick={() => setSendMode("batch")}>
                            Batch
                          </button>
                          <button class="btn" aria-pressed={sendMode === "live"} onClick={() => setSendMode("live")}>
                            Live
                          </button>
                        </div>
                      </span>
                    </div>
                  )}
                </div>

                {panelView ? (
                  <MenuBody view={panelView} go={(v) => setPanelStack((s) => [...s, v])} dark={dark} setDark={setDark} />
                ) : (
                  <>
                    <div class="row between">
                      <strong>Marks on app.example.com</strong>
                    </div>
                    <div class="tabs" role="tablist">
                      {[
                        ["open", "Open", 0],
                        ["needs", "Needs answer", 1],
                        ["resolved", "Resolved", 0],
                        ["all", "All", 0],
                      ].map(([id, label, count]) => (
                        <button key={id} class="tab" role="tab" aria-pressed={filter === id} onClick={() => setFilter(id as string)}>
                          {label}
                          {(count as number) > 0 && <span class="tab-count">{count}</span>}
                        </button>
                      ))}
                    </div>

                    <div class="list">
                      <div class="thread-item tone-needs">
                        <div class="tl-row">
                          <div class="tl-gutter">
                            <span class="tl-avatar">Y</span>
                            <span class="tl-stem" />
                          </div>
                          <div class="tl-content">
                            <div class="tl-top">
                              <span class="tl-name">You</span>
                              <span class="tl-loc">pick · /settings</span>
                            </div>
                            <div class="tl-text">Make the header action bar stay sticky on mobile widths.</div>
                          </div>
                        </div>
                        <div class="tl-row">
                          <div class="tl-gutter">
                            <span class="tl-avatar agent-needs">A</span>
                          </div>
                          <div class="tl-content">
                            <div class="tl-top">
                              <span class="tl-name needs">Agent asks</span>
                              <span class="status-pill">
                                <span class="dot" /> Needs answer
                              </span>
                            </div>
                            <div class="tl-text">Should the sticky bar sit at the top under the nav or pinned to the bottom?</div>
                            <div class="tl-actions">
                              {choices.map((c, ci) => (
                                <button key={c} class={`btn${ci === recIdx ? " primary" : ""}`}>
                                  {c}
                                </button>
                              ))}
                            </div>
                            <div class="tl-reply">
                              <textarea
                                class="field"
                                rows={1}
                                placeholder="Or type a reply…"
                                onInput={(e) => autoSize(e.currentTarget as HTMLTextAreaElement)}
                              />
                            </div>
                          </div>
                        </div>
                      </div>

                      <div class="thread-item tone-claimed">
                        <div class="tl-row">
                          <div class="tl-gutter">
                            <span class="tl-avatar">Y</span>
                          </div>
                          <div class="tl-content">
                            <div class="tl-top">
                              <span class="tl-name">You</span>
                              <span class="status-pill">
                                <span class="dot" /> Working
                              </span>
                            </div>
                            <div class="tl-text">Invoice table overflows horizontally at 375px.</div>
                          </div>
                        </div>
                      </div>

                      <div class="thread-item tone-resolved">
                        <div class="tl-row">
                          <div class="tl-gutter">
                            <span class="tl-avatar">Y</span>
                            <span class="tl-stem" />
                          </div>
                          <div class="tl-content">
                            <div class="tl-top">
                              <span class="tl-name">You</span>
                              <span class="tl-loc">text · /pricing</span>
                            </div>
                            <div class="tl-text">Update CTA label to "Start free trial".</div>
                          </div>
                        </div>
                        <div class="tl-row">
                          <div class="tl-gutter">
                            <span class="tl-avatar agent-ok">A</span>
                          </div>
                          <div class="tl-content">
                            <div class="tl-top">
                              <span class="tl-name ok">Agent resolved</span>
                              <span class="status-pill">
                                <span class="dot" /> Resolved
                              </span>
                            </div>
                            <div class="tl-text">Updated PricingCard.tsx CTA label and verified layout at 375px and 1280px.</div>
                            <div class="tl-actions">
                              <button class="btn primary">Accept</button>
                              <button class="btn">Reopen</button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Column 3: Fastmark Menu always open & interactive */}
          <div class="demo-col">
            <div class="demo-label">
              Fastmark Menu <span class="demo-tag">click rows to navigate</span>
            </div>
            <div class="seg" role="tablist" aria-label="Menu preview pages">
              {(["menu", "site", "shortcuts", "settings", "advanced", "keys"] as MenuView[]).map((v) => (
                <button
                  key={v}
                  class="btn"
                  aria-pressed={menuView === v}
                  onClick={() => setMenuStack(v === "menu" ? ["menu"] : ["menu", v])}
                >
                  {VIEW_TITLE[v]}
                </button>
              ))}
            </div>
            <div class="panel-frame">
              <div class="fm-page" data-appearance={dark ? "dark" : "light"}>
                <div class="panel-head">
                  <div class="row">
                    {menuStack.length > 1 && (
                      <button class="btn menu-btn" aria-label="Back" onClick={() => setMenuStack((s) => s.slice(0, -1))}>
                        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M10 3.5L5.5 8 10 12.5" />
                        </svg>
                      </button>
                    )}
                    <strong>{VIEW_TITLE[menuView]}</strong>
                  </div>
                </div>
                <MenuBody view={menuView} go={(v) => setMenuStack((s) => [...s, v])} dark={dark} setDark={setDark} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

render(<Showcase />, document.getElementById("root")!);
