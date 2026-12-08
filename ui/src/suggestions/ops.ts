import * as Automerge from '@automerge/automerge';
import type { TextEditorState } from '../grammar';
import { SuggestionRange, suggestionRanges } from './ranges';
import { idOfSuggestMark, suggestMarkName } from './types';

export interface Span { start: number; end: number }
export interface SuggestEdit {
  /** The suggestion this edit belongs to. Null when the edit only removed the author's own pending text. */
  id: string | null;
  /** Where the inserted text is now, raw offsets after the edit. */
  inserted?: Span;
  /** Ranges this edit newly marked `del`, raw offsets after the edit. */
  marked: Span[];
  /** Own pending `ins` text this edit really deleted. `at` is the raw offset after the edit. */
  removed: Array<{ at: number; text: string; id: string }>;
  /** Raw offset for the caret after a Backspace. */
  caretStart: number;
  /** Raw offset for the caret after the Delete key or an insert. */
  caretEnd: number;
}

const BODY = ['body'];

const body = (state: TextEditorState) => {
  if (typeof state.body !== 'string') state.body = '';
  return state.body;
};
const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));
const strictlyInside = (r: SuggestionRange, at: number) => r.start < at && at < r.end;

function ensureRecord(state: TextEditorState, me: string, id: string, quote: string) {
  if (!state.comments) state.comments = {};
  if (state.comments[id]) return;
  state.comments[id] = {
    id, author: me, created: Date.now(), text: '', quote, resolved: false, replies: [], kind: 'suggestion',
  };
}

/** Deletes the record of each id that has no `suggest:` mark left. */
export function dropEmpty(state: TextEditorState, ids: Iterable<string>) {
  const live = new Set(Automerge.marks(state as any, BODY).map(m => idOfSuggestMark(m.name)));
  for (const id of ids) {
    if (!live.has(id) && state.comments && id in state.comments) delete state.comments[id];
  }
}

/**
 * Splices `text` in at `from`. Automerge gives text typed strictly inside a
 * mark that mark, so a `del` around the insert is lifted off the new text.
 */
function spliceIn(state: TextEditorState, from: number, text: string, ranges: SuggestionRange[]) {
  Automerge.splice(state as any, BODY, from, 0, text);
  const span = { start: from, end: from + text.length, expand: 'none' as const };
  for (const r of ranges) {
    if (r.kind === 'del' && strictlyInside(r, from)) Automerge.unmark(state as any, BODY, span, suggestMarkName(r.id));
  }
}

/** An Editing-mode insert. */
export function plainInsert(state: TextEditorState, from: number, text: string): void {
  const at = clamp(from, body(state).length);
  // Without a pending suggestion no mark counts: skip reading every mark on each keystroke.
  const pending = Object.values(state.comments ?? {}).some(c => c.kind === 'suggestion' && !c.resolved);
  if (!pending) {
    Automerge.splice(state as any, BODY, at, 0, text);
    return;
  }
  spliceIn(state, at, text, suggestionRanges(state));
}

export function suggestInsert(state: TextEditorState, me: string, from: number, text: string, id?: string): SuggestEdit {
  const at = clamp(from, body(state).length);
  const end = at + text.length;
  const ranges = suggestionRanges(state);
  const edit = { marked: [], removed: [], caretStart: end, caretEnd: end };
  if (!text) return { id: null, ...edit };
  spliceIn(state, at, text, ranges);
  const inserted = { start: at, end };
  // The text inherited the mark of an `ins` it landed in, so it already belongs to that suggestion.
  const host = ranges.find(r => r.kind === 'ins' && strictlyInside(r, at));
  if (host) return { id: host.id, inserted, ...edit };
  const inDel = ranges.some(r => r.kind === 'del' && strictlyInside(r, at));
  const useId = id
    ?? (inDel ? undefined : ranges.find(r => r.author === me && r.start <= at && at <= r.end)?.id)
    ?? crypto.randomUUID();
  Automerge.mark(state as any, BODY, { start: at, end, expand: 'none' }, suggestMarkName(useId), 'ins');
  ensureRecord(state, me, useId, text);
  return { id: useId, inserted, ...edit };
}

/** First own pending range touching `[from, to]`. */
const ownTouching = (ranges: SuggestionRange[], me: string, from: number, to: number) =>
  ranges.find(r => r.author === me && r.start <= to && r.end >= from)?.id;

/** suggestDelete without the record cleanup, so suggestReplace can keep a record it is about to reuse. */
function deleteCore(state: TextEditorState, me: string, from: number, count: number, id: string | undefined, touched: Set<string>): SuggestEdit {
  const text = body(state);
  const start = clamp(from, text.length);
  const to = clamp(start + Math.max(0, count), text.length);
  const ranges = suggestionRanges(state);

  // What covers the text from a position up to the next boundary: own pending `ins` (by id), any `del`, or nothing.
  const classify = (at: number): string => {
    const own = ranges.find(r => r.kind === 'ins' && r.author === me && r.start <= at && at < r.end);
    if (own) return `own:${own.id}`;
    return ranges.some(r => r.kind === 'del' && r.start <= at && at < r.end) ? 'struck' : 'plain';
  };
  const cuts = [...new Set([start, to, ...ranges.flatMap(r => [r.start, r.end]).filter(p => p > start && p < to)])]
    .sort((a, b) => a - b);
  const pieces: Array<{ start: number; end: number; key: string }> = [];
  for (let i = 0; i + 1 < cuts.length; i += 1) {
    const key = classify(cuts[i]);
    const last = pieces[pieces.length - 1];
    if (last && last.key === key) last.end = cuts[i + 1];
    else pieces.push({ start: cuts[i], end: cuts[i + 1], key });
  }

  const plain = pieces.filter(p => p.key === 'plain');
  const useId = plain.length > 0 ? id ?? ownTouching(ranges, me, start, to) ?? crypto.randomUUID() : null;
  const name = useId ? suggestMarkName(useId) : '';
  const removed: SuggestEdit['removed'] = [];
  const marked: Span[] = [];
  // Last to first, so the offsets of earlier pieces stay valid.
  for (const p of [...pieces].reverse()) {
    if (p.key === 'plain') {
      Automerge.mark(state as any, BODY, { start: p.start, end: p.end, expand: 'none' }, name, 'del');
      marked.unshift({ start: p.start, end: p.end });
    } else if (p.key.startsWith('own:')) {
      const insId = p.key.slice(4);
      removed.unshift({ at: p.start, text: text.slice(p.start, p.end), id: insId });
      Automerge.splice(state as any, BODY, p.start, p.end - p.start);
      touched.add(insId);
    }
  }
  // Shift each span by the text removed before it.
  const shift = (at: number) =>
    at - pieces.filter(p => p.key.startsWith('own:') && p.end <= at).reduce((n, p) => n + p.end - p.start, 0);
  for (const s of marked) { s.start = shift(s.start); s.end = shift(s.end); }
  for (const r of removed) r.at = shift(r.at);
  if (useId) ensureRecord(state, me, useId, plain.map(p => text.slice(p.start, p.end)).join(''));
  return { id: useId, marked, removed, caretStart: start, caretEnd: shift(to) };
}

export function suggestDelete(state: TextEditorState, me: string, from: number, count: number, id?: string): SuggestEdit {
  const touched = new Set<string>();
  const edit = deleteCore(state, me, from, count, id, touched);
  dropEmpty(state, touched);
  return edit;
}

/** One suggestion: the old text is struck and the new text goes right after it. */
export function suggestReplace(state: TextEditorState, me: string, from: number, count: number, text: string): SuggestEdit {
  const len = body(state).length;
  const start = clamp(from, len);
  const to = clamp(start + Math.max(0, count), len);
  const id = ownTouching(suggestionRanges(state), me, start, to) ?? crypto.randomUUID();
  const touched = new Set<string>();
  const del = deleteCore(state, me, start, to - start, id, touched);
  // Nothing newly struck and the caret inside a `del`: the new text gets its own id, as any insert there does.
  const inDel = del.id === null
    && suggestionRanges(state).some(r => r.kind === 'del' && strictlyInside(r, del.caretEnd));
  const ins = suggestInsert(state, me, del.caretEnd, text, inDel ? undefined : id);
  dropEmpty(state, touched);
  return {
    id: del.id ?? ins.id,
    inserted: ins.inserted,
    marked: del.marked,
    removed: del.removed,
    caretStart: del.caretStart,
    caretEnd: ins.caretEnd,
  };
}

/** The record, if it is a pending suggestion. */
function pending(state: TextEditorState, id: string) {
  const rec = state.comments?.[id];
  return rec && rec.kind === 'suggestion' && !rec.resolved ? rec : undefined;
}

/**
 * Accept deletes the `del` text and unmarks the `ins`; reject does the reverse.
 * Concurrent runs converge: each side only unmarks or deletes the same characters.
 */
function close(state: TextEditorState, id: string, outcome: 'accepted' | 'rejected') {
  const rec = pending(state, id);
  if (!rec) return;
  const ranges = suggestionRanges(state).filter(r => r.id === id);
  const text = body(state);
  const closed: { ins?: string; del?: string } = {};
  for (const kind of ['ins', 'del'] as const) {
    const parts = ranges.filter(r => r.kind === kind).map(r => text.slice(r.start, r.end));
    if (parts.length > 0) closed[kind] = parts.join(' … ');
  }
  rec.closed = closed;
  const drop = outcome === 'accepted' ? 'del' : 'ins';
  const name = suggestMarkName(id);
  // Last to first, so the offsets of earlier ranges stay valid.
  for (const r of [...ranges].reverse()) {
    if (r.kind === drop) Automerge.splice(state as any, BODY, r.start, r.end - r.start);
    else Automerge.unmark(state as any, BODY, { start: r.start, end: r.end, expand: 'none' }, name);
  }
  rec.resolved = true;
  rec.outcome = outcome;
}

/**
 * Removes the `del` mark of `id` from `[start, end)`; the text stays. Leaves
 * the record for the caller to drop with dropEmpty. Returns false when no
 * pending `del` of `id` was there.
 */
export function unmarkSuggestion(state: TextEditorState, id: string, start: number, end: number): boolean {
  const name = suggestMarkName(id);
  let hit = false;
  for (const r of suggestionRanges(state)) {
    const from = Math.max(r.start, start);
    const to = Math.min(r.end, end);
    if (r.id !== id || r.kind !== 'del' || from >= to) continue;
    Automerge.unmark(state as any, BODY, { start: from, end: to, expand: 'none' }, name);
    hit = true;
  }
  return hit;
}

/** True when `id` has a record that is no longer a pending suggestion, so it must not be reused. */
export function isClosedSuggestion(state: TextEditorState, id: string): boolean {
  return !!state.comments?.[id] && !pending(state, id);
}

export function acceptSuggestion(state: TextEditorState, id: string): void {
  close(state, id, 'accepted');
}

export function rejectSuggestion(state: TextEditorState, id: string): void {
  close(state, id, 'rejected');
}

/** For a pending suggestion with no marks left. Sets resolved, no outcome. */
export function dismissSuggestion(state: TextEditorState, id: string): void {
  const rec = pending(state, id);
  if (rec) rec.resolved = true;
}
