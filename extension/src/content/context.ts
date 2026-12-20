// Element context and selectors (ARCHITECTURE.md: Captured data).
import type { ElementContext, Rect } from "../shared/item";

const TEST_ATTRS = ["data-testid", "data-test", "data-cy"];
const ALLOWED_ATTRS = ["id", "class", "role", "aria-label", "name", "type", "href", "src", "alt", "title", "placeholder", "for", ...TEST_ATTRS];
const STYLE_PROPS = [
  "display", "position", "box-sizing", "width", "height", "margin", "padding", "border", "border-radius",
  "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "color", "background-color",
  "text-align", "white-space", "overflow", "flex-direction", "justify-content", "align-items", "gap",
  "grid-template-columns", "z-index", "opacity",
];

function cssEscape(s: string): string {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

function attrValue(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Looks machine-generated: hashes, long digit runs, CSS-module/emotion suffixes. */
export function looksGenerated(token: string): boolean {
  if (token.length > 40) return true;
  if (/\d{4,}/.test(token)) return true;
  if (/^(css|sc|jsx|emotion|styled|chakra|mui|svelte)-[a-z0-9]+$/i.test(token)) return true;
  if (/[_-][a-zA-Z0-9]{5,}$/.test(token) && /\d/.test(token.slice(-6)) && /[a-z]/i.test(token.slice(-6))) return true;
  if (/^[a-z]{1,3}[A-Z0-9][a-zA-Z0-9]{4,}$/.test(token)) return true;
  if (/^_[a-zA-Z0-9]{5,}/.test(token)) return true;
  return false;
}

/** Utility classes (Tailwind-style) say little about identity. */
export function looksUtility(token: string): boolean {
  return /[:[\]/!]/.test(token) || /^-?(m|p|mx|my|mt|mb|ml|mr|px|py|pt|pb|pl|pr|w|h|min-w|max-w|min-h|max-h|gap|space-[xy]|text|font|leading|tracking|bg|border|rounded|shadow|flex|grid|col|row|items|justify|self|place|order|z|top|left|right|bottom|inset|opacity|overflow|cursor|select|transition|duration|ease|delay|animate|ring|outline|divide|fill|stroke|sr|block|inline|hidden|absolute|relative|fixed|sticky|static)(-|$)/.test(token);
}

function unique(root: ParentNode, selector: string, el: Element): boolean {
  try {
    const found = root.querySelectorAll(selector);
    return found.length === 1 && found[0] === el;
  } catch {
    return false;
  }
}

function rootOf(el: Element): ParentNode {
  const r = el.getRootNode();
  return r instanceof ShadowRoot || r instanceof Document ? r : el.ownerDocument;
}

function nthPath(el: Element, root: ParentNode): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur.parentElement && cur !== root) {
    const tag = cur.tagName.toLowerCase();
    const sibs = Array.from(cur.parentElement.children).filter((c) => c.tagName === cur!.tagName);
    parts.unshift(sibs.length > 1 ? `${tag}:nth-of-type(${sibs.indexOf(cur) + 1})` : tag);
    if (cur.id && !looksGenerated(cur.id) && unique(root, `#${cssEscape(cur.id)}`, cur)) {
      parts[0] = `#${cssEscape(cur.id)}`;
      break;
    }
    cur = cur.parentElement;
    if (cur && cur.tagName === "BODY") {
      parts.unshift("body");
      break;
    }
  }
  // Keep the shortest tail of the path that still finds only this element.
  for (let i = parts.length - 1; i > 0; i--) {
    const tail = parts.slice(i).join(" > ");
    if (unique(root, tail, el)) return tail;
  }
  return parts.join(" > ");
}

/** Best unique selector, following the priority in ARCHITECTURE.md. */
export function selectorFor(el: Element): string {
  const root = rootOf(el);
  const tag = el.tagName.toLowerCase();
  for (const a of TEST_ATTRS) {
    const v = el.getAttribute(a);
    if (v) {
      const s = `[${a}=${attrValue(v)}]`;
      if (unique(root, s, el)) return s;
    }
  }
  if (el.id && !looksGenerated(el.id)) {
    const s = `#${cssEscape(el.id)}`;
    if (unique(root, s, el)) return s;
  }
  const role = el.getAttribute("role");
  const label = el.getAttribute("aria-label");
  if (role && label) {
    const s = `[role=${attrValue(role)}][aria-label=${attrValue(label)}]`;
    if (unique(root, s, el)) return s;
  }
  const classes = Array.from(el.classList).filter((c) => !looksGenerated(c) && !looksUtility(c)).slice(0, 3);
  if (classes.length) {
    const s = tag + classes.map((c) => `.${cssEscape(c)}`).join("");
    if (unique(root, s, el)) return s;
    const parent = el.parentElement;
    if (parent && parent !== root) {
      const ps = selectorFor(parent);
      const combined = `${ps} > ${s}`;
      if (unique(root, combined, el)) return combined;
    }
  }
  return nthPath(el, root);
}

/** Short label like tag#id.class used for hover labels and ancestors. */
export function shortLabel(el: Element): string {
  let s = el.tagName.toLowerCase();
  if (el.id && !looksGenerated(el.id)) s += `#${el.id}`;
  const cls = Array.from(el.classList).filter((c) => !looksGenerated(c) && !looksUtility(c)).slice(0, 2);
  for (const c of cls) s += `.${c}`;
  return s;
}

function visibleText(el: Element): string {
  const t = el instanceof HTMLElement && el.innerText ? el.innerText : el.textContent ?? "";
  return t.replace(/\s+/g, " ").trim().slice(0, 300);
}

/** Accessible name approximation: aria-label, aria-labelledby, alt, title, label, text. */
export function accessibleName(el: Element): string {
  const doc = el.ownerDocument;
  const label = el.getAttribute("aria-label");
  if (label) return label.trim().slice(0, 200);
  const by = el.getAttribute("aria-labelledby");
  if (by) {
    const t = by.split(/\s+/).map((id) => doc.getElementById(id)?.textContent ?? "").join(" ").trim();
    if (t) return t.slice(0, 200);
  }
  const alt = el.getAttribute("alt") ?? el.getAttribute("title");
  if (alt) return alt.trim().slice(0, 200);
  if (el.id) {
    const l = doc.querySelector(`label[for=${attrValue(el.id)}]`);
    if (l?.textContent) return l.textContent.trim().slice(0, 200);
  }
  const tag = el.tagName.toLowerCase();
  if (["button", "a", "summary", "label", "h1", "h2", "h3", "h4", "h5", "h6", "option"].includes(tag)) return visibleText(el).slice(0, 200);
  return "";
}

const IMPLICIT_ROLES: Record<string, string> = {
  a: "link", button: "button", nav: "navigation", main: "main", header: "banner", footer: "contentinfo",
  h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading",
  img: "img", ul: "list", ol: "list", li: "listitem", form: "form", table: "table", textarea: "textbox",
  select: "combobox", dialog: "dialog",
};

export function roleOf(el: Element): string {
  const r = el.getAttribute("role");
  if (r) return r;
  const tag = el.tagName.toLowerCase();
  if (tag === "input") {
    const t = (el.getAttribute("type") ?? "text").toLowerCase();
    return t === "checkbox" ? "checkbox" : t === "radio" ? "radio" : t === "submit" || t === "button" ? "button" : "textbox";
  }
  return IMPLICIT_ROLES[tag] ?? "";
}

function scrubPasswordValue(el: Element): void {
  if (el instanceof HTMLInputElement && el.type === "password") el.removeAttribute("value");
}

function trimmedOuterHTML(el: Element): string {
  const clone = el.cloneNode(true);
  if (!(clone instanceof Element)) return "";
  clone.querySelectorAll("script, style, noscript, template, [hidden], [aria-hidden=true]").forEach((n) => n.remove());
  scrubPasswordValue(clone);
  clone.querySelectorAll("input").forEach(scrubPasswordValue);
  let html = clone.outerHTML.replace(/\s+/g, " ");
  if (html.length > 2048) html = html.slice(0, 2047) + "…";
  return html;
}

export function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), width: Math.round(r.width), height: Math.round(r.height) };
}

export function elementContext(el: Element): ElementContext {
  const attributes: Record<string, string> = {};
  for (const a of ALLOWED_ATTRS) {
    const v = el.getAttribute(a);
    if (v !== null) attributes[a] = v.slice(0, 200);
  }
  const cs = getComputedStyle(el);
  const styles: Record<string, string> = {};
  for (const p of STYLE_PROPS) {
    const v = cs.getPropertyValue(p);
    if (v) styles[p] = v;
  }
  const ancestors: string[] = [];
  let p = el.parentElement;
  while (p && ancestors.length < 6 && p.tagName !== "HTML") {
    ancestors.push(shortLabel(p));
    p = p.parentElement;
  }
  const shadowHosts: string[] = [];
  let root = el.getRootNode();
  while (root instanceof ShadowRoot) {
    shadowHosts.unshift(selectorFor(root.host));
    root = root.host.getRootNode();
  }
  const ctx: ElementContext = {
    selector: selectorFor(el),
    tag: el.tagName.toLowerCase(),
    rect: rectOf(el),
    attributes,
    styles,
    outerHTML: trimmedOuterHTML(el),
    ancestors,
  };
  const name = accessibleName(el);
  if (name) ctx.name = name;
  const role = roleOf(el);
  if (role) ctx.role = role;
  const text = visibleText(el);
  if (text) ctx.text = text;
  if (shadowHosts.length) ctx.shadowHosts = shadowHosts;
  if (window !== window.top) ctx.frame = location.href;
  return ctx;
}

/** Whether an element spans (nearly) the whole viewport, so naming it says little. */
export function pageSized(el: Element, vw = innerWidth, vh = innerHeight): boolean {
  if (el === document.body || el === document.documentElement) return true;
  const r = el.getBoundingClientRect();
  return r.width >= vw * 0.9 && r.height >= vh * 0.9;
}

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "META", "TEMPLATE", "NOSCRIPT", "BR"]);

/**
 * A comment that lands on a page-sized container (empty space in a layout wrapper)
 * is better attached to the nearest visible element inside it, within `reach` px.
 * Returns the container itself when nothing is close.
 */
export function usefulTarget(el: Element, x: number, y: number, host: Element, reach = 150, vw = innerWidth, vh = innerHeight): Element {
  if (!pageSized(el, vw, vh)) return el;
  let best: Element | null = null;
  let bestDist = reach;
  let bestArea = Infinity;
  const all = el.querySelectorAll("*");
  for (let i = 0; i < all.length && i < 4000; i++) {
    const c = all[i];
    if (c === host || host.contains(c) || SKIP_TAGS.has(c.tagName)) continue;
    const r = c.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.right < 0 || r.bottom < 0 || r.left > vw || r.top > vh) continue;
    // Big wrappers are no better than the container we started from.
    if (r.width * r.height > vw * vh * 0.5) continue;
    const dx = Math.max(r.left - x, 0, x - r.right);
    const dy = Math.max(r.top - y, 0, y - r.bottom);
    const dist = Math.hypot(dx, dy);
    const area = r.width * r.height;
    if (dist < bestDist || (dist === bestDist && area < bestArea)) {
      best = c;
      bestDist = dist;
      bestArea = area;
    }
  }
  return best ?? el;
}

const MEDIA = new Set(["IFRAME", "CANVAS", "VIDEO", "IMG", "svg", "EMBED", "OBJECT"]);

/**
 * A full-viewport overlay layer (a modal mask or backdrop) hit on its own empty
 * area: fixed or absolute, covering the viewport, with no text of its own.
 */
export function isBackdrop(el: Element, vw = innerWidth, vh = innerHeight): boolean {
  if (el === document.body || el === document.documentElement || MEDIA.has(el.tagName)) return false;
  const r = el.getBoundingClientRect();
  if (r.left > 1 || r.top > 1 || r.right < vw - 1 || r.bottom < vh - 1) return false;
  const pos = getComputedStyle(el).position;
  if (pos !== "fixed" && pos !== "absolute") return false;
  for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE && n.textContent?.trim()) return false;
  return true;
}

/** Topmost page element at a viewport point, skipping Fastmark's own UI and empty backdrop layers. */
export function elementAt(x: number, y: number, host: Element): Element | null {
  const all = document.elementsFromPoint(x, y).filter((el) => el !== host && !host.contains(el));
  for (const [i, el] of all.entries()) {
    if (i < all.length - 1 && isBackdrop(el)) continue;
    if (el === document.documentElement && document.body) return document.body;
    // Descend into open shadow roots.
    let cur: Element = el;
    while (cur.shadowRoot) {
      const inner = cur.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === cur) break;
      cur = inner;
    }
    return cur;
  }
  return null;
}

/** Resolve a selector, through recorded shadow hosts when present. */
export function resolveSelector(selector: string, shadowHosts?: string[]): Element | null {
  try {
    let root: ParentNode = document;
    for (const h of shadowHosts ?? []) {
      const host = root.querySelector(h);
      if (!host?.shadowRoot) return null;
      root = host.shadowRoot;
    }
    return root.querySelector(selector);
  } catch {
    return null;
  }
}
