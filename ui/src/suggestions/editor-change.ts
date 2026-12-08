import type { SuggestEdit } from './ops';
import type { SuggestKind } from './types';

/** What one editor change becomes in Suggesting mode. Offsets are raw body offsets. */
export type SuggestOp =
  | { kind: 'insert'; from: number; text: string }
  | { kind: 'delete'; from: number; count: number }
  | { kind: 'replace'; from: number; count: number; text: string };

/** The grammar's suggestion operations (see grammar.ts). */
export interface SuggestOps {
  suggestInsert(from: number, text: string): SuggestEdit;
  suggestDelete(from: number, count: number): SuggestEdit;
  suggestReplace(from: number, count: number, text: string): SuggestEdit;
}

/** A change that replaces `[from, to)` with `text`; null when it changes nothing. */
export function suggestOpFor(from: number, to: number, text: string): SuggestOp | null {
  const count = to - from;
  if (count > 0 && text) return { kind: 'replace', from, count, text };
  if (count > 0) return { kind: 'delete', from, count };
  if (text) return { kind: 'insert', from, text };
  return null;
}

export function runSuggestOp(ops: SuggestOps, op: SuggestOp): SuggestEdit {
  switch (op.kind) {
    case 'insert': return ops.suggestInsert(op.from, op.text);
    case 'delete': return ops.suggestDelete(op.from, op.count);
    case 'replace': return ops.suggestReplace(op.from, op.count, op.text);
  }
}

/**
 * Where the caret goes after a suggestion edit. A collapsed caret at the end
 * of the deleted range means Backspace: stay before the struck text, so the
 * next press strikes the character before it. Anything else goes past it.
 */
export function caretAfterSuggest(
  edit: SuggestEdit,
  selection: { anchor: number; head: number },
  change: { from: number; to: number },
): number {
  const backspace = change.to > change.from && selection.anchor === selection.head && selection.head === change.to;
  return backspace ? edit.caretStart : edit.caretEnd;
}

/** Offsets of the line breaks in `body` within `[start, end)`; each gets a `¶` widget. */
export function lineBreaks(body: string, start: number, end: number): number[] {
  const out: number[] = [];
  for (let i = body.indexOf('\n', start); i !== -1 && i < end; i = body.indexOf('\n', i + 1)) out.push(i);
  return out;
}

export function suggestClassName(kind: SuggestKind, active: boolean): string {
  return `nb-suggest-${kind}${active ? ' nb-suggest-active' : ''}`;
}

/** A change that replaces `[from, to)` of the old text with `text`. */
export interface TextChange { from: number; to: number; text: string }

/**
 * The change from `oldText` to `newText`, minimal: the deleted and the
 * inserted text never start or end with the same character. A prefix/suffix
 * diff is ambiguous inside a run of equal characters (Backspace in "abb|b"
 * reads as deleting the last b), so `hint`, the range the editor really
 * changed, decides: when it explains the change it is trimmed to the minimal
 * change inside it (markup around the edited text drops out); else the diff
 * slides toward it as far as equal characters allow (only a pure insert or
 * delete can: a minimal replace has no equal character to slide over).
 */
export function textChange(oldText: string, newText: string, hint?: { from: number; to: number }): TextChange | null {
  if (oldText === newText) return null;
  if (hint && hint.from <= hint.to && hint.to <= oldText.length) {
    const { from, to } = hint;
    const end = newText.length - (oldText.length - to);
    if (end >= from && oldText.slice(0, from) === newText.slice(0, from) && oldText.slice(to) === newText.slice(end)) {
      return trimmed(oldText, { from, to, text: newText.slice(from, end) });
    }
  }
  let from = 0;
  while (from < oldText.length && from < newText.length && oldText[from] === newText[from]) from += 1;
  let suffix = 0;
  while (suffix < oldText.length - from && suffix < newText.length - from
    && oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]) suffix += 1;
  let to = oldText.length - suffix;
  let end = newText.length - suffix;
  // Moving left by one is the same change when the character entering the window equals the one leaving it.
  const target = Math.max(0, hint?.from ?? from);
  while (from > target && oldText[from - 1] === oldText[to - 1] && newText[from - 1] === newText[end - 1]) {
    from -= 1; to -= 1; end -= 1;
  }
  return { from, to, text: newText.slice(from, end) };
}

/** `change` without the characters its deleted and inserted text share at the start and at the end. */
function trimmed(oldText: string, change: TextChange): TextChange {
  let { from, to, text } = change;
  while (from < to && text && oldText[from] === text[0]) { from += 1; text = text.slice(1); }
  while (from < to && text && oldText[to - 1] === text[text.length - 1]) { to -= 1; text = text.slice(0, -1); }
  return { from, to, text };
}
