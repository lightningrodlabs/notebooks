import * as Automerge from '@automerge/automerge';
import type { TextEditorState } from '../grammar';
import { cursorToPosition } from '../utils';
import {
  Span, SuggestEdit, dropEmpty, isClosedSuggestion, suggestDelete, suggestInsert, unmarkSuggestion,
} from './ops';
import { suggestionRanges } from './ranges';

type Cursor = Automerge.Cursor;
type Change = (fn: (state: TextEditorState, me: string) => void) => void;

/** A run of characters, held by its first and last character so text typed at either edge stays out. */
interface Run { first: Cursor; last: Cursor }

/**
 * Suggested text. While it is in the body, `first` and `last` hold it. Once
 * it is gone, `first` holds the character that followed it, so it resolves to
 * the gap it left. (A cursor on a deleted character can resolve to the wrong
 * side of text put back near it.)
 */
interface Piece { id: string; text: string; first: Cursor; last?: Cursor }

/**
 * One suggestion edit. On the undo stack it is applied; on the redo stack it
 * is undone. Each part holds only what the last undo or redo really did.
 */
interface Step {
  inserted?: Piece;
  marked?: { id: string; runs: Run[] };
  /** Own pending text the edit really deleted. */
  removed: Piece[];
}

const BODY = ['body'];

function cursorAt(doc: TextEditorState, index: number, move: 'before' | 'after'): Cursor | undefined {
  try {
    return Automerge.getCursor(doc as any, BODY, index, move);
  } catch (e) {
    return undefined;
  }
}

const positionOf = (doc: TextEditorState, cursor: Cursor) => cursorToPosition(doc as any, cursor);

function runAt(doc: TextEditorState, span: Span): Run | undefined {
  if (span.end <= span.start) return undefined;
  const first = cursorAt(doc, span.start, 'after');
  const last = cursorAt(doc, span.end - 1, 'before');
  return first && last ? { first, last } : undefined;
}

function spanOf(doc: TextEditorState, run: Run): Span | undefined {
  const start = positionOf(doc, run.first);
  const last = positionOf(doc, run.last);
  if (start === undefined || last === undefined || last < start) return undefined;
  return { start, end: last + 1 };
}

/** The text at `span`, owned by the pending `ins` actually on it (not always the edit's id). */
function pieceAt(doc: TextEditorState, span: Span): Piece | undefined {
  const owner = suggestionRanges(doc)
    .find(r => r.kind === 'ins' && r.start <= span.start && span.end <= r.end);
  const run = runAt(doc, span);
  if (!owner || !run) return undefined;
  return { id: owner.id, text: (doc.body ?? '').slice(span.start, span.end), ...run };
}

/** Where the piece is, if it is still in the body, unchanged and still pending `ins` of its id. */
function findPiece(doc: TextEditorState, piece: Piece): Span | undefined {
  if (!piece.last) return undefined;
  const span = spanOf(doc, { first: piece.first, last: piece.last });
  if (!span || (doc.body ?? '').slice(span.start, span.end) !== piece.text) return undefined;
  const covered = suggestionRanges(doc)
    .some(r => r.id === piece.id && r.kind === 'ins' && r.start <= span.start && span.end <= r.end);
  return covered ? span : undefined;
}

/** Deletes the piece's text at `span` and returns it with only its gap anchor; undefined if no anchor. */
function cut(state: TextEditorState, piece: Piece, span: Span): Piece | undefined {
  Automerge.splice(state as any, BODY, span.start, span.end - span.start);
  const first = cursorAt(state, span.start, 'after');
  return first ? { id: piece.id, text: piece.text, first } : undefined;
}

const isEmpty = (step: Step) => !step.inserted && !step.marked && step.removed.length === 0;

function stepOf(doc: TextEditorState, edit: SuggestEdit): Step | undefined {
  const step: Step = { removed: [] };
  if (edit.inserted) step.inserted = pieceAt(doc, edit.inserted);
  if (edit.id) {
    const runs = edit.marked.map(s => runAt(doc, s)).filter((r): r is Run => !!r);
    if (runs.length > 0) step.marked = { id: edit.id, runs };
  }
  for (const r of edit.removed) {
    const first = cursorAt(doc, r.at, 'after');
    if (first) step.removed.push({ id: r.id, text: r.text, first });
  }
  return isEmpty(step) ? undefined : step;
}

/** Undoes a step: deletes its inserted text, unmarks its runs, puts back own text it deleted. */
function revert(state: TextEditorState, me: string, step: Step): Step {
  const out: Step = { removed: [] };
  // Records are dropped at the end, so a later part still finds the record an earlier part emptied.
  const touched = new Set<string>();
  const ins = step.inserted;
  const insSpan = ins && findPiece(state, ins);
  if (ins && insSpan) {
    out.inserted = cut(state, ins, insSpan);
    touched.add(ins.id);
  }
  if (step.marked) {
    const { id } = step.marked;
    const runs = step.marked.runs.filter(run => {
      const span = spanOf(state, run);
      return !!span && unmarkSuggestion(state, id, span.start, span.end);
    });
    if (runs.length > 0) {
      out.marked = { id, runs };
      touched.add(id);
    }
  }
  for (const p of step.removed) {
    const at = positionOf(state, p.first);
    if (at === undefined || isClosedSuggestion(state, p.id)) continue;
    const edit = suggestInsert(state, me, at, p.text, p.id);
    const piece = edit.inserted && pieceAt(state, edit.inserted);
    if (piece) out.removed.push(piece);
  }
  dropEmpty(state, touched);
  return out;
}

/** Redoes a step, in the order the edit ran: delete own text, strike, insert. */
function reapply(state: TextEditorState, me: string, step: Step): Step {
  const out: Step = { removed: [] };
  const touched = new Set<string>();
  for (const p of step.removed) {
    const span = findPiece(state, p);
    if (!span) continue;
    const anchor = cut(state, p, span);
    if (anchor) out.removed.push(anchor);
    touched.add(p.id);
  }
  if (step.marked && !isClosedSuggestion(state, step.marked.id)) {
    const { id } = step.marked;
    const runs: Run[] = [];
    for (const run of step.marked.runs) {
      const span = spanOf(state, run);
      if (!span) continue;
      const edit = suggestDelete(state, me, span.start, span.end - span.start, id);
      const redone = stepOf(state, { ...edit, inserted: undefined });
      if (redone?.marked) runs.push(...redone.marked.runs);
      if (redone) out.removed.push(...redone.removed);
    }
    if (runs.length > 0) out.marked = { id, runs };
  }
  const ins = step.inserted;
  if (ins && !ins.last && !isClosedSuggestion(state, ins.id)) {
    const at = positionOf(state, ins.first);
    const edit = at === undefined ? undefined : suggestInsert(state, me, at, ins.text, ins.id);
    out.inserted = edit?.inserted && pieceAt(state, edit.inserted);
  }
  dropEmpty(state, touched);
  return out;
}

/**
 * Undo and redo of suggestion edits, shared by both editors. Undo works on
 * suggestion marks, not text: undoing a suggested delete unmarks the text
 * rather than inserting it again. Positions are Automerge cursors, so edits
 * by other people in between do not shift them. A step whose suggestion was
 * accepted or rejected, or whose text changed, does nothing and is skipped.
 */
export class SuggestHistory {
  private done: Step[] = [];

  private undone: Step[] = [];

  /** Call after each suggestion edit, with the doc as it is after the edit. Drops the redo tail. */
  record(edit: SuggestEdit, doc: Automerge.Doc<TextEditorState>): void {
    const step = stepOf(doc, edit);
    if (!step) return;
    this.done.push(step);
    this.undone = [];
  }

  /**
   * Each takes a function that runs one slice.change per step tried. A step
   * that does nothing (its suggestion was closed by someone else) is dropped
   * and the next one is tried, so the keypress is not lost. Returns false
   * when no step did anything.
   */
  undo(change: Change): boolean {
    return this.move(change, this.done, this.undone, revert);
  }

  redo(change: Change): boolean {
    return this.move(change, this.undone, this.done, reapply);
  }

  /** For the toolbar's undo and redo buttons. */
  get canUndo(): boolean {
    return this.done.length > 0;
  }

  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  clear(): void {
    this.done = [];
    this.undone = [];
  }

  private move(
    change: Change, from: Step[], to: Step[],
    apply: (state: TextEditorState, me: string, step: Step) => Step,
  ): boolean {
    for (let step = from.pop(); step; step = from.pop()) {
      const current = step;
      let next: Step | undefined;
      change((state, me) => { next = apply(state, me, current); });
      if (next && !isEmpty(next)) {
        to.push(next);
        return true;
      }
    }
    return false;
  }
}
