import { describe, it, expect } from 'vitest';
import * as Automerge from '@automerge/automerge';
import { encodeHashToBase64 } from '@holochain/client';
import { textEditorGrammar, TextEditorState, TextEditorEphemeralState } from './grammar';
import { cursorToPosition } from './utils';

const me = new Uint8Array(39);
const meB64 = encodeHashToBase64(me);

type Ops = ReturnType<typeof textEditorGrammar.changes>;
type Docs = { state: Automerge.Doc<TextEditorState>; eph: Automerge.Doc<TextEditorEphemeralState> };

function fresh(body = ''): Docs {
  return {
    state: Automerge.from<TextEditorState>({ ...textEditorGrammar.initialState(), body }),
    eph: Automerge.from<TextEditorEphemeralState>({}),
  };
}

/** Mirrors SessionStore.change: both docs change together, grammar sees the proxies. */
function apply(d: Docs, fn: (g: Ops) => void): Docs {
  let eph = d.eph;
  const state = Automerge.change(d.state, s => {
    eph = Automerge.change(eph, e => fn(textEditorGrammar.changes(me, s, e)));
  });
  return { state, eph };
}

describe('text grammar on an Automerge Text', () => {
  it('starts with an empty body and no comments', () => {
    expect(textEditorGrammar.initialState()).toEqual({ body: '' });
  });

  it('inserts at the start and at the end', () => {
    let d = fresh();
    d = apply(d, g => g.insert(0, 'world'));
    d = apply(d, g => g.insert(0, 'hello '));
    d = apply(d, g => g.insert(11, '!'));
    expect(d.state.body).toBe('hello world!');
  });

  it('deletes a middle range', () => {
    let d = fresh('hello world');
    d = apply(d, g => g.delete(5, 6));
    expect(d.state.body).toBe('hello');
  });

  it('clamps an insert past the end', () => {
    let d = fresh('ab');
    d = apply(d, g => g.insert(10, 'c'));
    expect(d.state.body).toBe('abc');
  });

  it('stores a selection as a cursor that follows the text', () => {
    let d = fresh('hello world');
    d = apply(d, g => g.changeSelection(3, 2));
    expect(d.eph[meB64].characterCount).toBe(2);
    expect(cursorToPosition(d.state, d.eph[meB64].cursor)).toBe(3);
    const remote = Automerge.change(d.state, s => Automerge.splice(s, ['body'], 0, 0, 'XX'));
    expect(cursorToPosition(remote, d.eph[meB64].cursor)).toBe(5);
  });

  it('a remote cursor survives deletion of the character it points at', () => {
    let d = fresh('hello world');
    d = apply(d, g => g.changeSelection(6, 0));
    const cursor = d.eph[meB64].cursor;
    const after = Automerge.change(d.state, s => Automerge.splice(s, ['body'], 5, 3));
    expect(cursorToPosition(after, cursor)).toBe(5);
  });

  it('places my cursor after inserted text and at the deletion point', () => {
    let d = fresh('abc');
    d = apply(d, g => g.insert(1, 'XY'));
    expect(cursorToPosition(d.state, d.eph[meB64].cursor)).toBe(3);
    d = apply(d, g => g.delete(0, 2));
    expect(cursorToPosition(d.state, d.eph[meB64].cursor)).toBe(0);
  });

  it('cursorToPosition returns undefined for garbage', () => {
    expect(cursorToPosition(fresh('a').state, 'nope')).toBeUndefined();
  });
});

describe('my cursor after typing at the end of the text', () => {
  it('resolves after the typed text, not onto its last character', () => {
    let d = fresh('fresh');
    d = apply(d, g => g.insert(5, ' '));
    expect(cursorToPosition(d.state, d.eph[meB64].cursor)).toBe(6);
    d = apply(d, g => g.insert(6, 'p'));
    expect(cursorToPosition(d.state, d.eph[meB64].cursor)).toBe(7);
    expect(d.state.body).toBe('fresh p');
  });
  it('a selection ending at the end of the text resolves there', () => {
    let d = fresh('abc');
    d = apply(d, g => g.changeSelection(3, 0));
    expect(cursorToPosition(d.state, d.eph[meB64].cursor)).toBe(3);
  });
});

describe('suggestion operations in the grammar', () => {
  it('suggestInsert records me as author and moves my cursor past the text', () => {
    let d = fresh('ab');
    let id: string | null = null;
    d = apply(d, g => { id = g.suggestInsert(1, 'XY').id; });
    expect(d.state.body).toBe('aXYb');
    expect(d.state.comments![id!]).toMatchObject({ author: meB64, kind: 'suggestion' });
    expect(cursorToPosition(d.state, d.eph[meB64].cursor)).toBe(3);
  });

  it('suggestDelete moves my cursor to the end of the struck text', () => {
    let d = fresh('abcd');
    d = apply(d, g => g.suggestDelete(1, 2));
    expect(d.state.body).toBe('abcd');
    expect(cursorToPosition(d.state, d.eph[meB64].cursor)).toBe(3);
  });

  it('suggestReplace moves my cursor past the new text', () => {
    let d = fresh('abcd');
    d = apply(d, g => g.suggestReplace(1, 2, 'X'));
    expect(d.state.body).toBe('abcXd');
    expect(cursorToPosition(d.state, d.eph[meB64].cursor)).toBe(4);
  });

  it('insert inside a del range is not struck', () => {
    let d = fresh('abcd');
    d = apply(d, g => g.suggestDelete(0, 4));
    d = apply(d, g => g.insert(2, 'X'));
    const dels = Automerge.marks(d.state, ['body']).filter(m => m.value === 'del');
    expect(dels.map(m => [m.start, m.end])).toEqual([[0, 2], [3, 5]]);
  });

  it('acceptSuggestion, rejectSuggestion and dismissSuggestion resolve the record', () => {
    let d = fresh('abcd');
    let id = '';
    d = apply(d, g => { id = g.suggestReplace(1, 2, 'X').id!; });
    d = apply(d, g => g.acceptSuggestion(id));
    expect(d.state.body).toBe('aXd');
    expect(d.state.comments![id]).toMatchObject({ resolved: true, outcome: 'accepted' });

    d = apply(d, g => { id = g.suggestInsert(0, 'Y').id!; });
    d = apply(d, g => g.rejectSuggestion(id));
    expect(d.state.body).toBe('aXd');
    expect(d.state.comments![id]).toMatchObject({ resolved: true, outcome: 'rejected' });

    d = apply(d, g => { id = g.suggestDelete(0, 1).id!; });
    d = apply(d, g => g.dismissSuggestion(id));
    expect(d.state.body).toBe('aXd');
    expect(d.state.comments![id].resolved).toBe(true);
    expect(d.state.comments![id].outcome).toBeUndefined();
  });

  it('deleteComment also removes the suggest mark', () => {
    let d = fresh('abcd');
    let id = '';
    d = apply(d, g => { id = g.suggestReplace(1, 2, 'X').id!; });
    d = apply(d, g => g.deleteComment(id));
    expect(d.state.comments![id]).toBeUndefined();
    expect(Automerge.marks(d.state, ['body'])).toEqual([]);
  });
});

describe('tags in the grammar', () => {
  it('adds without case repeats and removes in any case', async () => {
    const Automerge = await import('@automerge/automerge');
    const { textEditorGrammar } = await import('./grammar');
    const me = new Uint8Array(39);
    let doc = Automerge.from<any>({ body: '' });
    doc = Automerge.change(doc, (s: any) => {
      const g = textEditorGrammar.changes(me as any, s, {});
      g.addTag('Holo'); g.addTag('holo'); g.addTag(' x ');
    });
    expect(doc.tags).toEqual(['Holo', 'x']);
    doc = Automerge.change(doc, (s: any) => textEditorGrammar.changes(me as any, s, {}).removeTag('HOLO'));
    expect(doc.tags).toEqual(['x']);
  });
});
