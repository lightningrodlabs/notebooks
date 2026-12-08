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
