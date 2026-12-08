export const overlayCSS = /* css */ `
.stage {
  position: fixed; inset: 0; width: 100vw; height: 100vh; max-width: none; max-height: none;
  margin: 0; padding: 0; border: 0; background: transparent; overflow: visible;
  pointer-events: none; color: inherit;
}
.stage:popover-open { display: block; }
.stage[data-hidden] .pins, .stage[data-hidden] .markup { display: none; }

.capture { position: fixed; inset: 0; pointer-events: auto; cursor: crosshair; }

.toolbar {
  position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%);
  display: flex; align-items: center; gap: 4px; padding: 5px 6px;
  border-radius: 999px; pointer-events: auto; white-space: nowrap;
}
.toolbar .sep { width: 1px; align-self: stretch; margin: 4px 4px; background: var(--edge); }
.toolbar .btn { border-radius: 999px; min-width: 30px; }
.toolbar .btn.icon { padding: 0; width: 32px; justify-content: center; }
.toolbar .btn.icon svg { display: block; }
.toolbar .label { padding: 0 6px; color: var(--muted); font-variant-numeric: tabular-nums; }
.status-dot { background: var(--muted); }

.pins { position: fixed; inset: 0; }
.pin {
  position: fixed; width: 22px; height: 22px; margin: -11px 0 0 -11px;
  border-radius: 50%; border: 2px solid #fff; box-sizing: border-box;
  background: radial-gradient(circle at 35% 30%, rgba(255,255,255,0.75) 0 2px, transparent 3px), var(--tone);
  box-shadow: 0 2px 6px rgba(0,0,0,0.3);
  color: #fff; font: 600 11px/18px var(--font); text-align: center; text-shadow: 0 1px 1px rgba(0,0,0,0.35);
  pointer-events: auto; cursor: pointer; transition: transform var(--dur) var(--ease);
}
.pin:hover { transform: scale(1.12); }
.pin .q {
  position: absolute; top: -8px; right: -8px; width: 14px; height: 14px; border-radius: 50%;
  background: var(--needs); border: 1.5px solid #fff; font: 700 9px/11px var(--font);
}
.pin.draft { opacity: 0.85; border-style: dashed; }

.popover {
  position: fixed; width: 320px; max-width: calc(100vw - 24px); padding: 12px;
  border-radius: 14px; pointer-events: auto; display: flex; flex-direction: column; gap: 8px;
  animation: gm-pop var(--dur) var(--ease);
}
@keyframes gm-pop { from { opacity: 0; transform: scale(0.98); } to { opacity: 1; transform: none; } }
.popover .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.popover .row.end { justify-content: flex-end; }
.editor .editor-title { font-weight: 600; }
.editor .hint { margin-right: auto; font-size: 11px; }
.editor textarea.note { min-height: 34px; }
.chip { min-height: 22px; padding: 0 8px; font-size: 12px; border-radius: 999px; }
.meta { color: var(--muted); font-size: 12px; }
.thread { display: flex; flex-direction: column; gap: 6px; max-height: 220px; overflow: auto; }
.msg { padding: 6px 8px; border-radius: 10px; background: rgba(127,127,127,0.12); }
.msg.agent { border-left: 3px solid var(--needs); }
.msg .who { font-size: 11px; color: var(--muted); margin-bottom: 2px; }
.resolution { padding: 8px; border-radius: 10px; background: color-mix(in srgb, var(--resolved) 14%, transparent); }
.badge { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; }
.badge .dot { background: var(--tone); }

.toast {
  position: fixed; left: 50%; bottom: 68px; transform: translateX(-50%);
  padding: 8px 14px; border-radius: 999px; pointer-events: none;
  animation: gm-pop var(--dur) var(--ease);
}

.help {
  position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: 420px; max-width: calc(100vw - 24px); padding: 16px 18px; border-radius: 14px; pointer-events: auto;
}
.help h2 { margin: 0 0 8px; font-size: 15px; }
.help dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 0; }
.help dt { font-weight: 600; } .help dd { margin: 0; }

.ask {
  position: fixed; left: 50%; top: 14px; transform: translateX(-50%);
  display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 14px; border-radius: 999px; pointer-events: auto;
}
.vp-handle {
  position: fixed; top: 0; bottom: 0; width: 7px; pointer-events: auto; cursor: ew-resize;
  background: linear-gradient(to right, transparent 2px, var(--accent-25) 2px 5px, transparent 5px);
  opacity: 0; transition: opacity var(--dur) var(--ease);
}
.vp-handle:hover, .vp-handle:active { opacity: 1; }
.device-bar {
  position: fixed; left: 50%; top: 10px; transform: translateX(-50%);
  display: flex; align-items: center; gap: 4px; padding: 5px 6px; max-width: calc(100vw - 16px);
  border-radius: 999px; pointer-events: auto; white-space: nowrap; overflow-x: auto;
}
.device-bar .btn { border-radius: 999px; }
.device-bar .btn.icon { padding: 0; width: 32px; justify-content: center; }
.device-bar .btn.icon svg { display: block; }
.device-bar .sep { width: 1px; align-self: stretch; margin: 4px 4px; background: var(--edge); flex: none; }
.device-bar input[type=number] { width: 64px; padding: 4px 6px; text-align: center; -moz-appearance: textfield; }
.device-bar input[type=number]::-webkit-inner-spin-button { display: none; }
.device-bar .meta { color: var(--muted); font-variant-numeric: tabular-nums; }
.hover-box.extra { border-style: dashed; }
.draw-live, .drawing { position: fixed; inset: 0; pointer-events: none; overflow: visible; }
.draw-live.active { pointer-events: auto; cursor: crosshair; touch-action: none; }
.drawing { opacity: 0.55; }
.ink, .ink * { vector-effect: non-scaling-stroke; }
.ink { fill: none; stroke: var(--accent); stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
.ink line, .ink polyline { fill: none; }
.draw-hint {
  position: fixed; left: 50%; top: 14px; transform: translateX(-50%);
  display: flex; align-items: center; gap: 6px; padding: 5px 8px; border-radius: 999px; pointer-events: auto;
}
.hover-box { position: fixed; border: 2px solid var(--accent); background: var(--accent-25); pointer-events: none; border-radius: 2px; }
.hover-label { position: fixed; padding: 2px 6px; border-radius: 6px; background: var(--accent); color: #fff; font: 11px/16px var(--font); pointer-events: none; white-space: nowrap; }
`;
