// Legibility guardrail (ARCHITECTURE.md: Visual style): raise a glass surface's alpha until text on
// it reaches 4.5:1 against the page colour behind it (cap 0.9).
export type RGB = [number, number, number];

export function parseColor(s: string): { rgb: RGB; a: number } | null {
  const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/);
  if (!m) return null;
  let a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  if (Number.isNaN(a)) a = 1;
  return { rgb: [+m[1], +m[2], +m[3]], a };
}

function lin(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance([r, g, b]: RGB): number {
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: RGB, b: RGB): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

export function blend(top: RGB, alpha: number, bottom: RGB): RGB {
  return [0, 1, 2].map((i) => top[i] * alpha + bottom[i] * (1 - alpha)) as RGB;
}

/** Smallest alpha ≥ base (≤ 0.9) giving 4.5:1, or 0.9 if none does. */
export function legibleAlpha(text: RGB, surface: RGB, page: RGB, base: number): number {
  for (let a = base; a <= 0.9 + 1e-9; a += 0.05) {
    if (contrast(text, blend(surface, a, page)) >= 4.5) return Math.round(a * 100) / 100;
  }
  return 0.9;
}

/** Effective background colour of the page at a point (walks up past transparent layers). */
export function pageColorAt(el: Element | null): RGB {
  let cur: Element | null = el;
  while (cur) {
    const c = parseColor(getComputedStyle(cur).backgroundColor);
    if (c && c.a > 0.5) return c.rgb;
    cur = cur.parentElement;
  }
  return [255, 255, 255];
}
