import { describe, it, expect } from 'vitest';
import * as Automerge from '@automerge/automerge';
import {
  plainInsert, suggestInsert, suggestDelete, suggestReplace, SuggestEdit,
  acceptSuggestion, rejectSuggestion, dismissSuggestion,
} from './ops';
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

  it('is a plain splice when no suggestion is pending', () => {
    let [d] = run(fresh('abcd'), s => plainInsert(s, 2, 'X'));
    expect(d.body).toBe('abXcd');
    expect(marksOf(d)).toEqual([]);
    // A closed suggestion counts for nothing: same result.
    let [e, del] = run(fresh('abcd'), s => suggestDelete(s, A, 0, 4));
    [e] = run(e, s => rejectSuggestion(s, del.id!));
    [e] = run(e, s => plainInsert(s, 2, 'X'));
    expect(e.body).toBe('abXcd');
    expect(marksOf(e)).toEqual([]);
    expect(e.comments![del.id!].resolved).toBe(true);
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

/** Two copies of `doc` with their own actor ids, as two people editing offline. */
function fork(doc: Doc): [Doc, Doc] {
  return [Automerge.clone(doc, { actor: 'aa'.repeat(16) }), Automerge.clone(doc, { actor: 'bb'.repeat(16) })];
}

/** Merges both ways, checks that both sides agree, and returns the merged doc. */
function merge(a: Doc, b: Doc): Doc {
  const ab = Automerge.merge(Automerge.clone(a), b);
  const ba = Automerge.merge(Automerge.clone(b), a);
  expect(ab.body).toBe(ba.body);
  expect(suggestionRanges(ab)).toEqual(suggestionRanges(ba));
  expect(ab.comments).toEqual(ba.comments);
  return ab;
}

const allSuggestMarks = (doc: Doc) => Automerge.marks(doc, ['body']).filter(m => m.name.startsWith('suggest:'));

/** 'abcd' with 'bc' replaced by 'X': body 'abcXd'. */
const replaced = () => run(fresh('abcd'), s => suggestReplace(s, A, 1, 2, 'X'));

describe('accept, reject, dismiss', () => {
  it('accept keeps ins text and removes del text', () => {
    let [d, e] = replaced();
    [d] = run(d, s => acceptSuggestion(s, e.id!));
    expect(d.body).toBe('aXd');
    expect(allSuggestMarks(d)).toEqual([]);
    expect(d.comments![e.id!]).toMatchObject({ resolved: true, outcome: 'accepted', closed: { ins: 'X', del: 'bc' } });
  });

  it('reject removes ins text and keeps del text', () => {
    let [d, e] = replaced();
    [d] = run(d, s => rejectSuggestion(s, e.id!));
    expect(d.body).toBe('abcd');
    expect(allSuggestMarks(d)).toEqual([]);
    expect(d.comments![e.id!]).toMatchObject({ resolved: true, outcome: 'rejected', closed: { ins: 'X', del: 'bc' } });
  });

  it('accept across a line break joins the lines', () => {
    let [d, e] = run(fresh('a\nb'), s => suggestDelete(s, A, 1, 1));
    [d] = run(d, s => acceptSuggestion(s, e.id!));
    expect(d.body).toBe('ab');
    expect(d.comments![e.id!].closed).toEqual({ del: '\n' });
  });

  it('joins several ranges of one kind', () => {
    let [d, del] = run(fresh('abcde'), s => suggestDelete(s, A, 1, 3));
    [d] = run(d, s => plainInsert(s, 2, 'X'));
    [d] = run(d, s => acceptSuggestion(s, del.id!));
    expect(d.body).toBe('aXe');
    expect(d.comments![del.id!].closed).toEqual({ del: 'b … cd' });
  });

  it('accept twice changes nothing more', () => {
    let [d, e] = replaced();
    [d] = run(d, s => acceptSuggestion(s, e.id!));
    const before = Automerge.getHeads(d);
    [d] = run(d, s => acceptSuggestion(s, e.id!));
    [d] = run(d, s => rejectSuggestion(s, e.id!));
    [d] = run(d, s => dismissSuggestion(s, e.id!));
    expect(Automerge.getHeads(d)).toEqual(before);
    expect(d.body).toBe('aXd');
    expect(d.comments![e.id!].outcome).toBe('accepted');
  });

  it('does nothing for a missing record or an ordinary comment', () => {
    let d = Automerge.from<TextEditorState>({
      body: 'ab',
      comments: { c: { id: 'c', author: A, created: 0, text: 'hi', quote: '', resolved: false, replies: [] } },
    });
    const before = Automerge.getHeads(d);
    [d] = run(d, s => { acceptSuggestion(s, 'c'); rejectSuggestion(s, 'c'); dismissSuggestion(s, 'c'); acceptSuggestion(s, 'none'); });
    expect(Automerge.getHeads(d)).toEqual(before);
  });

  it('dismiss resolves a suggestion with no marks', () => {
    let [d, e] = run(fresh('abcd'), s => suggestDelete(s, A, 1, 2));
    [d] = run(d, s => { Automerge.splice(s as any, ['body'], 0, 4); });
    expect(marksOf(d)).toEqual([]);
    [d] = run(d, s => dismissSuggestion(s, e.id!));
    const rec = d.comments![e.id!];
    expect(rec.resolved).toBe(true);
    expect(rec.outcome).toBeUndefined();
    expect(rec.closed).toBeUndefined();
    expect(d.body).toBe('');
  });

  describe('concurrent', () => {
    it('accept + accept of a replacement: new text once', () => {
      const [d0, e] = replaced();
      const [a0, b0] = fork(d0);
      const [a] = run(a0, s => acceptSuggestion(s, e.id!));
      const [b] = run(b0, s => acceptSuggestion(s, e.id!));
      const m = merge(a, b);
      expect(m.body).toBe('aXd');
      expect(allSuggestMarks(m)).toEqual([]);
      expect(m.comments![e.id!]).toMatchObject({ resolved: true, outcome: 'accepted', closed: { ins: 'X', del: 'bc' } });
    });

    it('reject + reject of a replacement: old text once', () => {
      const [d0, e] = replaced();
      const [a0, b0] = fork(d0);
      const [a] = run(a0, s => rejectSuggestion(s, e.id!));
      const [b] = run(b0, s => rejectSuggestion(s, e.id!));
      const m = merge(a, b);
      expect(m.body).toBe('abcd');
      expect(allSuggestMarks(m)).toEqual([]);
      expect(m.comments![e.id!]).toMatchObject({ resolved: true, outcome: 'rejected' });
    });

    it('accept + reject of a lone ins: text gone', () => {
      const [d0, e] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'X'));
      const [a0, b0] = fork(d0);
      const [a] = run(a0, s => acceptSuggestion(s, e.id!));
      const [b] = run(b0, s => rejectSuggestion(s, e.id!));
      const m = merge(a, b);
      expect(m.body).toBe('ab');
      expect(suggestionRanges(m)).toEqual([]);
      expect(m.comments![e.id!]).toMatchObject({ resolved: true, closed: { ins: 'X' } });
    });

    it('accept + reject of a lone del: text gone', () => {
      const [d0, e] = run(fresh('abcd'), s => suggestDelete(s, A, 1, 2));
      const [a0, b0] = fork(d0);
      const [a] = run(a0, s => acceptSuggestion(s, e.id!));
      const [b] = run(b0, s => rejectSuggestion(s, e.id!));
      const m = merge(a, b);
      // Accept deletes 'bc'; reject only unmarks it, so the delete wins.
      expect(m.body).toBe('ad');
      expect(suggestionRanges(m)).toEqual([]);
      expect(m.comments![e.id!]).toMatchObject({ resolved: true, closed: { del: 'bc' } });
    });

    it('accept + reject of a replacement: both gone, closed holds both', () => {
      const [d0, e] = replaced();
      const [a0, b0] = fork(d0);
      const [a] = run(a0, s => acceptSuggestion(s, e.id!));
      const [b] = run(b0, s => rejectSuggestion(s, e.id!));
      const m = merge(a, b);
      expect(m.body).toBe('ad');
      expect(suggestionRanges(m)).toEqual([]);
      expect(m.comments![e.id!]).toMatchObject({ resolved: true, closed: { ins: 'X', del: 'bc' } });
    });

    it('accept while the author extends the ins: late text is plain', () => {
      const [d0, e] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'X'));
      const [a0, b0] = fork(d0);
      const [a] = run(a0, s => acceptSuggestion(s, e.id!));
      const [b, late] = run(b0, s => suggestInsert(s, A, 2, 'Y'));
      expect(late.id).toBe(e.id);
      const m = merge(a, b);
      expect(m.body).toBe('aXYb');
      expect(suggestionRanges(m)).toEqual([]);
      expect(m.comments![e.id!]).toMatchObject({ resolved: true, outcome: 'accepted', closed: { ins: 'X' } });
    });

    it('reject while the author extends the ins: late text stays, plain', () => {
      const [d0, e] = run(fresh('ab'), s => suggestInsert(s, A, 1, 'X'));
      const [a0, b0] = fork(d0);
      const [a] = run(a0, s => rejectSuggestion(s, e.id!));
      const [b, late] = run(b0, s => suggestInsert(s, A, 2, 'Y'));
      expect(late.id).toBe(e.id);
      const m = merge(a, b);
      expect(m.body).toBe('aYb');
      expect(suggestionRanges(m)).toEqual([]);
      expect(m.comments![e.id!]).toMatchObject({ resolved: true, outcome: 'rejected' });
    });

    it('accept while the author extends the del: late struck text stays, plain', () => {
      const [d0, e] = run(fresh('abcd'), s => suggestDelete(s, A, 1, 2));
      const [a0, b0] = fork(d0);
      const [a] = run(a0, s => acceptSuggestion(s, e.id!));
      const [b, late] = run(b0, s => suggestDelete(s, A, 3, 1));
      expect(late.id).toBe(e.id);
      const m = merge(a, b);
      expect(m.body).toBe('ad');
      expect(suggestionRanges(m)).toEqual([]);
      expect(m.comments![e.id!]).toMatchObject({ resolved: true, outcome: 'accepted', closed: { del: 'bc' } });
    });
  });
});
