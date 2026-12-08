import { describe, it, expect } from 'vitest';
import * as Automerge from '@automerge/automerge';
import { plainInsert, suggestInsert, suggestDelete, suggestReplace, SuggestEdit } from './ops';
import { suggestionRanges } from './ranges';
import { TextEditorState } from '../grammar';

type Doc = Automerge.Doc<TextEditorState>;
const A = 'agentA';
const B = 'agentB';

const fresh = (body: string): Doc => Automerge.from<TextEditorState>({ body });

/** Runs one edit inside Automerge.change and returns the new doc and the edit's result. */
function run<T>(doc: Doc, fn: (s: TextEditorState) => T): [Doc, T] {
  let out!: T;
  const next = Automerge.change(doc, s => { out = fn(s); });
  return [next, out];
}

const marksOf = (doc: Doc) => suggestionRanges(doc).map(({ author: _, ...r }) => r);
const shapes = (doc: Doc) => marksOf(doc).map(({ id: _, ...r }) => r);
const records = (doc: Doc) => Object.keys(doc.comments ?? {});

describe('suggestInsert', () => {
  it('insert adds text and an ins mark', () => {
    const [d, e] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'X'));
    expect(d.body).toBe('aXb');
    expect(shapes(d)).toEqual([{ kind: 'ins', start: 1, end: 2 }]);
    expect(e.inserted).toEqual({ start: 1, end: 2 });
    expect(e.caretEnd).toBe(2);
    const rec = d.comments![e.id!];
    expect(rec).toMatchObject({ id: e.id, author: A, text: '', resolved: false, replies: [], kind: 'suggestion' });
  });

  it('typing on reuses the id', () => {
    let [d, e1] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'X'));
    let e2: SuggestEdit;
    [d, e2] = run(d, s => suggestInsert(s, A, 2, 'Y'));
    expect(e2.id).toBe(e1.id);
    expect(d.body).toBe('aXYb');
    expect(marksOf(d)).toEqual([{ id: e1.id, kind: 'ins', start: 1, end: 3 }]);
    expect(records(d)).toEqual([e1.id]);
  });

  it('typing before own pending text reuses the id', () => {
    let [d, e1] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'X'));
    let e2: SuggestEdit;
    [d, e2] = run(d, s => suggestInsert(s, A, 1, 'W'));
    expect(e2.id).toBe(e1.id);
    expect(marksOf(d)).toEqual([{ id: e1.id, kind: 'ins', start: 1, end: 3 }]);
  });

  it('typing next to another author suggestion gets a new id', () => {
    let [d, e1] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'X'));
    let e2: SuggestEdit;
    [d, e2] = run(d, s => suggestInsert(s, B, 2, 'Y'));
    expect(e2.id).not.toBe(e1.id);
    expect(records(d)).toHaveLength(2);
  });

  it('insert inside another author ins adds no mark', () => {
    let [d, e1] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'XY'));
    let e2: SuggestEdit;
    [d, e2] = run(d, s => suggestInsert(s, B, 2, 'Z'));
    expect(d.body).toBe('aXZYb');
    expect(e2.id).toBe(e1.id);
    expect(e2.inserted).toEqual({ start: 2, end: 3 });
    expect(marksOf(d)).toEqual([{ id: e1.id, kind: 'ins', start: 1, end: 4 }]);
    expect(records(d)).toEqual([e1.id]);
  });

  it('insert inside a del range is not struck', () => {
    let [d, del] = run(fresh('abcd'), s => suggestDelete(s, A, 0, 4));
    let e: SuggestEdit;
    [d, e] = run(d, s => suggestInsert(s, A, 2, 'X'));
    expect(d.body).toBe('abXcd');
    expect(e.id).not.toBe(del.id);
    expect(marksOf(d)).toEqual([
      { id: del.id, kind: 'del', start: 0, end: 2 },
      { id: e.id, kind: 'ins', start: 2, end: 3 },
      { id: del.id, kind: 'del', start: 3, end: 5 },
    ]);
    expect(records(d).sort()).toEqual([del.id, e.id].sort());
  });

  it('insert at the end of own del reuses the id', () => {
    let [d, del] = run(fresh('abcd'), s => suggestDelete(s, A, 1, 2));
    let e: SuggestEdit;
    [d, e] = run(d, s => suggestInsert(s, A, 3, 'X'));
    expect(e.id).toBe(del.id);
    expect(marksOf(d)).toEqual([
      { id: del.id, kind: 'del', start: 1, end: 3 },
      { id: del.id, kind: 'ins', start: 3, end: 4 },
    ]);
  });

  it('multi-line insert is one suggestion', () => {
    const [d, e] = run(fresh(''), s => suggestInsert(s, A, 0, 'x\ny\nz'));
    expect(d.body).toBe('x\ny\nz');
    expect(marksOf(d)).toEqual([{ id: e.id, kind: 'ins', start: 0, end: 5 }]);
    expect(records(d)).toEqual([e.id]);
  });

  it('uses a given id', () => {
    const [d, e] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'X', 'given'));
    expect(e.id).toBe('given');
    expect(marksOf(d)).toEqual([{ id: 'given', kind: 'ins', start: 1, end: 2 }]);
    expect(d.comments!.given.kind).toBe('suggestion');
  });
});

describe('plainInsert', () => {
  it('plainInsert inside a del range is not struck', () => {
    let [d, del] = run(fresh('abcd'), s => suggestDelete(s, A, 0, 4));
    [d] = run(d, s => plainInsert(s, 2, 'X'));
    expect(d.body).toBe('abXcd');
    expect(marksOf(d)).toEqual([
      { id: del.id, kind: 'del', start: 0, end: 2 },
      { id: del.id, kind: 'del', start: 3, end: 5 },
    ]);
  });

  it('plainInsert inside an ins range joins it', () => {
    let [d, ins] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'XY'));
    [d] = run(d, s => plainInsert(s, 2, 'Z'));
    expect(marksOf(d)).toEqual([{ id: ins.id, kind: 'ins', start: 1, end: 4 }]);
  });
});

describe('suggestDelete', () => {
  it('delete marks text and keeps it', () => {
    const [d, e] = run(fresh('abcd'), s => suggestDelete(s, A, 1, 2));
    expect(d.body).toBe('abcd');
    expect(shapes(d)).toEqual([{ kind: 'del', start: 1, end: 3 }]);
    expect(e.marked).toEqual([{ start: 1, end: 3 }]);
    expect(e.removed).toEqual([]);
    expect(d.comments![e.id!]).toMatchObject({ author: A, kind: 'suggestion', resolved: false });
  });

  it('delete of own pending ins really deletes', () => {
    let [d, ins] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'XY'));
    let e: SuggestEdit;
    [d, e] = run(d, s => suggestDelete(s, A, 1, 2));
    expect(d.body).toBe('ab');
    expect(marksOf(d)).toEqual([]);
    expect(records(d)).toEqual([]);
    expect(e.id).toBeNull();
    expect(e.removed).toEqual([{ at: 1, text: 'XY', id: ins.id }]);
  });

  it('delete of part of own pending ins shrinks it', () => {
    let [d, ins] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'XYZ'));
    [d] = run(d, s => suggestDelete(s, A, 2, 1));
    expect(d.body).toBe('aXZb');
    expect(marksOf(d)).toEqual([{ id: ins.id, kind: 'ins', start: 1, end: 3 }]);
    expect(records(d)).toEqual([ins.id]);
  });

  it('delete of another author ins marks it del', () => {
    let [d, ins] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'XY'));
    let e: SuggestEdit;
    [d, e] = run(d, s => suggestDelete(s, B, 1, 2));
    expect(d.body).toBe('aXYb');
    expect(e.id).not.toBe(ins.id);
    expect(marksOf(d)).toHaveLength(2);
    expect(marksOf(d)).toEqual(expect.arrayContaining([
      { id: ins.id, kind: 'ins', start: 1, end: 3 },
      { id: e.id, kind: 'del', start: 1, end: 3 },
    ]));
    expect(records(d)).toHaveLength(2);
  });

  it('delete over already struck text changes nothing', () => {
    let [d, del] = run(fresh('abcd'), s => suggestDelete(s, A, 1, 2));
    const before = Automerge.getHeads(d);
    let e: SuggestEdit;
    [d, e] = run(d, s => suggestDelete(s, B, 1, 2));
    expect(e.id).toBeNull();
    expect(e.marked).toEqual([]);
    expect(marksOf(d)).toEqual([{ id: del.id, kind: 'del', start: 1, end: 3 }]);
    expect(records(d)).toEqual([del.id]);
    expect(Automerge.getHeads(d)).toEqual(before);
  });

  it('delete across own ins and plain text does both', () => {
    let [d, ins] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'X'));
    let e: SuggestEdit;
    [d, e] = run(d, s => suggestDelete(s, A, 0, 3));
    expect(d.body).toBe('ab');
    expect(shapes(d)).toEqual([{ kind: 'del', start: 0, end: 2 }]);
    expect(e.removed).toEqual([{ at: 1, text: 'X', id: ins.id }]);
    expect(e.marked).toEqual([{ start: 0, end: 1 }, { start: 1, end: 2 }]);
    expect(e.caretStart).toBe(0);
    expect(e.caretEnd).toBe(2);
    expect(records(d)).toEqual([e.id]);
  });

  it('delete next to own del extends it', () => {
    let [d, del] = run(fresh('abcd'), s => suggestDelete(s, A, 1, 1));
    let e: SuggestEdit;
    [d, e] = run(d, s => suggestDelete(s, A, 2, 1));
    expect(e.id).toBe(del.id);
    expect(marksOf(d)).toEqual([{ id: del.id, kind: 'del', start: 1, end: 3 }]);
  });

  it('delete across a line break marks the break', () => {
    const [d] = run(fresh('a\nb'), s => suggestDelete(s, A, 0, 3));
    expect(d.body).toBe('a\nb');
    expect(shapes(d)).toEqual([{ kind: 'del', start: 0, end: 3 }]);
  });

  it('caretStart and caretEnd bracket a suggested delete', () => {
    const [, e] = run(fresh('abcd'), s => suggestDelete(s, A, 1, 2));
    expect(e.caretStart).toBe(1);
    expect(e.caretEnd).toBe(3);
  });
});

describe('suggestReplace', () => {
  it('replace uses one id and puts new text after the old', () => {
    const [d, e] = run(fresh('abcd'), s => suggestReplace(s, A, 1, 2, 'X'));
    expect(d.body).toBe('abcXd');
    expect(marksOf(d)).toEqual([
      { id: e.id, kind: 'del', start: 1, end: 3 },
      { id: e.id, kind: 'ins', start: 3, end: 4 },
    ]);
    expect(e.inserted).toEqual({ start: 3, end: 4 });
    expect(e.caretEnd).toBe(4);
    expect(records(d)).toEqual([e.id]);
  });

  it('replace inside own struck text gives the new text a new id', () => {
    let [d, del] = run(fresh('abcde'), s => suggestDelete(s, A, 1, 3));
    let e: SuggestEdit;
    [d, e] = run(d, s => suggestReplace(s, A, 2, 1, 'X'));
    expect(d.body).toBe('abcXde');
    expect(e.id).not.toBe(del.id);
    expect(marksOf(d)).toEqual([
      { id: del.id, kind: 'del', start: 1, end: 3 },
      { id: e.id, kind: 'ins', start: 3, end: 4 },
      { id: del.id, kind: 'del', start: 4, end: 5 },
    ]);
    expect(records(d).sort()).toEqual([del.id, e.id].sort());
  });

  it('replace of own pending ins keeps its record', () => {
    let [d, ins] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'XY'));
    let e: SuggestEdit;
    [d, e] = run(d, s => suggestReplace(s, A, 1, 2, 'Z'));
    expect(d.body).toBe('aZb');
    expect(e.id).toBe(ins.id);
    expect(marksOf(d)).toEqual([{ id: ins.id, kind: 'ins', start: 1, end: 2 }]);
    expect(records(d)).toEqual([ins.id]);
  });
});
