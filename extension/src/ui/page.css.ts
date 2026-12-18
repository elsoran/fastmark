// Extension pages (native Side Panel & welcome): Anomaly-style flat architectural layout.
export const pageCSS = /* css */ `
html, body { margin: 0; min-height: 100%; background: var(--bg-base); }
body { font: 400 13px/1.45 var(--font-sans); color: var(--text); }

.fm-page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--bg-base);
  color: var(--text);
  display: flex;
  flex-direction: column;
}
.panel-body {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1;
}

.card {
  border-radius: var(--r-lg);
  padding: 12px;
  background: var(--bg-layer-1);
  box-shadow: inset 0 0 0 0.5px var(--border-muted);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.card h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.row.between { justify-content: space-between; }
.row.end { justify-content: flex-end; }

/* Segmented control */
.seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  gap: 2px;
  border-radius: var(--r-md);
  background: var(--bg-deep);
  box-shadow: inset 0 0 0 0.5px var(--border);
}
.seg .btn {
  min-height: 22px;
  padding: 0 8px;
  border-radius: var(--r-sm);
  border-color: transparent;
  background: transparent;
  font-size: 12px;
  color: var(--muted);
}
.seg .btn:hover { color: var(--text); background: transparent; border-color: transparent; }
.seg .btn[aria-pressed="true"] {
  background: var(--bg-layer-2);
  color: var(--text);
  border-color: transparent;
  box-shadow: var(--elev-btn);
}

.muted { color: var(--muted); }
.faint { color: var(--faint); }
.small { font-size: 12px; }

/* Monospace command / agent prompt well */
.prompt {
  font: 400 12px/1.45 var(--font-mono);
  word-break: break-all;
  padding: 9px 10px;
  border-radius: var(--r-md);
  background: var(--bg-deep);
  border: 0.5px solid var(--border);
  color: var(--text);
}

/* Flush native Side Panel header */
.panel-head {
  position: relative;
  z-index: 3;
  padding: 9px 12px;
  background: var(--bg-layer-1);
  border-bottom: 0.5px solid var(--border-muted);
}
.brand-mark {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

/* Built-in 1-row compact Viewport Bar (immune to webpage emulation) */
.vp-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 12px;
  background: var(--bg-base);
  border-bottom: 0.5px solid var(--border-muted);
}
.vp-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.vp-bar .btn.icon {
  padding: 0;
  width: 28px;
  min-height: 26px;
  height: 26px;
  border-radius: var(--r-sm);
  color: var(--muted);
}
.vp-bar .btn.icon:hover { color: var(--text); }
.vp-bar .btn.icon[aria-pressed="true"] { color: var(--accent-ink); }
.vp-bar .btn.icon svg { display: block; }
.vp-bar .vp-w {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 7px;
  border-radius: var(--r-sm);
  background: var(--bg-deep);
  border: 0.5px solid var(--border);
  transition: border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
}
.vp-bar .vp-w:focus-within {
  border-color: var(--accent-focus);
  box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--accent-focus) 25%, transparent);
}
.vp-bar .vp-w input[type=number] {
  all: unset;
  width: 42px;
  text-align: right;
  font: 500 12px/1 var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text);
  -moz-appearance: textfield;
}
.vp-bar .vp-w input[type=number]::-webkit-inner-spin-button,
.vp-bar .vp-w input[type=number]::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
.vp-bar .vp-w span { font: 400 11px/1 var(--font-mono); color: var(--faint); }
.vp-scale {
  font: 500 11px/1 var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--faint);
}

/* Session status pill: pending / copy link / connected / ended */
.session-ind { display: inline-flex; }
.session-pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 26px;
  padding: 0 8px;
  border-radius: var(--r-md);
  background: var(--bg-layer-2);
  border: 0.5px solid var(--border);
  color: var(--text);
  font: 500 12px/1 var(--font-sans);
}
.session-pill .dot {
  width: 7px;
  height: 7px;
  background: var(--st-claimed-sig);
  box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--st-claimed-sig) 22%, transparent);
}
.session-pill.on .dot {
  background: var(--st-resolved-sig);
  box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--st-resolved-sig) 22%, transparent);
}
.session-pill.pending .dot {
  background: var(--accent);
  box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--accent) 22%, transparent);
  animation: fm-pulse 1.2s ease-in-out infinite;
}
.session-pill.pending { color: var(--muted); }
@keyframes fm-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.4; transform: scale(0.82); }
}
.session-pill .chev { color: var(--faint); margin-left: -1px; }
.session-pill .badge {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent);
}
.session-pop {
  display: none;
  position: absolute;
  left: 12px;
  right: 12px;
  top: calc(100% + 6px);
}
.session-pop > .card {
  background: var(--bg-layer-1);
  box-shadow: var(--elev-overlay);
}
.session-ind[data-open] .session-pop { display: block; }

.menu-btn { min-width: 28px; min-height: 26px; padding: 0 6px; color: var(--muted); background: transparent; border-color: transparent; }
.menu-btn:hover { color: var(--text); background: var(--hover); border-color: transparent; }

/* Editorial underline filter tabs */
.tabs {
  display: flex;
  align-items: center;
  gap: 14px;
  margin: -4px -12px -10px;
  padding: 0 14px;
  border-bottom: 0.5px solid var(--border-muted);
}
.tab {
  all: unset;
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 7px 0 9px;
  font: 500 12px/1 var(--font-sans);
  color: var(--muted);
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  transition: color var(--dur) var(--ease);
}
.tab:hover { color: var(--text); }
.tab[aria-pressed="true"] { color: var(--text); }
.tab[aria-pressed="true"]::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: -0.5px;
  height: 1.5px;
  background: var(--text);
  border-radius: 1px;
}
.tab-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  font: 600 10.5px/1 var(--font-mono);
  background: color-mix(in srgb, var(--st-needs-sig) 16%, var(--bg-layer-1));
  color: var(--st-needs-ink);
}

/* Option C: Connected Timeline thread list (hairline-divided, zero double cards) */
.list {
  display: flex;
  flex-direction: column;
  margin: 0 -12px;
}

.thread-item {
  padding: 13px 14px;
  border-bottom: 0.5px solid var(--border-muted);
  display: flex;
  flex-direction: column;
  gap: 4px;
  cursor: pointer;
  transition: background var(--dur) var(--ease);
}
.thread-item:hover { background: var(--bg-layer-1); }

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 500;
  font-size: 11px;
  color: var(--tone-ink, var(--muted));
  white-space: nowrap;
}

.tl-row { display: grid; grid-template-columns: 20px 1fr; gap: 9px; align-items: start; }
.tl-gutter { display: flex; flex-direction: column; align-items: center; align-self: stretch; }
.tl-avatar {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  font: 600 10px/1 var(--font-mono);
  display: grid;
  place-items: center;
  flex: none;
  background: var(--bg-layer-2);
  border: 0.5px solid var(--border);
  color: var(--muted);
}
.tl-pin {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  font: 600 10.5px/1 var(--font-mono);
  display: grid;
  place-items: center;
  flex: none;
  background: var(--tone-sig, var(--accent));
  color: #ffffff;
  border: 0.5px solid rgba(0, 0, 0, 0.16);
}
.tl-pin.draft {
  background: #ffffff;
  color: #161616;
  border: 1px solid rgba(0, 0, 0, 0.24);
}
.tl-del {
  all: unset;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: var(--r-sm);
  color: var(--faint);
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease);
}
.tl-del:hover { background: var(--hover); color: var(--st-danger-ink); }
.tl-del svg { display: block; }
.tl-avatar.agent-needs {
  background: color-mix(in srgb, var(--st-needs-sig) 14%, var(--bg-layer-1));
  border-color: color-mix(in srgb, var(--st-needs-sig) 35%, var(--bg-layer-1));
  color: var(--st-needs-ink);
}
.tl-avatar.agent-ok {
  background: color-mix(in srgb, var(--st-resolved-sig) 14%, var(--bg-layer-1));
  border-color: color-mix(in srgb, var(--st-resolved-sig) 35%, var(--bg-layer-1));
  color: var(--st-resolved-ink);
}
.tl-stem { width: 1px; flex: 1; min-height: 10px; margin-top: 4px; background: var(--border-muted); }
.tl-content { display: flex; flex-direction: column; gap: 4px; padding-bottom: 10px; min-width: 0; }
.tl-row:last-child .tl-content { padding-bottom: 0; }
.tl-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11.5px; }
.tl-name { font-weight: 600; color: var(--text); }
.tl-name.needs { color: var(--st-needs-ink); }
.tl-name.ok { color: var(--st-resolved-ink); }
.tl-loc { font: 400 11px/1 var(--font-mono); color: var(--faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tl-text { font-size: 12.5px; line-height: 1.45; color: var(--muted); word-break: break-word; }
.tl-row:first-child .tl-text { color: var(--text); font-size: 13px; }
.tl-actions { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 3px; }
.tl-reply {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tl-reply textarea.field {
  min-height: 32px;
  padding: 6px 9px;
  font-size: 12.5px;
  resize: none;
}

/* Full-window onboarding / needs-bridge screen */
.onboard {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 24px 18px;
  gap: 20px;
}
.onboard-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.onboard-head h1 {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.025em;
  color: var(--text);
}
.onboard-head p {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--muted);
}
.onboard-steps {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 0;
  border-top: 0.5px solid var(--border-muted);
  border-bottom: 0.5px solid var(--border-muted);
}
.onboard-step {
  display: grid;
  grid-template-columns: 20px 1fr;
  gap: 10px;
  align-items: start;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--muted);
}
.onboard-step strong { color: var(--text); font-weight: 500; }
.onboard-num {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--bg-layer-2);
  border: 0.5px solid var(--border);
  font: 600 10px/1 var(--font-mono);
  color: var(--muted);
  display: grid;
  place-items: center;
  margin-top: 1px;
}
.onboard-action {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.onboard-wait {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--muted);
}
.onboard-wait .dot {
  background: var(--accent);
  animation: fm-pulse 1.2s ease-in-out infinite;
}

code {
  font: 400 12px/1.4 var(--font-mono);
  padding: 1px 4px;
  border-radius: var(--r-xs);
  background: var(--bg-layer-2);
}

/* Anomaly divided navigation & settings rows */
.menu-page {
  display: flex;
  flex-direction: column;
  border-radius: var(--r-lg);
  overflow: hidden;
  background: var(--bg-layer-1);
  box-shadow: inset 0 0 0 0.5px var(--border-muted);
}
.nav-row {
  all: unset;
  box-sizing: border-box;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  cursor: pointer;
  color: var(--text);
  font-weight: 500;
  font-size: 13px;
  transition: background var(--dur) var(--ease);
}
.nav-row + .nav-row { border-top: 0.5px solid var(--border-muted); }
.nav-row:hover, .nav-row:focus-visible { background: var(--hover); }
.nav-row.danger { color: var(--st-danger-ink); }

.card.page { display: flex; flex-direction: column; gap: 0; padding: 2px 12px; }
.opt {
  display: flex;
  gap: 10px;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 0.5px solid var(--border-muted);
  font-size: 12.5px;
}
.opt:last-child { border-bottom: none; }
.opt.check { justify-content: flex-start; cursor: pointer; }
.opt input[type="checkbox"] {
  accent-color: var(--accent);
  width: 14px;
  height: 14px;
  margin: 0;
  cursor: pointer;
}

.editor { display: flex; flex-direction: column; gap: 6px; width: 100%; }

.shortcuts { display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; margin: 0; padding: 8px 0; align-items: center; }
.shortcuts dt, .shortcuts dd { margin: 0; }
.shortcuts dd { color: var(--muted); }

.notice {
  padding: 8px 10px;
  border-radius: var(--r-md);
  background: var(--accent-wash);
  border: 0.5px solid var(--accent-rim);
  color: var(--accent-ink);
  font-size: 12px;
}
.notice a { color: inherit; font-weight: 500; }
`;
