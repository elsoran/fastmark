// Keyboard rules (see ARCHITECTURE.md): pure helpers so they can be unit-tested.

export const ACTIONS = [
  "mouse",
  "comment",
  "pick",
  "draw",
  "text",
  "send",
  "hide",
  "help",
  "passthrough",
  "viewportRestore",
  "narrow10",
  "widen10",
  "narrow100",
  "widen100",
  "swap",
  "exactWidth",
  "preset1",
  "preset2",
  "preset3",
  "preset4",
  "preset5",
  "preset6",
  "escape",
] as const;

export type Action = (typeof ACTIONS)[number];

const PRESET_ACTIONS: readonly Action[] = ["preset1", "preset2", "preset3", "preset4", "preset5", "preset6"];

function isAction(value: string): value is Action {
  return ACTIONS.some((action) => action === value);
}

export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  composedPath(): EventTarget[];
}

const EDITABLE_INPUT_TYPES = new Set([
  "text", "search", "email", "url", "tel", "password", "number", "date", "datetime-local",
  "month", "week", "time", "color", "",
]);

/** True if the event's real target (through shadow roots) is editable. */
export function isEditableTarget(path: EventTarget[]): boolean {
  for (const t of path) {
    const el = t as Partial<HTMLElement> & { tagName?: string; type?: string; isContentEditable?: boolean; dataset?: DOMStringMap };
    if (!el || typeof el.tagName !== "string") continue;
    const tag = el.tagName.toLowerCase();
    if (tag === "textarea" || tag === "select") return true;
    if (tag === "input") {
      const type = (el.type ?? "").toLowerCase();
      if (EDITABLE_INPUT_TYPES.has(type)) return true;
      return false;
    }
    if (el.isContentEditable) return true;
    if (el.dataset && el.dataset.fastmarkField !== undefined) return true;
  }
  return false;
}

/** Build char → action from the remappable key map plus fixed preset digits. */
export function buildKeyMap(keys: Record<string, string>): Map<string, Action> {
  const m = new Map<string, Action>();
  for (const [action, key] of Object.entries(keys)) {
    if (isAction(action) && key) m.set(key.length === 1 ? key.toLowerCase() : key, action);
  }
  for (const [i, action] of PRESET_ACTIONS.entries()) m.set(String(i + 1), action);
  m.set("Escape", "escape");
  return m;
}

/**
 * The event path for a key event, seen from outside Fastmark's shadow root.
 * A closed shadow root hides its nodes from composedPath() for listeners on
 * the page (the path starts at the host), so the focused Fastmark field is
 * added back from the root's activeElement, through nested shadow roots.
 */
export function keyEventPath(
  e: { composedPath(): EventTarget[] },
  host: EventTarget,
  root: { activeElement: Element | null },
): EventTarget[] {
  const path = e.composedPath();
  if (path[0] !== host) return path;
  const inner: EventTarget[] = [];
  let el: Element | null = root.activeElement;
  while (el) {
    inner.unshift(el);
    el = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot?.activeElement ?? null;
  }
  return [...inner, ...path];
}

export interface KeyState {
  armed: boolean;
  mode: string;
  passNext: boolean;
  passKeysInMouse: boolean;
}

/**
 * Decide whether Fastmark handles a keydown. Returns the action, or null to
 * leave the event to the page. Mode-specific keys (draw tools, pick arrows,
 * text toggle) are handled by the active mode before this.
 */
export function resolveKey(e: KeyLike, st: KeyState, map: Map<string, Action>): Action | null {
  if (!st.armed) return null;
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return null;
  if (isEditableTarget(e.composedPath())) return null;
  if (st.passNext) return null;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const action = map.get(k) ?? null;
  if (!action) return null;
  if (st.passKeysInMouse && st.mode === "mouse" && action !== "escape") return null;
  return action;
}
