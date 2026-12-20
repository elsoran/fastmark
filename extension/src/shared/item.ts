// Item model (ARCHITECTURE.md: Captured data). Mirrors bridge/src/item.rs.
export type ItemStatus = "draft" | "sent" | "claimed" | "needs_input" | "resolved" | "accepted" | "reopened";
export type ItemKind = "comment" | "pick" | "draw" | "text";

export type Rect = { x: number; y: number; width: number; height: number };
export type Point = { x: number; y: number };

export interface ElementContext {
  selector: string;
  tag: string;
  name?: string;
  role?: string;
  text?: string;
  attributes?: Record<string, string>;
  rect: Rect;
  shadowHosts?: string[];
  frame?: string;
  styles?: Record<string, string>;
  outerHTML?: string;
  ancestors?: string[];
}

export interface Viewport {
  width: number;
  height: number;
  dpr: number;
  zoom: number;
  emulated: boolean;
  mobile: boolean;
  colorScheme: "light" | "dark";
  scrollX?: number;
  scrollY?: number;
  scrollWidth?: number;
  scrollHeight?: number;
}

export interface Anchor {
  selector: string;
  offsetPct?: Point;
  docPoint: Point;
  textQuote?: { exact: string; prefix: string; suffix: string };
}

export type StrokeTool = "pen" | "rect" | "arrow";
export interface Stroke {
  tool: StrokeTool;
  points: [number, number][];
}

export interface Screenshot {
  role: "crop" | "before" | "after" | "viewport";
  blob: string;
  width: number;
  height: number;
}

export interface CapturedError {
  type: "console" | "exception" | "rejection" | "request";
  message: string;
  source?: string;
  status?: number;
  at: string;
}

export interface ThreadMessage {
  author: "reviewer" | "agent";
  agent?: string;
  body: string;
  kind?: "question" | "note";
  choices?: string[];
  at: string;
}

export interface Item {
  id: string;
  kind: ItemKind;
  status: ItemStatus;
  comment: string;
  site: string;
  url: string;
  title: string;
  viewport: Viewport;
  targets: ElementContext[];
  anchor: Anchor;
  textEdit?: { original: string; replacement: string; stale?: boolean };
  drawing?: { bbox: Rect; strokes: Stroke[] };
  screenshots: Screenshot[];
  errors: CapturedError[];
  thread: ThreadMessage[];
  resolution?: { summary: string; files?: string[]; commit?: string; at: string };
  createdAt: string;
  updatedAt: string;
}

export const OPEN_STATUSES: ItemStatus[] = ["sent", "claimed", "needs_input", "reopened"];

export function isOpen(s: ItemStatus): boolean {
  return OPEN_STATUSES.includes(s);
}

export type StatusTone = "open" | "claimed" | "needs" | "resolved" | "draft";

export function tone(s: ItemStatus): StatusTone {
  switch (s) {
    case "claimed":
      return "claimed";
    case "needs_input":
      return "needs";
    case "resolved":
    case "accepted":
      return "resolved";
    case "draft":
      return "draft";
    default:
      return "open";
  }
}

export const STATUS_LABEL: Record<ItemStatus, string> = {
  draft: "Draft",
  sent: "Sent",
  claimed: "Agent working",
  needs_input: "Needs answer",
  resolved: "Resolved",
  accepted: "Accepted",
  reopened: "Reopened",
};

export function now(): string {
  return new Date().toISOString();
}

/** Index of the agent's recommended choice (explicitly tagged, else the first choice). */
export function recommendedChoiceIndex(choices: readonly string[]): number {
  if (!choices.length) return -1;
  const tagged = choices.findIndex((c) => /\(recommended\)/i.test(c) || c.trimStart().startsWith("★"));
  return tagged >= 0 ? tagged : 0;
}

export function samePage(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname;
  } catch {
    return false;
  }
}

/** Stable 1..N pin numbers for active items on a given page URL (creation order). */
export function pinNumbers(items: Item[], href: string): Map<string, number> {
  const map = new Map<string, number>();
  const onPage = items
    .filter((i) => i.status !== "accepted" && samePage(i.url, href))
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  onPage.forEach((it, idx) => map.set(it.id, idx + 1));
  return map;
}

// Panel ordering: questions first, then newest.
export function sortForList(items: Item[]): Item[] {
  return items.toSorted((a, b) => {
    const qa = a.status === "needs_input" ? 0 : 1;
    const qb = b.status === "needs_input" ? 0 : 1;
    if (qa !== qb) return qa - qb;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

/** Side Panel list filters. */
export type PanelFilter = "open" | "needs" | "resolved" | "all";

export function filterItems(items: Item[], f: PanelFilter): Item[] {
  const keep = (i: Item) => {
    switch (f) {
      case "open":
        return ["draft", "sent", "claimed", "needs_input", "reopened"].includes(i.status);
      case "needs":
        return i.status === "needs_input";
      case "resolved":
        return i.status === "resolved";
      default:
        return i.status !== "accepted";
    }
  };
  return sortForList(items.filter(keep));
}
