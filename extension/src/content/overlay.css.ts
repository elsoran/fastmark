// Overlay layout styles inside the closed shadow root: Anomaly architectural chrome.
export const overlayCSS = /* css */ `
.stage {
  position: fixed;
  inset: 0;
  margin: 0;
  padding: 0;
  border: 0;
  width: 100vw;
  height: 100vh;
  max-width: none;
  max-height: none;
  background: transparent;
  overflow: visible;
  pointer-events: none;
}
.stage[data-hidden] .markup { display: none; }

/* Sculpted floating command toolbar */
.toolbar {
  position: fixed;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: var(--r-xl);
  background: var(--bg-layer-1);
  box-shadow: var(--elev-overlay);
  pointer-events: auto;
  white-space: nowrap;
}
.toolbar .btn {
  border-radius: var(--r-md);
  min-height: 30px;
}
.toolbar .btn.icon {
  padding: 0;
  width: 32px;
  height: 30px;
  justify-content: center;
}
.toolbar .btn.icon svg { display: block; }
.toolbar .sep {
  width: 1px;
  height: 16px;
  margin: 0 3px;
  background: var(--border);
  flex: none;
}

.capture { position: fixed; inset: 0; pointer-events: auto; cursor: crosshair; }
.pins { position: fixed; inset: 0; }

/* Crisp GPU-composited numbered pin */
.pin {
  position: fixed;
  left: 0;
  top: 0;
  width: 22px;
  height: 22px;
  margin: -11px 0 0 -11px;
  border-radius: 7px;
  border: 1.5px solid var(--bg-base);
  box-sizing: border-box;
  background: var(--tone-sig, var(--accent));
  box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.25), 0 3px 8px rgba(0, 0, 0, 0.28);
  color: #ffffff;
  font: 600 11px/19px var(--font-mono);
  text-align: center;
  pointer-events: auto;
  cursor: pointer;
  will-change: transform;
  transition: filter var(--dur) var(--ease);
}
.pin:hover { filter: brightness(1.1); }
.pin .q {
  position: absolute;
  top: -7px;
  right: -7px;
  width: 14px;
  height: 14px;
  border-radius: 4px;
  background: var(--st-needs-sig);
  border: 1.5px solid var(--bg-base);
  color: #ffffff;
  font: 700 9px/11px var(--font-mono);
}
.pin.draft {
  background: #ffffff;
  color: #161616;
  border-color: rgba(0, 0, 0, 0.22);
}

/* Precision popover / editor dialog */
.popover {
  position: fixed;
  width: 328px;
  max-width: calc(100vw - 24px);
  padding: 12px;
  border-radius: var(--r-xl);
  background: var(--bg-layer-1);
  box-shadow: var(--elev-overlay);
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  animation: fm-pop var(--dur) var(--ease);
}
@keyframes fm-pop {
  from { opacity: 0; transform: translateY(3px) scale(0.985); }
  to { opacity: 1; transform: none; }
}
.popover .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.popover .row.end { justify-content: flex-end; }
.editor .editor-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  letter-spacing: -0.01em;
}
.editor textarea.note { min-height: 34px; }

.meta { color: var(--muted); font-size: 12px; }

/* Connected timeline thread inside on-page ItemCard */
.tl { display: flex; flex-direction: column; max-height: 240px; overflow: auto; }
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
.tl-row:last-child .tl-content { padding-bottom: 2px; }
.tl-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11.5px; }
.tl-name { font-weight: 600; color: var(--text); }
.tl-name.needs { color: var(--st-needs-ink); }
.tl-name.ok { color: var(--st-resolved-ink); }
.tl-text { font-size: 12.5px; line-height: 1.45; color: var(--muted); word-break: break-word; }
.tl-row:first-child .tl-text { color: var(--text); font-size: 13px; }
.tl-actions { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 4px; }

.toast {
  position: fixed;
  left: 50%;
  bottom: 64px;
  transform: translateX(-50%);
  padding: 7px 12px;
  border-radius: var(--r-md);
  background: var(--bg-inverse);
  color: var(--text-inverse);
  box-shadow: var(--elev-float);
  font: 500 12.5px/1.3 var(--font-sans);
  pointer-events: none;
  animation: fm-pop var(--dur) var(--ease);
}

.help {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 420px;
  max-width: calc(100vw - 24px);
  padding: 16px 18px;
  border-radius: var(--r-xl);
  background: var(--bg-layer-1);
  box-shadow: var(--elev-overlay);
  pointer-events: auto;
}
.help h2 { margin: 0 0 10px; font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
.help dl { display: grid; grid-template-columns: auto 1fr; gap: 6px 14px; margin: 0; align-items: center; }
.help dt { font: 500 12px/1 var(--font-mono); }
.help dd { margin: 0; color: var(--muted); font-size: 12.5px; }

.ask {
  position: fixed;
  left: 50%;
  top: 56px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px 6px 12px;
  border-radius: var(--r-lg);
  background: var(--bg-layer-1);
  box-shadow: var(--elev-overlay);
  pointer-events: auto;
  font-size: 12.5px;
}

.vp-handle {
  position: fixed;
  top: 0;
  bottom: 0;
  width: 7px;
  pointer-events: auto;
  cursor: ew-resize;
  background: linear-gradient(to right, transparent 2px, color-mix(in srgb, var(--accent) 45%, transparent) 2px 5px, transparent 5px);
  opacity: 0;
  transition: opacity var(--dur) var(--ease);
}
.vp-handle:hover, .vp-handle:active { opacity: 1; }

/* Compact always-on viewport device bar (icon presets + custom width) */
.device-bar {
  position: fixed;
  left: 50%;
  top: 12px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  width: fit-content;
  max-width: calc(100vw - 16px);
  border-radius: var(--r-lg);
  background: var(--bg-layer-1);
  box-shadow: var(--elev-overlay);
  pointer-events: auto;
  white-space: nowrap;
}
.device-bar .btn { border-radius: var(--r-sm); min-height: 26px; font-size: 12px; }
.device-bar .btn.icon { padding: 0; width: 28px; height: 26px; justify-content: center; }
.device-bar .btn.icon svg { display: block; }
.device-bar .sep { width: 1px; height: 14px; margin: 0 3px; background: var(--border); flex: none; }
.device-bar .vp-w {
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
.device-bar .vp-w:focus-within { border-color: var(--accent-focus); box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--accent-focus) 25%, transparent); }
.device-bar .vp-w input[type=number] {
  all: unset;
  width: 42px;
  text-align: right;
  font: 500 12px/1 var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text);
  -moz-appearance: textfield;
}
.device-bar .vp-w input[type=number]::-webkit-inner-spin-button,
.device-bar .vp-w input[type=number]::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
.device-bar .vp-w span { font: 400 11px/1 var(--font-mono); color: var(--faint); }
.device-bar .meta { color: var(--muted); font-variant-numeric: tabular-nums; font-family: var(--font-mono); font-size: 11px; padding: 0 4px; }

.hover-box {
  position: fixed;
  border: 1.5px solid var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  pointer-events: none;
  border-radius: 3px;
}
.hover-box.extra { border-style: dashed; }
.hover-label {
  position: fixed;
  padding: 2px 6px;
  border-radius: var(--r-xs);
  background: var(--bg-inverse);
  color: var(--text-inverse);
  font: 500 11px/15px var(--font-mono);
  box-shadow: var(--elev-btn);
  pointer-events: none;
  white-space: nowrap;
}

.draw-live, .drawing { position: fixed; inset: 0; pointer-events: none; overflow: visible; }
.draw-live.active { pointer-events: auto; cursor: crosshair; touch-action: none; }
.drawing { opacity: 0.65; }
.ink, .ink * { vector-effect: non-scaling-stroke; }
.ink { fill: none; stroke: var(--accent); stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; }
.ink line, .ink polyline { fill: none; }

.draw-hint {
  position: fixed;
  left: 50%;
  top: 56px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border-radius: var(--r-xl);
  background: var(--bg-layer-1);
  box-shadow: var(--elev-overlay);
  pointer-events: auto;
}
`;
