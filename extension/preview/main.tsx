// Local UI showcase: renders every Fastmark surface side by side with a
// live Dark / Light toggle for instant visual iteration (npm run preview:ui).
import { render } from "preact";
import { useState } from "preact/hooks";
import { themeCSS } from "../src/ui/theme.css";
import { pageCSS } from "../src/ui/page.css";
import { overlayCSS } from "../src/content/overlay.css";

const style = document.createElement("style");
style.textContent =
  themeCSS +
  pageCSS +
  overlayCSS +
  `
  .demo-shell { min-height: 100vh; padding: 28px; display: flex; flex-direction: column; gap: 24px; background: var(--bg-base); color: var(--text); }
  .demo-top { display: flex; justify-content: space-between; align-items: center; max-width: 1120px; width: 100%; margin: 0 auto; }
  .demo-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 20px; max-width: 1120px; width: 100%; margin: 0 auto; align-items: start; }
  .demo-col { display: flex; flex-direction: column; gap: 14px; }
  .demo-label { font: 500 11px/1 var(--font-mono); text-transform: uppercase; letter-spacing: 0.06em; color: var(--faint); }
  .demo-inline { position: static !important; transform: none !important; left: auto !important; top: auto !important; bottom: auto !important; }
  .demo-pins { display: flex; gap: 14px; align-items: center; padding: 12px 14px; }
  .demo-pins .pin { position: relative !important; margin: 0 !important; transform: none !important; }
`;
document.head.append(style);

function Showcase() {
  const [dark, setDark] = useState(true);
  const [activeMode, setActiveMode] = useState("comment");
  const [sendMode, setSendMode] = useState<"batch" | "live">("batch");

  return (
    <div class="fm-page demo-shell" data-appearance={dark ? "dark" : "light"}>
      <header class="demo-top">
        <div class="brand-mark">
          <svg viewBox="0 0 20 20" width="18" height="18">
            <rect x="0.5" y="0.5" width="19" height="19" rx="4" fill="#161616" stroke="currentColor" stroke-opacity="0.24" />
            <path d="M5.5 5h9v2.4H8.2v2.1h4.6v2.2H8.2V15H5.5V5z" fill="#f5f5f5" />
            <rect x="11.8" y="12.2" width="2.8" height="2.8" rx="0.5" fill="#5181c7" />
          </svg>
          <span>Fastmark · UI Sandbox</span>
        </div>
        <div class="seg" role="radiogroup" aria-label="Appearance">
          <button class="btn" aria-pressed={dark} onClick={() => setDark(true)}>
            Dark
          </button>
          <button class="btn" aria-pressed={!dark} onClick={() => setDark(false)}>
            Light
          </button>
        </div>
      </header>

      <div class="demo-grid">
        <div class="demo-col">
          <div class="demo-label">Overlay Toolbar &amp; Status Pins</div>
          <div class="toolbar surface demo-inline" role="toolbar">
            {[
              ["comment", "Comment", "C", "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"],
              ["pick", "Pick", "P", "M4 4l6.5 16 2.3-6.7L19.5 11zM13 13l6 6"],
              ["draw", "Draw", "D", "M15.5 4.5l4 4L8 20H4v-4zM13 7l4 4"],
              ["text", "Text", "T", "M5 6V4h14v2M12 4v16M9 20h6"],
            ].map(([id, label, key, d]) => (
              <button key={id} class="btn icon" aria-pressed={activeMode === id} title={`${label} (${key})`} onClick={() => setActiveMode(id)}>
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d={d} />
                </svg>
              </button>
            ))}
            <span class="sep" />
            <button class="btn icon" title="Viewport (W)">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <rect x="2.5" y="4.5" width="14" height="10.5" rx="1.5" />
                <path d="M6.5 19h6M9.5 15v4M18 9h3v10h-3z" />
              </svg>
            </button>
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

          <div class="demo-label">Unified Editor</div>
          <div class="popover surface editor demo-inline">
            <div class="editor-title">Pick · button[data-testid="save"]</div>
            <textarea class="field" rows={2} value="Tighten horizontal padding to 12px and align with the secondary button." />
            <div class="row end">
              <span class="hint">Shift+↵ new line</span>
              <button class="btn">
                Cancel <kbd>Esc</kbd>
              </button>
              <button class="btn primary">
                Save <kbd>↵</kbd>
              </button>
            </div>
          </div>

          <div class="demo-label">Viewport Device Bar</div>
          <div class="device-bar surface demo-inline">
            <button class="btn" aria-pressed="true">
              Mobile
            </button>
            <button class="btn">Tablet</button>
            <button class="btn">Desktop</button>
            <span class="sep" />
            <input class="field" type="number" value="375" />
            <span class="meta">×</span>
            <input class="field" type="number" value="667" />
          </div>
        </div>

        <div class="demo-col">
          <div class="demo-label">Panel &amp; Thread Cards</div>
          <div class="card" style={{ gap: "12px" }}>
            <div class="panel-head">
              <div class="row between">
                <span class="brand-mark">
                  <svg viewBox="0 0 20 20" width="16" height="16">
                    <rect x="0.5" y="0.5" width="19" height="19" rx="4" fill="#161616" stroke="currentColor" stroke-opacity="0.22" />
                    <path d="M5.5 5h9v2.4H8.2v2.1h4.6v2.2H8.2V15H5.5V5z" fill="#f5f5f5" />
                    <rect x="11.8" y="12.2" width="2.8" height="2.8" rx="0.5" fill="#5181c7" />
                  </svg>
                  Fastmark
                </span>
                <span class="row">
                  <button class="btn ind-btn on" title="Agent connected">
                    <span class="dot" />
                  </button>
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
            </div>

            <div class="card item tone-needs">
              <div class="row between small">
                <span class="status-pill">
                  <span class="dot" /> Needs your answer
                </span>
                <span class="muted">pick · /settings</span>
              </div>
              <div class="comment">Make the header action bar stay sticky on mobile widths.</div>
              <div class="thread">
                <div class="msg agent">
                  <div class="who">Agent asks</div>
                  Should the sticky bar sit at the top under the nav or pinned to the bottom?
                  <div class="row" style={{ marginTop: "6px" }}>
                    <button class="btn chip">Top under nav</button>
                    <button class="btn chip">Bottom bar</button>
                  </div>
                </div>
              </div>
            </div>

            <div class="card item tone-claimed">
              <div class="row between small">
                <span class="status-pill">
                  <span class="dot" /> Agent working
                </span>
                <span class="muted">comment · /billing</span>
              </div>
              <div class="comment">Invoice table overflows horizontally at 375px.</div>
            </div>

            <div class="card item tone-resolved">
              <div class="row between small">
                <span class="status-pill">
                  <span class="dot" /> Resolved
                </span>
                <span class="muted">text · /pricing</span>
              </div>
              <div class="comment">Update CTA label to "Start free trial".</div>
              <div class="resolution">Updated PricingCard.tsx CTA label and verified layout at 375px and 1280px.</div>
              <div class="row">
                <button class="btn primary">Accept</button>
                <button class="btn subtle">Reopen</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

render(<Showcase />, document.getElementById("root")!);
