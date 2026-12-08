// Extension pages (panel, welcome): accent gradient backdrop + glass cards.
export const pageCSS = /* css */ `
html, body { margin: 0; min-height: 100%; }
body { font: 13px/1.4 system-ui, -apple-system, "Segoe UI Variable", "Segoe UI", sans-serif; }
.gm-page {
  min-height: 100vh; box-sizing: border-box; padding: 12px; color: var(--text);
  background:
    radial-gradient(120% 80% at 0% 0%, color-mix(in srgb, var(--accent) 55%, #fff) 0%, transparent 60%),
    radial-gradient(120% 80% at 100% 100%, color-mix(in srgb, var(--accent) 35%, #9fd3ff) 0%, transparent 60%),
    color-mix(in srgb, var(--accent) 12%, #eef3fa);
  background-size: 200% 200%;
  animation: gm-drift 24s ease-in-out infinite alternate;
  display: flex; flex-direction: column; gap: 10px;
}
.gm-page[data-appearance="dark"] {
  background:
    radial-gradient(120% 80% at 0% 0%, color-mix(in srgb, var(--accent) 45%, #000) 0%, transparent 60%),
    radial-gradient(120% 80% at 100% 100%, color-mix(in srgb, var(--accent) 30%, #102030) 0%, transparent 60%),
    #11141a;
  background-size: 200% 200%;
}
@keyframes gm-drift { from { background-position: 0% 0%; } to { background-position: 100% 100%; } }
@media (prefers-reduced-motion: reduce) { .gm-page { animation: none; } }
.card { border-radius: 14px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.card h2 { margin: 0; font-size: 14px; }
.row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.row.between { justify-content: space-between; }
.seg { display: inline-flex; border-radius: 999px; padding: 2px; gap: 2px; background: rgba(127,127,127,0.15); }
.seg .btn { border-radius: 999px; min-height: 24px; }
.muted { color: var(--muted); }
.small { font-size: 12px; }
.prompt { font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; padding: 8px; border-radius: 10px; background: rgba(127,127,127,0.12); }
.list { display: flex; flex-direction: column; gap: 8px; }
.item { cursor: pointer; }
.item .comment { font-size: 13px; }
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; background: var(--tone); }
.thread { display: flex; flex-direction: column; gap: 6px; }
.msg { padding: 6px 8px; border-radius: 10px; background: rgba(127,127,127,0.12); }
.msg.agent { border-left: 3px solid var(--needs); }
.resolution { padding: 8px; border-radius: 10px; background: color-mix(in srgb, var(--resolved) 14%, transparent); }
code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
details summary { cursor: pointer; }
.panel-head { position: relative; z-index: 2; }
.session-ind { display: inline-flex; }
.ind-btn { position: relative; min-width: 28px; justify-content: center; padding: 0 6px; }
.ind-btn .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--muted); box-shadow: 0 0 0 3px rgba(127,127,127,0.18); }
.ind-btn.on .dot { background: #2fbf71; box-shadow: 0 0 0 3px rgba(47,191,113,0.25); }
.ind-btn .badge { position: absolute; top: 3px; right: 3px; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
.session-pop { display: none; position: absolute; left: 0; right: 0; top: 100%; padding-top: 6px; }
.session-pop > .card { background: var(--surface-solid); box-shadow: 0 12px 32px rgba(0,0,0,0.28); }
.session-ind:hover .session-pop, .session-ind[data-open] .session-pop { display: block; }
.menu-btn { font-size: 16px; min-width: 32px; }
.menu-page { display: flex; flex-direction: column; border-radius: 14px; overflow: hidden; border: 1px solid var(--edge); }
.nav-row {
  all: unset; box-sizing: border-box; display: flex; justify-content: space-between; align-items: center; gap: 8px;
  padding: 11px 14px; cursor: pointer; color: var(--text); background: rgba(127,127,127,0.08);
}
.nav-row + .nav-row { border-top: 1px solid var(--edge); }
.nav-row:hover, .nav-row:focus-visible { background: rgba(127,127,127,0.18); }
.nav-row.danger { color: #e5484d; }
.card.page { display: flex; flex-direction: column; gap: 10px; }
.editor { display: flex; flex-direction: column; gap: 6px; width: 100%; }
.row.end { justify-content: flex-end; }
.editor .hint { margin-right: auto; }
label.opt { display: flex; gap: 8px; align-items: center; }
.shortcuts { display: grid; grid-template-columns: auto 1fr; gap: 4px 10px; margin: 0; }
.shortcuts dt, .shortcuts dd { margin: 0; }
.keymap { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 12px; }
.field.key { width: 34px; text-align: center; }
`;
