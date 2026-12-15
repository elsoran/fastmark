// Extension pages (panel, welcome, permit): Anomaly-style flat architectural layout.
export const pageCSS = /* css */ `
html, body { margin: 0; min-height: 100%; background: var(--bg-base); }
body { font: 400 13px/1.45 var(--font-sans); color: var(--text); }

.fm-page {
  min-height: 100vh;
  box-sizing: border-box;
  padding: 12px;
  background: var(--bg-base);
  color: var(--text);
  display: flex;
  flex-direction: column;
  gap: 10px;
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
  font-size: 12px;
  color: var(--muted);
}
.seg .btn:hover { color: var(--text); background: transparent; }
.seg .btn[aria-pressed="true"] {
  background: var(--bg-layer-2);
  color: var(--text);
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

.list { display: flex; flex-direction: column; gap: 6px; }

.item {
  cursor: pointer;
  transition: background var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
}
.item:hover {
  background: var(--bg-layer-2);
  box-shadow: inset 0 0 0 0.5px var(--border);
}
.item .status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
  font-size: 11.5px;
  color: var(--tone-ink, var(--muted));
}
.item .comment { font-size: 13px; color: var(--text); line-height: 1.45; }

.thread { display: flex; flex-direction: column; gap: 6px; }
.msg {
  padding: 7px 9px;
  border-radius: var(--r-md);
  background: var(--bg-deep);
  border: 0.5px solid var(--border-muted);
  font-size: 12.5px;
}
.msg.agent {
  background: color-mix(in srgb, var(--st-needs-sig) 8%, var(--bg-layer-1));
  border-color: color-mix(in srgb, var(--st-needs-sig) 22%, var(--bg-layer-1));
}
.msg .who { font-size: 11px; font-weight: 500; color: var(--muted); margin-bottom: 2px; }
.msg.agent .who { color: var(--st-needs-ink); }

.resolution {
  padding: 8px 10px;
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--st-resolved-sig) 8%, var(--bg-layer-1));
  border: 0.5px solid color-mix(in srgb, var(--st-resolved-sig) 22%, var(--bg-layer-1));
  color: var(--st-resolved-ink);
  font-size: 12.5px;
}

code {
  font: 400 12px/1.4 var(--font-mono);
  padding: 1px 4px;
  border-radius: var(--r-xs);
  background: var(--bg-layer-2);
}

/* Header & session indicator */
.panel-head {
  position: relative;
  z-index: 2;
  padding-bottom: 8px;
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

.session-ind { display: inline-flex; }
.ind-btn {
  position: relative;
  min-width: 26px;
  min-height: 26px;
  padding: 0 7px;
  border-radius: var(--r-md);
  background: var(--bg-layer-1);
  box-shadow: inset 0 0 0 0.5px var(--border);
}
.ind-btn .dot {
  width: 7px;
  height: 7px;
  background: var(--faint);
}
.ind-btn.on .dot {
  background: var(--st-resolved-sig);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--st-resolved-sig) 20%, transparent);
}
.ind-btn .badge {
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
  left: 0;
  right: 0;
  top: 100%;
  padding-top: 6px;
}
.session-pop > .card {
  background: var(--bg-layer-1);
  box-shadow: var(--elev-overlay);
}
.session-ind:hover .session-pop, .session-ind[data-open] .session-pop { display: block; }

.menu-btn { min-width: 28px; padding: 0 6px; color: var(--muted); }
.menu-btn:hover { color: var(--text); }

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
.editor .hint { margin-right: auto; font-size: 11px; }

.shortcuts { display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; margin: 0; padding: 8px 0; align-items: center; }
.shortcuts dt, .shortcuts dd { margin: 0; }
.shortcuts dd { color: var(--muted); }

.keymap { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 12px; padding: 8px 0; }
.keymap .opt { border: none; padding: 2px 0; justify-content: flex-start; }
.field.key { width: 32px; padding: 4px; text-align: center; font-family: var(--font-mono); font-size: 12px; }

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
