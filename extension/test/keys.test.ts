import { describe, expect, it } from "vitest";
import { buildKeyMap, isEditableTarget, keyEventPath, resolveKey, type KeyLike, type KeyState } from "../src/shared/keys";
import { DEFAULT_KEYS } from "../src/shared/settings";

const map = buildKeyMap(DEFAULT_KEYS);
const st: KeyState = { armed: true, mode: "mouse", passNext: false, passKeysInMouse: false };

function ev(key: string, target: EventTarget = document.body, mods: Partial<KeyLike> = {}): KeyLike {
  return { key, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, composedPath: () => [target, document.body, document], ...mods };
}

describe("resolveKey", () => {
  it("maps single keys to actions", () => {
    expect(resolveKey(ev("c"), st, map)).toBe("comment");
    expect(resolveKey(ev("C"), st, map)).toBe("comment");
    expect(resolveKey(ev("?"), st, map)).toBe("help");
    expect(resolveKey(ev("{"), st, map)).toBe("narrow100");
    expect(resolveKey(ev("3"), st, map)).toBe("preset3");
    expect(resolveKey(ev("Escape"), st, map)).toBe("escape");
    expect(resolveKey(ev("x"), st, map)).toBeNull();
  });

  it("ignores unarmed tabs, modifiers and IME composition", () => {
    expect(resolveKey(ev("c"), { ...st, armed: false }, map)).toBeNull();
    expect(resolveKey(ev("c", document.body, { ctrlKey: true }), st, map)).toBeNull();
    expect(resolveKey(ev("c", document.body, { metaKey: true }), st, map)).toBeNull();
    expect(resolveKey(ev("c", document.body, { altKey: true }), st, map)).toBeNull();
    expect(resolveKey(ev("c", document.body, { isComposing: true }), st, map)).toBeNull();
  });

  it("ignores editable targets, including inside shadow roots", () => {
    for (const html of ["<input>", "<input type=search>", "<textarea></textarea>", "<select></select>", "<div contenteditable=true></div>"]) {
      document.body.innerHTML = html;
      expect(resolveKey(ev("c", document.body.firstElementChild!), st, map)).toBeNull();
    }
    document.body.innerHTML = "<input type=checkbox>";
    expect(resolveKey(ev("c", document.body.firstElementChild!), st, map)).toBe("comment");
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = "<textarea></textarea>";
    const ta = root.firstElementChild!;
    expect(isEditableTarget([ta, root, host, document.body])).toBe(true);
    const field = document.createElement("button");
    field.dataset.fastmarkField = "";
    expect(isEditableTarget([field])).toBe(true);
  });

  it("passes the next key through after backtick", () => {
    expect(resolveKey(ev("`"), st, map)).toBe("passthrough");
    expect(resolveKey(ev("c"), { ...st, passNext: true }, map)).toBeNull();
  });

  it("passes single keys through in Mouse mode when the site asks, except Esc", () => {
    const s = { ...st, passKeysInMouse: true };
    expect(resolveKey(ev("c"), s, map)).toBeNull();
    expect(resolveKey(ev("Escape"), s, map)).toBe("escape");
    expect(resolveKey(ev("c"), { ...s, mode: "comment" }, map)).toBe("comment");
  });

  it("supports remapping", () => {
    const m = buildKeyMap({ ...DEFAULT_KEYS, comment: "k" });
    expect(resolveKey(ev("k"), st, m)).toBe("comment");
  });
});

describe("keyEventPath", () => {
  it("finds a focused field inside a closed shadow root", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = host.attachShadow({ mode: "closed" });
    const field = document.createElement("textarea");
    root.append(field);
    field.focus();
    // From the page, a closed root's path starts at its host.
    const e = { composedPath: () => [host, document.body, document] };
    expect(isEditableTarget(e.composedPath())).toBe(false);
    expect(isEditableTarget(keyEventPath(e, host, root))).toBe(true);
    host.remove();
  });

  it("leaves page events and unfocused overlays alone", () => {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    const page = { composedPath: () => [document.body, document] };
    expect(keyEventPath(page, host, root)).toEqual([document.body, document]);
    expect(isEditableTarget(keyEventPath({ composedPath: () => [host, document.body] }, host, root))).toBe(false);
  });
});
