// Live HMR UI showcase (npm run preview:ui): renders the real production CSS
// for Path A: on-page 4-tool pill, unified editor, native Side Panel (with
// pending/copy-link/connected pill, built-in 1-row Viewport Bar, Option C
// threads, interactive Menu), and full-window first-install onboarding.
import { render } from "preact";
import { useState } from "preact/hooks";
import { themeCSS } from "../src/ui/theme.css";
import { pageCSS } from "../src/ui/page.css";
import { overlayCSS } from "../src/content/overlay.css";
import { HELP } from "../src/shared/help";
import { recommendedChoiceIndex } from "../src/shared/item";
import { detectOS, installCommand } from "../src/ui/install";

const sandboxCSS = /* css */ `
  .demo-shell { min-height: 100vh; padding: 24px 28px 44px; background: var(--bg-base); color: var(--text); }
  .demo-wrap { max-width: 1220px; width: 100%; margin: 0 auto; display: flex; flex-direction: column; gap: 24px; }
  .demo-top { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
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
    min-height: 540px;
    display: flex;
    flex-direction: column;
  }
  .panel-frame .fm-page { min-height: 540px; flex: 1; }
`;

const style = document.createElement("style");
style.textContent = themeCSS + pageCSS + overlayCSS + sandboxCSS;
document.head.append(style);

const BrandMark = ({ size = 16 }: { size?: number }) => (
  <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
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

type MenuView = "menu" | "site" | "shortcuts" | "settings";
const VIEW_TITLE: Record<MenuView, string> = {
  menu: "Menu",
  site: "This site",
  shortcuts: "Shortcuts",
  settings: "Settings",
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
        <button class="nav-row">
          <span>End session</span>
        </button>
        <button class="nav-row danger">
          <span>Close Fastmark</span>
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
  return (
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
      <label class="opt check">
        <input type="checkbox" checked={localOnly} onChange={(e) => setLocalOnly((e.target as HTMLInputElement).checked)} />
        Local only (no tunnel; applies next session)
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
  );
}

function Showcase() {
  const [dark, setDark] = useState(true);
  const [activeMode, setActiveMode] = useState("comment");
  const [sendMode, setSendMode] = useState<"batch" | "live">("batch");
  const [width, setWidth] = useState<number | null>(375);
  const [pillState, setPillState] = useState<"pending" | "waiting" | "connected">("connected");
  const [sessionOpen, setSessionOpen] = useState(false);
  const [panelStack, setPanelStack] = useState<MenuView[]>([]);
  const [rightTab, setRightTab] = useState<"onboard" | "menu">("onboard");
  const [menuStack, setMenuStack] = useState<MenuView[]>(["menu"]);
  const [filter, setFilter] = useState("open");

  const choices = ["Top under nav", "Bottom bar"];
  const recIdx = recommendedChoiceIndex(choices);
  const panelView = panelStack[panelStack.length - 1];
  const menuView = menuStack[menuStack.length - 1];
  const os = detectOS();
  const cmd = installCommand(os);

  const pillCls = pillState === "connected" ? " on" : pillState === "pending" ? " pending" : "";
  const pillText = pillState === "connected" ? "Connected" : pillState === "pending" ? "Opening link…" : "Copy link";

  return (
    <div class="fm-page demo-shell" data-appearance={dark ? "dark" : "light"}>
      <div class="demo-wrap">
        <header class="demo-top">
          <div class="brand-mark">
            <BrandMark />
            <span>Fastmark · Path A Preview</span>
          </div>
          <div class="row">
            <div class="seg" role="radiogroup" aria-label="Session state">
              <button class="btn" aria-pressed={pillState === "pending"} onClick={() => setPillState("pending")}>
                Pending
              </button>
              <button class="btn" aria-pressed={pillState === "waiting"} onClick={() => setPillState("waiting")}>
                Copy link
              </button>
              <button class="btn" aria-pressed={pillState === "connected"} onClick={() => setPillState("connected")}>
                Connected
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
          {/* Column 1: On-page overlay (minimal 4-tool pill + pins + editor) */}
          <div class="demo-col">
            <div class="demo-label">
              On-Page Floating Pill <span class="demo-tag">click Draw to see draw icons</span>
            </div>
            {activeMode === "draw" ? (
              <div class="toolbar surface demo-inline" role="toolbar" aria-label="Drawing tools">
                <button class="btn icon" aria-pressed="true" title="Pen (F)">
                  <Icon d="M15.5 4.5l4 4L8 20H4v-4zM13 7l4 4" size={16} />
                </button>
                <button class="btn icon" title="Box (R)">
                  <Icon d="M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" size={16} />
                </button>
                <button class="btn icon" title="Arrow (A)">
                  <Icon d="M5 19L19 5M11 5h8v8" size={16} />
                </button>
                <span class="sep" />
                <button class="btn icon" title="Undo (Z)">
                  <Icon d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" size={16} />
                </button>
                <button class="btn primary" title="Add comment (Enter)">
                  <Icon d="M20 6L9 17l-5-5" size={15} />
                </button>
                <button class="btn icon" title="Exit draw (Esc)" onClick={() => setActiveMode("comment")}>
                  <Icon d="M6 6l12 12M18 6L6 18" size={16} />
                </button>
              </div>
            ) : (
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
                <span class="sep" />
                <button class="btn primary" title="Send drafts (S)">
                  Send 1
                </button>
              </div>
            )}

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

          {/* Column 2: Native Side Panel with built-in Viewport Bar & Pending Pill */}
          <div class="demo-col">
            <div class="demo-label">
              Native Side Panel <span class="demo-tag">built-in viewport bar</span>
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
                          <button class={`btn session-pill${pillCls}`} onClick={() => setSessionOpen((o) => !o)}>
                            <span class="dot" />
                            <span>{pillText}</span>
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
                              {pillState === "pending" ? (
                                <div class="muted small">Opening the temporary link…</div>
                              ) : (
                                <>
                                  <div class="prompt">Connect to my Fastmark review session: https://example.trycloudflare.com/s/demo/</div>
                                  <div class="row">
                                    <button class="btn primary">Copy agent prompt</button>
                                    <span class="small muted">{pillState === "connected" ? "Agent connected" : "Waiting for agent"}</span>
                                  </div>
                                </>
                              )}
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

                {!panelView && (
                  <div class="vp-bar" role="toolbar" aria-label="Viewport">
                    <div class="vp-group">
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
                    </div>
                    <div class="vp-group" style={{ gap: "6px" }}>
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
                  </div>
                )}

                <div class="panel-body">
                  {panelView ? (
                    <MenuBody view={panelView} go={(v) => setPanelStack((s) => [...s, v])} dark={dark} setDark={setDark} />
                  ) : (
                    <>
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
                              <span class="tl-pin">1</span>
                              <span class="tl-stem" />
                            </div>
                            <div class="tl-content">
                              <div class="tl-top">
                                <span class="tl-loc">#1 · pick</span>
                                <button class="tl-del" aria-label="Delete mark" title="Delete mark">
                                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                                    <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />
                                  </svg>
                                </button>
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
                              <span class="tl-pin">2</span>
                            </div>
                            <div class="tl-content">
                              <div class="tl-top">
                                <span class="tl-loc">#2 · comment</span>
                                <span class="row" style={{ gap: "4px", flexWrap: "nowrap" }}>
                                  <span class="status-pill">
                                    <span class="dot" /> Working
                                  </span>
                                  <button class="tl-del" aria-label="Delete mark" title="Delete mark">
                                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                                      <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />
                                    </svg>
                                  </button>
                                </span>
                              </div>
                              <div class="tl-text">Invoice table overflows horizontally at 375px.</div>
                            </div>
                          </div>
                        </div>

                        <div class="thread-item tone-resolved">
                          <div class="tl-row">
                            <div class="tl-gutter">
                              <span class="tl-pin">3</span>
                              <span class="tl-stem" />
                            </div>
                            <div class="tl-content">
                              <div class="tl-top">
                                <span class="tl-loc">#3 · text</span>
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
          </div>

          {/* Column 3: Full-Window Onboarding / Fastmark Menu */}
          <div class="demo-col">
            <div class="demo-label">
              First-Install Onboarding &amp; Menu
            </div>
            <div class="seg" role="tablist">
              <button class="btn" aria-pressed={rightTab === "onboard"} onClick={() => setRightTab("onboard")}>
                Bridge Missing / Intro
              </button>
              <button class="btn" aria-pressed={rightTab === "menu"} onClick={() => setRightTab("menu")}>
                Fastmark Menu
              </button>
            </div>
            <div class="panel-frame">
              <div class="fm-page" data-appearance={dark ? "dark" : "light"}>
                {rightTab === "onboard" ? (
                  <div class="onboard">
                    <div class="onboard-head">
                      <BrandMark size={28} />
                      <h1>Install the Fastmark app</h1>
                      <p>Fastmark pairs this extension with a tiny local Rust bridge (~2.7 MB) to hand structured feedback to your coding agent.</p>
                    </div>
                    <div class="onboard-steps">
                      <div class="onboard-step">
                        <span class="onboard-num">1</span>
                        <div>
                          <strong>Mark up any page</strong> — comment, pick DOM elements, draw, or edit text inline at any width.
                        </div>
                      </div>
                      <div class="onboard-step">
                        <span class="onboard-num">2</span>
                        <div>
                          <strong>Share one temporary link</strong> — paste into OpenCode, Claude Code, Codex, Cursor, or any CLI agent.
                        </div>
                      </div>
                      <div class="onboard-step">
                        <span class="onboard-num">3</span>
                        <div>
                          <strong>Watch fixes land live</strong> — answer agent questions inline, then accept or reopen.
                        </div>
                      </div>
                    </div>
                    <div class="onboard-action">
                      <div class="small muted">Run in {os === "windows" ? "PowerShell" : "your terminal"}:</div>
                      <div class="prompt">{cmd}</div>
                      <div class="row between">
                        <button class="btn primary">Copy command</button>
                        <span class="onboard-wait">
                          <span class="dot" /> Waiting for bridge…
                        </span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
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
                    <div class="panel-body">
                      <MenuBody view={menuView} go={(v) => setMenuStack((s) => [...s, v])} dark={dark} setDark={setDark} />
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

render(<Showcase />, document.getElementById("root")!);
