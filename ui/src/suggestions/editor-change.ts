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
