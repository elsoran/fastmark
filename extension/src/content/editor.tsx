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
  /** Shown between the heading and the field (an item's thread). */
  children?: ComponentChildren;
}

export function EditorBox(p: EditorProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const note = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const f = field.current;
    if (!f) return;
    // Set once: a value prop would reset the field on every re-render.
    if (p.initial !== undefined) f.value = p.initial;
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
    <div class="popover glass editor" style={{ left: `${p.left}px`, top: `${p.top}px` }} role="dialog" aria-label={p.label} onKeyDown={onKey}>
      <div class="meta editor-title">{p.title}</div>
      {p.children}
      <textarea
        ref={field}
        class="field"
        data-glassmark-field
        aria-label={p.label}
        rows={2}
        placeholder={p.placeholder}
        onInput={(e) => p.onInput?.((e.target as HTMLTextAreaElement).value)}
      />
      {p.note && <textarea ref={note} class="field note" data-glassmark-field rows={1} aria-label={p.note.label} placeholder={p.note.placeholder} />}
      {p.error && (
        <div class="meta" role="alert">
          {p.error}
        </div>
      )}
      <div class="row end">
        <span class="meta hint">Shift+↵ new line</span>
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
