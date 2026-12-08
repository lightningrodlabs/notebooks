import { describe, it, expect } from 'vitest';
import * as Automerge from '@automerge/automerge';
import { selectionRanges } from './selections';
import { TextEditorState } from './grammar';

const doc = Automerge.from<TextEditorState>({ body: 'hello world' });
const at = (i: number) => Automerge.getCursor(doc as any, ['body'], i);

describe('selectionRanges', () => {
  it('gives the ranges of other people, forwards and backwards', () => {
    const cursors = {
      me: { cursor: at(0), characterCount: 3 },
      a: { cursor: at(2), characterCount: 3 },
      b: { cursor: at(8), characterCount: -2 },
    };
    expect(selectionRanges(doc, cursors, 'me')).toEqual([
      { agent: 'a', start: 2, end: 5 },
      { agent: 'b', start: 6, end: 8 },
    ]);
  });

  it('skips a bare caret and clamps to the text', () => {
    const cursors = {
      a: { cursor: at(4), characterCount: 0 },
      b: { cursor: at(9), characterCount: 50 },
    };
    expect(selectionRanges(doc, cursors, 'me')).toEqual([{ agent: 'b', start: 9, end: 11 }]);
  });
});
