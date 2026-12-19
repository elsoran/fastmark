// One editor box for every mark (Comment, Pick, Draw, Text) and for notes on
// an item: a title, the field, an optional second field, then Cancel (Esc) and
// the main action (Enter) in the same place. Shift+Enter adds a line.
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

export interface EditorProps {
  /** Dialog name, for assistive tech and tests. */
  label: string;
  /** Short heading: what the box is about ("Comment", "Pick · h1#title"). */
  title: string;
  left: number;
  top: number;
  placeholder: string;
  initial?: string;
  /** A second, optional field (Text mode's note for the agent). */
  note?: { placeholder: string; label: string };
  action: string;
  busy?: boolean;
  error?: string;
  onInput?: (value: string) => void;
  onSave: (value: string, note: string) => void;
  onCancel: () => void;
  onDelete?: () => void;
  /** Shown between the heading and the field (an item's thread). */
  children?: ComponentChildren;
}

function autoSize(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = "auto";
  const border = el.offsetHeight - el.clientHeight;
  el.style.height = `${el.scrollHeight + border}px`;
}

/** Keep a floating popover fully inside the viewport, including after it grows. */
export function placePopover(el: HTMLElement, left: number, top: number): void {
  const margin = 20;
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  const maxLeft = Math.max(margin, innerWidth - width - margin);
  const maxTop = Math.max(margin, innerHeight - height - margin);
  el.style.left = `${Math.round(Math.min(Math.max(margin, left), maxLeft))}px`;
  el.style.top = `${Math.round(Math.min(Math.max(margin, top), maxTop))}px`;
}

export function usePopoverPlacement(left: number, top: number) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const place = () => placePopover(el, left, top);
    place();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    ro?.observe(el);
    addEventListener("resize", place);
    return () => {
      ro?.disconnect();
      removeEventListener("resize", place);
    };
  }, [left, top]);
  return ref;
}

export function EditorBox(p: EditorProps) {
  const box = usePopoverPlacement(p.left, p.top);
  const field = useRef<HTMLTextAreaElement>(null);
  const note = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const f = field.current;
    if (!f) return;
    // Set once: a value prop would reset the field on every re-render.
    if (p.initial !== undefined) f.value = p.initial;
    autoSize(f);
    f.focus();
    if (p.initial) f.select();
  }, []);
  const save = () => p.onSave(field.current?.value ?? "", note.current?.value.trim() ?? "");
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      p.onCancel();
    }
  };
  return (
    <div ref={box} class="popover surface editor" style={{ left: `${p.left}px`, top: `${p.top}px` }} role="dialog" aria-label={p.label} onKeyDown={onKey}>
      <div class="meta editor-title">{p.title}</div>
      {p.children}
      <textarea
        ref={field}
        class="field"
        data-fastmark-field
        aria-label={p.label}
        rows={2}
        placeholder={p.placeholder}
        onInput={(e) => {
          const el = e.currentTarget;
          autoSize(el);
          if (box.current) placePopover(box.current, p.left, p.top);
          p.onInput?.(el.value);
        }}
      />
      {p.note && (
        <textarea
          ref={note}
          class="field note"
          data-fastmark-field
          rows={1}
          aria-label={p.note.label}
          placeholder={p.note.placeholder}
          onInput={(e) => {
            autoSize(e.currentTarget);
            if (box.current) placePopover(box.current, p.left, p.top);
          }}
        />
      )}
      {p.error && (
        <div class="meta" role="alert">
          {p.error}
        </div>
      )}
      <div class="row end">
        {p.onDelete && (
          <button class="btn" style={{ marginRight: "auto", color: "var(--st-danger-ink)" }} onClick={p.onDelete}>
            Delete
          </button>
        )}
        <button class="btn" onClick={p.onCancel}>
          Cancel <kbd>Esc</kbd>
        </button>
        <button class="btn primary" disabled={p.busy} onClick={save}>
          {p.action} <kbd>↵</kbd>
        </button>
      </div>
    </div>
  );
}
