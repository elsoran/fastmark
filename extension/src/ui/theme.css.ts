// Anomaly-inspired architectural design system for Fastmark (overlay & extension pages).
// Crisp neutral surfaces, 0.5px hairlines, sculpted elevation, WCAG/CVD-tested
// three-material status roles (ink, signal, wash/rim), zero Aero/glass blur.
export const themeCSS = /* css */ `
:host, .fm-page {
  --font-sans: "Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-mono: "Berkeley Mono", "IBM Plex Mono", "SF Mono", ui-monospace, Menlo, Consolas, monospace;
  --ease: cubic-bezier(0.23, 1, 0.32, 1);
  --dur: 140ms;
  --r-xs: 3px;
  --r-sm: 5px;
  --r-md: 7px;
  --r-lg: 9px;
  --r-xl: 11px;

  /* Light (studio paper) */
  --bg-base: #ffffff;
  --bg-deep: #f6f6f6;
  --bg-layer-1: #fafafa;
  --bg-layer-2: #f2f2f2;
  --bg-layer-3: #e8e8e8;
  --bg-inverse: #161616;
  --text-inverse: #ffffff;

  --text: #161616;
  --muted: #5c5c5c;
  --faint: #808080;

  --border-muted: rgba(0, 0, 0, 0.08);
  --border: rgba(0, 0, 0, 0.12);
  --border-strong: rgba(0, 0, 0, 0.22);
  --hover: rgba(0, 0, 0, 0.05);
  --active: rgba(0, 0, 0, 0.09);

  /* Calm steel-blue accent (Anomaly palette) */
  --accent: #366dbe;
  --accent-focus: #3673cb;
  --accent-ink: #2558b8;
  --accent-wash: color-mix(in srgb, var(--accent) 10%, var(--bg-layer-1));
  --accent-rim: color-mix(in srgb, var(--accent) 28%, var(--bg-layer-1));

  /* Status roles: signal (7-8px dots), ink (text), wash/rim (8% / 20% over card) */
  --st-open-sig: #086feb;
  --st-open-ink: #2558b8;
  --st-claimed-sig: #c27c08;
  --st-claimed-ink: #7c4b02;
  --st-needs-sig: #7c4dff;
  --st-needs-ink: #5b37b7;
  --st-resolved-sig: #04a341;
  --st-resolved-ink: #1d6746;
  --st-danger-sig: #d0121c;
  --st-danger-ink: #7f1f29;
  --st-draft-sig: #808080;
  --st-draft-ink: #5c5c5c;

  /* Sculpted elevation */
  --elev-btn: 0 0 0 0.5px rgba(0, 0, 0, 0.14), 0 1px 2px rgba(0, 0, 0, 0.05);
  --elev-float: 0 0 0 0.5px rgba(0, 0, 0, 0.14), 0 4px 12px rgba(0, 0, 0, 0.08), 0 12px 28px rgba(0, 0, 0, 0.08);
  --elev-overlay: 0 0 0 0.5px rgba(0, 0, 0, 0.16), 0 8px 20px rgba(0, 0, 0, 0.10), 0 20px 44px rgba(0, 0, 0, 0.12);

  color: var(--text);
  font: 400 13px/1.45 var(--font-sans);
  letter-spacing: -0.005em;
  -webkit-font-smoothing: antialiased;
}

:host([data-appearance="dark"]), .fm-page[data-appearance="dark"] {
  --bg-base: #161616;
  --bg-deep: #0b0b0b;
  --bg-layer-1: #1f1f1f;
  --bg-layer-2: #282828;
  --bg-layer-3: #333333;
  --bg-inverse: #fafafa;
  --text-inverse: #161616;

  --text: #f5f5f5;
  --muted: #a6a6a6;
  --faint: #737373;

  --border-muted: rgba(255, 255, 255, 0.08);
  --border: rgba(255, 255, 255, 0.13);
  --border-strong: rgba(255, 255, 255, 0.24);
  --hover: rgba(255, 255, 255, 0.06);
  --active: rgba(255, 255, 255, 0.11);

  --accent: #5181c7;
  --accent-focus: #8fb9f7;
  --accent-ink: #8cb8ff;
  --accent-wash: color-mix(in srgb, var(--accent) 14%, var(--bg-layer-1));
  --accent-rim: color-mix(in srgb, var(--accent) 34%, var(--bg-layer-1));

  --st-open-sig: #5b8def;
  --st-open-ink: #8cb8ff;
  --st-claimed-sig: #f0b429;
  --st-claimed-ink: #fcbe54;
  --st-needs-sig: #a78bfa;
  --st-needs-ink: #c4b5fd;
  --st-resolved-sig: #46c97f;
  --st-resolved-ink: #8de8b8;
  --st-danger-sig: #eb5a46;
  --st-danger-ink: #fc9382;
  --st-draft-sig: #787878;
  --st-draft-ink: #a6a6a6;

  --elev-btn: inset 0 0.5px 0 rgba(255, 255, 255, 0.07), 0 0 0 0.5px rgba(255, 255, 255, 0.16), 0 1px 2px rgba(0, 0, 0, 0.45);
  --elev-float: inset 0 0.5px 0 rgba(255, 255, 255, 0.08), 0 0 0 0.5px rgba(255, 255, 255, 0.16), 0 6px 16px rgba(0, 0, 0, 0.42), 0 14px 32px rgba(0, 0, 0, 0.34);
  --elev-overlay: inset 0 0.5px 0 rgba(255, 255, 255, 0.08), 0 0 0 0.5px rgba(255, 255, 255, 0.18), 0 10px 24px rgba(0, 0, 0, 0.48), 0 24px 48px rgba(0, 0, 0, 0.42);
}

/* Primary elevated surface (replaces legacy .glass) */
.surface {
  position: relative;
  background: var(--bg-layer-1);
  box-shadow: var(--elev-float);
  color: var(--text);
  font: 400 13px/1.45 var(--font-sans);
}

/* Unified architectural button system: secondary (.btn) + inverse primary (.btn.primary) */
.btn {
  all: unset;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 28px;
  padding: 0 11px;
  border-radius: var(--r-md);
  background: var(--bg-layer-2);
  border: 0.5px solid var(--border);
  color: var(--text);
  font: 500 12px/1 var(--font-sans);
  letter-spacing: -0.005em;
  cursor: pointer;
  user-select: none;
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease), border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease), opacity var(--dur) var(--ease);
}
.btn:hover:not([disabled]) { background: var(--bg-layer-3); border-color: var(--border-strong); }
.btn:active:not([disabled]) { background: var(--active); }
.btn:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--accent-focus); }

.btn.icon {
  background: transparent;
  border-color: transparent;
}
.btn.icon:hover:not([disabled]) { background: var(--hover); border-color: transparent; }

.btn[aria-pressed="true"], .btn.lit {
  background: var(--accent-wash);
  color: var(--accent-ink);
  border-color: var(--accent-rim);
}
.btn.primary {
  background: var(--bg-inverse);
  color: var(--text-inverse);
  border-color: transparent;
  box-shadow: var(--elev-btn);
}
.btn.primary:hover:not([disabled]) { background: var(--bg-inverse); border-color: transparent; opacity: 0.9; }
.btn.primary:active:not([disabled]) { opacity: 0.82; }
.btn.primary kbd {
  background: color-mix(in srgb, var(--text-inverse) 16%, transparent);
  box-shadow: none;
  color: var(--text-inverse);
  opacity: 0.85;
}
.btn[disabled] { opacity: 0.42; cursor: default; }

/* Physical monospace keycap */
kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: var(--r-xs);
  background: var(--bg-layer-2);
  box-shadow: inset 0 0 0 0.5px var(--border);
  color: var(--muted);
  font: 500 10.5px/1 var(--font-mono);
  letter-spacing: 0;
  vertical-align: middle;
}

/* Precision inputs */
input.field, textarea.field, select.field {
  box-sizing: border-box;
  width: 100%;
  font: 400 13px/1.45 var(--font-sans);
  color: var(--text);
  background: var(--bg-deep);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: 7px 10px;
  outline: none;
  transition: border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
}
input.field::placeholder, textarea.field::placeholder { color: var(--faint); }
textarea.field { resize: none; min-height: 58px; field-sizing: content; max-height: 220px; overflow-y: auto; }
.field:focus { border-color: var(--accent-focus); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent-focus) 25%, transparent); }

/* Status tokens */
.dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; flex: none; background: var(--tone-sig, var(--faint)); }
.tone-open { --tone-sig: var(--st-open-sig); --tone-ink: var(--st-open-ink); }
.tone-claimed { --tone-sig: var(--st-claimed-sig); --tone-ink: var(--st-claimed-ink); }
.tone-needs { --tone-sig: var(--st-needs-sig); --tone-ink: var(--st-needs-ink); }
.tone-resolved { --tone-sig: var(--st-resolved-sig); --tone-ink: var(--st-resolved-ink); }
.tone-draft { --tone-sig: var(--st-draft-sig); --tone-ink: var(--st-draft-ink); }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; animation: none !important; }
}
`;
