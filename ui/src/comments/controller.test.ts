import { describe, it, expect } from 'vitest';
import * as Automerge from '@automerge/automerge';
import { TextEditorState } from '../grammar';
import { CommentsController, CommentsHost } from './controller';

const KEY = new Uint8Array([132, 32, 36, ...new Array(36).fill(1)]);

/** A host over a local Automerge doc; `edit` stands in for another peer's change arriving. */
function setup(body: string) {
  let doc = Automerge.from<TextEditorState>({ body, comments: {} });
  const subs = new Set<(d: Automerge.Doc<TextEditorState>) => void>();
  const publish = () => subs.forEach(f => f(doc));
  let selection: { from: number; to: number } | null = null;
  const host = {
    slice: {
      myPubKey: KEY,
      docState: { subscribe: (f: (d: Automerge.Doc<TextEditorState>) => void) => { subs.add(f); f(doc); return () => subs.delete(f); } },
      change: (fn: (s: TextEditorState, eph: object) => void) => { doc = Automerge.change(doc, s => fn(s, {})); publish(); },
    },
    addController() {},
    requestUpdate() {},
    anchorTop: () => 0,
    paint() {},
    paintSuggestions() {},
    commentSelection: () => selection,
  } as unknown as CommentsHost;
  const c = new CommentsController(host);
  c.hostConnected();
  return {
    c,
    doc: () => doc,
    select: (from: number, to: number) => { selection = { from, to }; },
    edit: (fn: (s: TextEditorState) => void) => { doc = Automerge.change(doc, fn); publish(); },
  };
}

/** A pending insertion of 'brave' by someone else: the record plus its `suggest:` mark. */
function withSuggestion() {
  const t = setup('hello brave world');
  const id = 'sug-1';
  const painted: [unknown[], string | null][] = [];
  (t.c as any).host.paintSuggestions = (r: unknown[], a: string | null) => painted.push([r, a]);
  t.edit(s => {
    s.comments![id] = { id, author: 'other', created: 1, text: '', quote: '', resolved: false, replies: [], kind: 'suggestion' } as any;
    Automerge.mark(s, ['body'], { start: 6, end: 11, expand: 'none' }, `suggest:${id}`, 'ins');
  });
  return { t, id, painted };
}

describe('a suggestion', () => {
  it('is painted, gets a card with a summary, and is found by a click', () => {
    const { t, id, painted } = withSuggestion();
    expect(t.c.suggestionRanges).toEqual([{ id, kind: 'ins', start: 6, end: 11, author: 'other' }]);
    expect(painted.at(-1)).toEqual([t.c.suggestionRanges, null]);
    expect(t.c.cards()[0]).toMatchObject({ id, kind: 'suggestion', summary: 'Add: “brave”' });
    expect(t.c.idAt(8)).toBe(id);
    expect(t.c.idAt(0)).toBeNull();
    t.c.activate(id);
    expect(painted.at(-1)![1]).toBe(id);
  });

  it('is accepted through the grammar', () => {
    const { t, id } = withSuggestion();
    t.c.acceptSuggestion(id);
    expect(t.doc().comments![id]).toMatchObject({ resolved: true, outcome: 'accepted' });
    expect(t.doc().body).toBe('hello brave world');
    expect(t.c.suggestionRanges).toEqual([]);
  });

  it('is rejected through the grammar', () => {
    const { t, id } = withSuggestion();
    t.c.rejectSuggestion(id);
    expect(t.doc().comments![id]).toMatchObject({ resolved: true, outcome: 'rejected' });
    expect(t.doc().body).toBe('hello  world');
  });

  it('cannot be deleted while pending, but can once closed', () => {
    const { t, id } = withSuggestion();
    t.c.remove(id);
    expect(t.doc().comments![id]).toBeDefined();
    expect(t.c.suggestionRanges).toHaveLength(1);
    t.c.rejectSuggestion(id);
    t.c.remove(id);
    expect(t.doc().comments![id]).toBeUndefined();
  });

  it('is dismissed once its text is gone', () => {
    const { t, id } = withSuggestion();
    t.edit(s => Automerge.splice(s, ['body'], 6, 5, ''));
    expect(t.c.cards()[0]).toMatchObject({ id, range: null, suggestion: [] });
    t.c.dismissSuggestion(id);
    expect(t.doc().comments![id].resolved).toBe(true);
    expect(t.doc().comments![id].outcome).toBeUndefined();
  });
});

describe('a new comment', () => {
  it('stays out of the doc until saved, then is added over its range', () => {
    const t = setup('hello brave world');
    t.select(6, 11);
    const id = t.c.createFromSelection()!;
    expect(t.doc().comments).toEqual({});
    expect(t.c.cards().map(x => [x.id, x.pending, x.range])).toEqual([[id, true, { id, start: 6, end: 11 }]]);
    expect(t.c.total).toBe(1);

    t.c.setText(id, 'nice', []);
    expect(t.doc().comments![id]).toMatchObject({ text: 'nice', quote: 'brave', mentions: [] });
    expect(t.c.cards().map(x => [x.id, x.pending, x.range])).toEqual([[id, undefined, { id, start: 6, end: 11 }]]);
  });

  it('follows edits made before it is saved', () => {
    const t = setup('hello brave world');
    t.select(6, 11);
    const id = t.c.createFromSelection()!;
    t.edit(s => Automerge.splice(s, ['body'], 0, 0, 'oh, '));
    t.c.setText(id, 'nice');
    expect(t.c.ranges).toEqual([{ id, start: 10, end: 15 }]);
  });

  it('cannot be saved once all of its text is deleted', () => {
    const t = setup('hello brave world');
    t.select(6, 11);
    const id = t.c.createFromSelection()!;
    t.edit(s => Automerge.splice(s, ['body'], 6, 6, ''));
    expect(t.c.cards()[0]).toMatchObject({ id, pending: true, range: null });
    t.c.setText(id, 'nice');
    expect(t.doc().comments).toEqual({});
    expect(t.c.cards()[0].pending).toBe(true);
  });

  it('is dropped on delete without touching the doc', () => {
    const t = setup('hello brave world');
    t.select(0, 5);
    const id = t.c.createFromSelection()!;
    const before = Automerge.getHeads(t.doc());
    t.c.remove(id);
    expect(t.c.cards()).toEqual([]);
    expect(Automerge.getHeads(t.doc())).toEqual(before);
  });
});
