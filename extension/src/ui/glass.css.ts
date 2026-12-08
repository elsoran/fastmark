// Glass visual style (ARCHITECTURE.md: Visual style), shared by the overlay and extension pages.
export const glassCSS = /* css */ `
:host, .gm-page {
  --accent: #2f80ed;
  --accent-45: color-mix(in srgb, var(--accent) 45%, transparent);
  --accent-25: color-mix(in srgb, var(--accent) 25%, transparent);
  --claimed: #f2a516;
  --needs: #8b5cf6;
  --resolved: #22a55b;
  --font: system-ui, -apple-system, "Segoe UI Variable", "Segoe UI", sans-serif;
  --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
  --dur: 160ms;
  --surface: rgba(255, 255, 255, 0.55);
  --surface-solid: rgba(255, 255, 255, 0.94);
  --edge: rgba(255, 255, 255, 0.55);
  --text: #11151c;
  --muted: #4a5260;
  --sheen: linear-gradient(180deg, rgba(255,255,255,0.45), rgba(255,255,255,0) 55%);
  --tshadow: 0 1px 0 rgba(255,255,255,0.5);
  --blur: blur(18px) saturate(180%);
}
:host([data-appearance="dark"]), .gm-page[data-appearance="dark"] {
  --surface: rgba(24, 26, 30, 0.55);
  --surface-solid: rgba(24, 26, 30, 0.94);
  --edge: rgba(255, 255, 255, 0.14);
  --text: #f1f3f6;
  --muted: #b5bcc8;
  --sheen: linear-gradient(180deg, rgba(255,255,255,0.15), rgba(255,255,255,0) 55%);
  --tshadow: none;
}
/* Solid fallback: setting, reduced transparency, more contrast, or no backdrop-filter. */
:host([data-theme="solid"]), .gm-page[data-theme="solid"] { --surface: var(--surface-solid); --sheen: none; --blur: none; }
@media (prefers-reduced-transparency: reduce) { :host, .gm-page { --surface: var(--surface-solid) !important; --sheen: none !important; --blur: none !important; } }
@media (prefers-contrast: more) { :host, .gm-page { --surface: var(--surface-solid) !important; --sheen: none !important; --blur: none !important; } }
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) { :host, .gm-page { --surface: var(--surface-solid) !important; --sheen: none !important; } }
:host([data-blur-paused]) { --blur: none; }

.glass {
  position: relative;
  background: var(--surface);
  backdrop-filter: var(--blur);
  -webkit-backdrop-filter: var(--blur);
  border: 1px solid var(--edge);
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.6), 0 8px 32px rgba(0,0,0,0.18), 0 1px 2px rgba(0,0,0,0.12);
  color: var(--text);
  font: 13px/1.35 var(--font);
  text-shadow: var(--tshadow);
}
.glass::before {
  content: "";
  position: absolute; inset: 0;
  border-radius: inherit;
  background: var(--sheen);
  pointer-events: none;
}
.glass > * { position: relative; }

.btn {
  all: unset;
  box-sizing: border-box;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  min-height: 28px; padding: 0 10px;
  border-radius: 10px;
  border: 1px solid transparent;
  background: rgba(255,255,255,0.12);
  color: var(--text);
  font: 13px/1 var(--font);
  cursor: pointer;
  transition: box-shadow var(--dur) var(--ease), background var(--dur) var(--ease);
}
.btn:hover { box-shadow: 0 0 8px var(--accent-25); }
.btn:active { background: rgba(0,0,0,0.08); }
.btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.btn[aria-pressed="true"], .btn.lit {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
  border-color: color-mix(in srgb, var(--accent) 55%, transparent);
  box-shadow: 0 0 12px var(--accent-45);
}
.btn.primary { background: var(--accent); color: #fff; text-shadow: none; }
.btn[disabled] { opacity: 0.5; cursor: default; }
kbd { font: 11px/1 var(--font); opacity: 0.7; }

input.field, textarea.field, select.field {
  box-sizing: border-box;
  width: 100%;
  font: 14px/1.4 var(--font);
  color: var(--text);
  background: color-mix(in srgb, var(--surface-solid) 70%, transparent);
  border: 1px solid var(--edge);
  border-radius: 10px;
  padding: 8px 10px;
  outline: none;
  text-shadow: none;
}
textarea.field { resize: vertical; min-height: 64px; field-sizing: content; max-height: 40vh; }
.field:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-25); }

.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
.tone-open { --tone: var(--accent); }
.tone-claimed { --tone: var(--claimed); }
.tone-needs { --tone: var(--needs); }
.tone-resolved { --tone: var(--resolved); }
.tone-draft { --tone: #8a93a3; }

@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; animation: none !important; }
}
`;
