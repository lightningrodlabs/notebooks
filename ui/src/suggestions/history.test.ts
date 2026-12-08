import { describe, it, expect } from 'vitest';
import * as Automerge from '@automerge/automerge';
import { suggestInsert, suggestDelete, suggestReplace, acceptSuggestion, SuggestEdit } from './ops';
import { suggestionRanges } from './ranges';
import { SuggestHistory } from './history';
import { TextEditorState } from '../grammar';

type Doc = Automerge.Doc<TextEditorState>;
type Fn = (state: TextEditorState, me: string) => void;
const A = 'agentA';
const B = 'agentB';

const marksOf = (doc: Doc) => suggestionRanges(doc).map(({ author: _, ...r }) => r);
const shapes = (doc: Doc) => marksOf(doc).map(({ id: _, ...r }) => r);
const records = (doc: Doc) => Object.keys(doc.comments ?? {});

/** One participant's doc and history; `remote` applies a change made by someone else on a copy and merges it. */
function session(body: string) {
  const s = {
    doc: Automerge.from<TextEditorState>({ body }, { actor: 'aa'.repeat(16) }),
    history: new SuggestHistory(),
    edit(fn: (state: TextEditorState) => SuggestEdit): SuggestEdit {
      let out!: SuggestEdit;
      s.doc = Automerge.change(s.doc, st => { out = fn(st); });
      s.history.record(out, s.doc);
      return out;
    },
    change(fn: Fn) {
      s.doc = Automerge.change(s.doc, st => fn(st, A));
    },
    undo: () => s.history.undo(fn => s.change(fn)),
    redo: () => s.history.redo(fn => s.change(fn)),
    remote(fn: (state: TextEditorState) => void) {
      const other = Automerge.change(Automerge.clone(s.doc, { actor: 'bb'.repeat(16) }), fn);
      s.doc = Automerge.merge(s.doc, other);
    },
  };
  return s;
}

describe('SuggestHistory', () => {
  it('undo of a suggested delete unmarks and adds no text', () => {
    const s = session('abcd');
    s.edit(st => suggestDelete(st, A, 1, 2));
    expect(shapes(s.doc)).toEqual([{ kind: 'del', start: 1, end: 3 }]);
    expect(s.undo()).toBe(true);
    expect(s.doc.body).toBe('abcd');
    expect(marksOf(s.doc)).toEqual([]);
    expect(records(s.doc)).toEqual([]);
  });

  it('redo marks it again with the same id', () => {
    const s = session('abcd');
    const e = s.edit(st => suggestDelete(st, A, 1, 2));
    s.undo();
    expect(s.redo()).toBe(true);
    expect(s.doc.body).toBe('abcd');
    expect(marksOf(s.doc)).toEqual([{ id: e.id, kind: 'del', start: 1, end: 3 }]);
    expect(s.doc.comments![e.id!]).toMatchObject({ author: A, kind: 'suggestion', resolved: false, quote: 'bc' });
    // And undo again after the redo.
    s.undo();
    expect(marksOf(s.doc)).toEqual([]);
    expect(records(s.doc)).toEqual([]);
  });

  it('undo of a suggested insert removes the text', () => {
    const s = session('ab');
    s.edit(st => suggestInsert(st, A, 1, 'XY'));
    s.undo();
    expect(s.doc.body).toBe('ab');
    expect(marksOf(s.doc)).toEqual([]);
    expect(records(s.doc)).toEqual([]);
  });

  it('redo of a suggested insert puts it back with the same id', () => {
    const s = session('ab');
    const e = s.edit(st => suggestInsert(st, A, 1, 'XY'));
    s.undo();
    s.redo();
    expect(s.doc.body).toBe('aXYb');
    expect(marksOf(s.doc)).toEqual([{ id: e.id, kind: 'ins', start: 1, end: 3 }]);
    s.undo();
    expect(s.doc.body).toBe('ab');
  });

  it('undo of a replace restores the plain text', () => {
    const s = session('abcd');
    s.edit(st => suggestReplace(st, A, 1, 2, 'X'));
    expect(s.doc.body).toBe('abcXd');
    s.undo();
    expect(s.doc.body).toBe('abcd');
    expect(marksOf(s.doc)).toEqual([]);
    expect(records(s.doc)).toEqual([]);
    s.redo();
    expect(s.doc.body).toBe('abcXd');
    expect(shapes(s.doc)).toEqual([{ kind: 'del', start: 1, end: 3 }, { kind: 'ins', start: 3, end: 4 }]);
    expect(new Set(marksOf(s.doc).map(r => r.id)).size).toBe(1);
  });

  it('undo of a replace whose text joined another author suggestion', () => {
    const s = session('abcd');
    const theirs = s.edit(st => suggestInsert(st, B, 2, 'PQ'));   // 'abPQcd'
    s.history.clear();
    // Type over 'bP': both get struck, and 'Z' lands inside B's ins, so it joins B's suggestion.
    const e = s.edit(st => suggestReplace(st, A, 1, 2, 'Z'));       // 'abPZQcd'
    expect(s.doc.body).toBe('abPZQcd');
    expect(e.id).not.toBe(theirs.id);
    expect(marksOf(s.doc)).toContainEqual({ id: theirs.id, kind: 'ins', start: 2, end: 5 });
    s.undo();
    expect(s.doc.body).toBe('abPQcd');
    expect(marksOf(s.doc)).toEqual([{ id: theirs.id, kind: 'ins', start: 2, end: 4 }]);
  });

  it('undo restores own pending text that a delete removed', () => {
    const s = session('ab');
    const ins = s.edit(st => suggestInsert(st, A, 1, 'XY'));
    s.edit(st => suggestDelete(st, A, 1, 2));
    expect(s.doc.body).toBe('ab');
    expect(records(s.doc)).toEqual([]);
    s.undo();
    expect(s.doc.body).toBe('aXYb');
    expect(marksOf(s.doc)).toEqual([{ id: ins.id, kind: 'ins', start: 1, end: 3 }]);
    expect(s.doc.comments![ins.id!]).toMatchObject({ kind: 'suggestion', resolved: false });
    s.redo();
    expect(s.doc.body).toBe('ab');
    expect(records(s.doc)).toEqual([]);
  });

  it('undo after another person accepted does nothing, and says so', () => {
    const s = session('abcd');
    const e = s.edit(st => suggestReplace(st, A, 1, 2, 'X'));
    s.remote(st => acceptSuggestion(st, e.id!));
    expect(s.doc.body).toBe('aXd');
    expect(s.undo()).toBe(false);
    expect(s.doc.body).toBe('aXd');
    expect(s.redo()).toBe(false);
    expect(s.doc.body).toBe('aXd');
  });

  it('undo skips a step another person accepted and undoes the one before it', () => {
    const s = session('abcd');
    s.edit(st => suggestDelete(st, A, 0, 1));
    const e = s.edit(st => suggestReplace(st, A, 2, 1, 'X'));
    s.remote(st => acceptSuggestion(st, e.id!));
    expect(s.doc.body).toBe('abXd');
    expect(s.undo()).toBe(true);
    expect(s.doc.body).toBe('abXd');
    expect(marksOf(s.doc)).toEqual([]);
    expect(s.history.canUndo).toBe(false);
  });

  it('undo after another person edited earlier text hits the right place', () => {
    const s = session('abcd');
    s.edit(st => suggestReplace(st, A, 1, 2, 'X'));
    s.remote(st => suggestInsert(st, B, 0, '123'));
    expect(s.doc.body).toBe('123abcXd');
    s.undo();
    expect(s.doc.body).toBe('123abcd');
    expect(shapes(s.doc)).toEqual([{ kind: 'ins', start: 0, end: 3 }]);
    s.redo();
    expect(s.doc.body).toBe('123abcXd');
    expect(shapes(s.doc)).toEqual([
      { kind: 'ins', start: 0, end: 3 }, { kind: 'del', start: 4, end: 6 }, { kind: 'ins', start: 6, end: 7 },
    ]);
  });

  it('undo of an insert someone else changed does nothing', () => {
    const s = session('ab');
    s.edit(st => suggestInsert(st, A, 1, 'XY'));
    s.remote(st => { Automerge.splice(st as any, ['body'], 2, 1); });
    expect(s.doc.body).toBe('aXb');
    s.undo();
    expect(s.doc.body).toBe('aXb');
  });

  it('a new edit drops the redo tail', () => {
    const s = session('abcd');
    s.edit(st => suggestDelete(st, A, 0, 1));
    s.undo();
    s.edit(st => suggestDelete(st, A, 3, 1));
    expect(s.redo()).toBe(false);
    expect(shapes(s.doc)).toEqual([{ kind: 'del', start: 3, end: 4 }]);
  });

  it('undo and redo return false with nothing to do', () => {
    const s = session('ab');
    expect(s.undo()).toBe(false);
    expect(s.redo()).toBe(false);
  });

  it('a no-op edit adds no step', () => {
    const s = session('ab');
    s.edit(st => suggestInsert(st, A, 1, ''));
    s.edit(st => suggestDelete(st, A, 1, 0));
    expect(s.undo()).toBe(false);
  });

  it('undo goes back one edit at a time', () => {
    const s = session('ab');
    s.edit(st => suggestInsert(st, A, 1, 'X'));
    s.edit(st => suggestInsert(st, A, 2, 'Y'));
    s.undo();
    expect(s.doc.body).toBe('aXb');
    s.undo();
    expect(s.doc.body).toBe('ab');
    s.redo();
    s.redo();
    expect(s.doc.body).toBe('aXYb');
    expect(shapes(s.doc)).toEqual([{ kind: 'ins', start: 1, end: 3 }]);
  });

  it('a cursor from another doc does nothing', () => {
    const s = session('abcd');
    s.edit(st => suggestDelete(st, A, 1, 2));
    s.doc = Automerge.from<TextEditorState>({ body: 'abcd' });
    expect(() => s.undo()).not.toThrow();
    expect(s.doc.body).toBe('abcd');
  });

  it('clear empties both stacks', () => {
    const s = session('abcd');
    s.edit(st => suggestDelete(st, A, 0, 1));
    s.edit(st => suggestDelete(st, A, 2, 1));
    s.undo();
    s.history.clear();
    expect(s.undo()).toBe(false);
    expect(s.redo()).toBe(false);
  });

  it('canUndo and canRedo follow the stacks', () => {
    const s = session('abcd');
    expect([s.history.canUndo, s.history.canRedo]).toEqual([false, false]);
    s.edit(st => suggestDelete(st, A, 1, 1));
    expect([s.history.canUndo, s.history.canRedo]).toEqual([true, false]);
    s.undo();
    expect([s.history.canUndo, s.history.canRedo]).toEqual([false, true]);
    s.history.clear();
    expect([s.history.canUndo, s.history.canRedo]).toEqual([false, false]);
  });
});
