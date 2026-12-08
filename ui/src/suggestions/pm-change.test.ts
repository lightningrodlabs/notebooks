import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection, Transaction } from 'prosemirror-state';
import { docToMarkdown, markdownToDoc, richTextSchema as schema } from '../pm-markdown';
import { PmOffsets } from '../pm-offsets';
import { TextChange, textChange } from './editor-change';
import { splitListItem } from 'prosemirror-schema-list';
import { renumbersOrderedList, suggestedChange } from './pm-transaction';

/**
 * The invariant every change must meet: applied to the old text it gives the
 * new text, and it is minimal (deleted and inserted text share no first and
 * no last character).
 */
const checked = <C extends TextChange | null>(oldText: string, newText: string, change: C): C => {
  expect(change).not.toBeNull();
  const { from, to, text } = change!;
  expect(oldText.slice(0, from) + text + oldText.slice(to)).toBe(newText);
  const deleted = oldText.slice(from, to);
  if (deleted && text) {
    expect(deleted[0]).not.toBe(text[0]);
    expect(deleted[deleted.length - 1]).not.toBe(text[text.length - 1]);
  }
  return change;
};

/** State on `text` with the selection [anchor, head], as ProseMirror positions. */
const stateOn = (text: string, anchor: number, head = anchor) => {
  const state = EditorState.create({ schema, doc: markdownToDoc(text) });
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, anchor, head)));
};

/** What `edit` on `text` becomes in body. */
const changeOf = (text: string, anchor: number, head: number, edit: (s: EditorState) => Transaction) => {
  const old = stateOn(text, anchor, head);
  const tr = edit(old);
  const before = docToMarkdown(old.doc);
  const after = docToMarkdown(tr.doc).markdown;
  return checked(before.markdown, after, suggestedChange(old.selection, [tr], before.markdown, after, new PmOffsets(old.doc, before)));
};

const backspace = (s: EditorState) => s.tr.delete(s.selection.head - 1, s.selection.head);
const deleteKey = (s: EditorState) => s.tr.delete(s.selection.head, s.selection.head + 1);

/** ProseMirror position of markdown offset `at` in the view of `text`. */
const posOf = (text: string, at: number) => {
  const doc = markdownToDoc(text);
  return new PmOffsets(doc, docToMarkdown(doc)).toPos(at);
};

/**
 * Presses `key` `times` on `text`, starting at ProseMirror position `pos`.
 * A struck character stays in the view, so the text never changes; each
 * press starts where the last left the caret. A suggested delete of plain
 * text puts it at the start of the struck text after Backspace (caretStart)
 * and at its end after Delete (caretEnd).
 */
const presses = (text: string, pos: number, key: 'backspace' | 'delete', times: number) => {
  const out = [];
  for (let i = 0; i < times; i += 1) {
    const change = changeOf(text, pos, pos, key === 'backspace' ? backspace : deleteKey)!;
    out.push(change);
    pos = posOf(text, key === 'backspace' ? change.from : change.to);
  }
  return out;
};

describe('textChange', () => {
  it('is the plain diff without a hint', () => {
    expect(checked('abc', 'axc', textChange('abc', 'axc'))).toEqual({ from: 1, to: 2, text: 'x' });
    expect(checked('abb', 'ab', textChange('abb', 'ab'))).toEqual({ from: 2, to: 3, text: '' });
    expect(textChange('ab', 'ab')).toBeNull();
  });

  it('takes the hint when it explains the change', () => {
    expect(checked('abb', 'ab', textChange('abb', 'ab', { from: 1, to: 2 }))).toEqual({ from: 1, to: 2, text: '' });
  });

  it('trims a hint to the minimal change inside it', () => {
    // a hint that takes in markup: strike only the c, not the ** before it
    expect(checked('ab **cd** ef', 'ab **d** ef', textChange('ab **cd** ef', 'ab **d** ef', { from: 3, to: 6 })))
      .toEqual({ from: 5, to: 6, text: '' });
    expect(checked('aaaa', 'aaa', textChange('aaaa', 'aaa', { from: 1, to: 3 }))).toEqual({ from: 2, to: 3, text: '' });
    expect(checked('abc', 'aXYc', textChange('abc', 'aXYc', { from: 0, to: 3 }))).toEqual({ from: 1, to: 2, text: 'XY' });
  });

  it('slides a pure delete toward a hint that does not explain the change', () => {
    expect(checked('aaa', 'aa', textChange('aaa', 'aa', { from: 0, to: 9 }))).toEqual({ from: 0, to: 1, text: '' });
  });

  it('falls back to the diff when the hint is out of range or wrong', () => {
    expect(checked('abc', 'axc', textChange('abc', 'axc', { from: 5, to: 7 }))).toEqual({ from: 1, to: 2, text: 'x' });
    expect(checked('[a](u)', '[a](u)x', textChange('[a](u)', '[a](u)x', { from: 2, to: 2 })))
      .toEqual({ from: 6, to: 6, text: 'x' });
  });
});

describe('suggestedChange', () => {
  // ab **cd** ef: a=1 b=2 ' '=3 c=4 d=5, then ' ' at 6
  it('Backspace after bold text mid-line: deletes the character before the caret', () => {
    expect(changeOf('ab **cd** ef', 6, 6, backspace)).toEqual({ from: 6, to: 7, text: '', backspace: true });
  });

  it('Backspace on the first character of mid-line bold strikes only that character', () => {
    expect(changeOf('ab **cd** ef', 5, 5, backspace)).toEqual({ from: 5, to: 6, text: '', backspace: true });
  });

  it('the Delete key before mid-line bold strikes only its first character', () => {
    expect(changeOf('ab **cd** ef', 4, 4, deleteKey)).toEqual({ from: 5, to: 6, text: '', backspace: false });
  });

  it('the Delete key before the last character of mid-line bold strikes only it', () => {
    expect(changeOf('ab **cd** ef', 5, 5, deleteKey)).toEqual({ from: 6, to: 7, text: '', backspace: false });
  });

  it('deleting the only character of a bold span strikes the span with its markup', () => {
    // The serialization loses the empty span's ** pairs, so the suggestion is
    // to delete "**c**": accepting it leaves "ab  ef", rejecting keeps the bold c.
    expect(changeOf('ab **c** ef', 5, 5, backspace)).toEqual({ from: 3, to: 8, text: '', backspace: true });
  });

  it('Backspace on the first character of link text strikes only that character', () => {
    // x [link](u): x=1 ' '=2 l=3
    expect(changeOf('x [link](u)', 4, 4, backspace)).toEqual({ from: 3, to: 4, text: '', backspace: true });
  });

  it('Backspace on the first character after a link strikes only that character', () => {
    // x [link](u)y: l=3 i n k=6, y=7
    expect(changeOf('x [link](u)y', 8, 8, backspace)).toEqual({ from: 11, to: 12, text: '', backspace: true });
  });

  it('Backspace held in abb walks left, each press from the caret the last one left', () => {
    expect(presses('abb', 4, 'backspace', 3).map(c => [c.from, c.to, c.backspace]))
      .toEqual([[2, 3, true], [1, 2, true], [0, 1, true]]);
  });

  it('Backspace held in aaa walks left the same way', () => {
    expect(presses('aaa', 4, 'backspace', 3).map(c => [c.from, c.to])).toEqual([[2, 3], [1, 2], [0, 1]]);
  });

  it('the Delete key held in a run walks right', () => {
    expect(presses('abb', 2, 'delete', 2).map(c => [c.from, c.to, c.backspace]))
      .toEqual([[1, 2, false], [2, 3, false]]);
  });

  it('typing over a selection in a run gives the minimal change inside the selection', () => {
    const typeA = (s: EditorState) => s.tr.insertText('a');
    // aaaa with [1,3) selected, typed a: one of the two selected a goes
    expect(changeOf('aaaa', 2, 4, typeA)).toEqual({ from: 2, to: 3, text: '', backspace: false });
  });

  it('typing over a selection replaces it', () => {
    const typeX = (s: EditorState) => s.tr.insertText('x');
    expect(changeOf('abcd', 2, 4, typeX)).toEqual({ from: 1, to: 3, text: 'x', backspace: false });
  });

  it('Backspace at the start of a paragraph deletes the line break', () => {
    const join = (s: EditorState) => s.tr.join(4);
    expect(changeOf('ab\ncd', 5, 5, join)).toEqual({ from: 2, to: 3, text: '', backspace: true });
  });

  it('falls back to the diff for a transaction with several steps', () => {
    const two = (s: EditorState) => s.tr.delete(1, 2).delete(2, 3);
    expect(changeOf('abcd', 1, 1, two)).toEqual({ from: 0, to: 3, text: 'b', backspace: false });
  });
});

describe('renumbersOrderedList', () => {
  /** The transaction `edit` makes on `text` with the caret at markdown offset `at`. */
  const run = (text: string, at: number, edit: (s: EditorState) => Transaction | null) => {
    const state = stateOn(text, posOf(text, at));
    const tr = edit(state)!;
    return { renumbers: renumbersOrderedList(state.doc, [tr]), after: docToMarkdown(tr.doc).markdown };
  };
  const enter = (s: EditorState) => {
    let out: Transaction | null = null;
    splitListItem(schema.nodes.list_item)(s, tr => { out = tr; });
    return out;
  };
  /** Deletes the list item holding the caret. */
  const deleteItem = (s: EditorState) => {
    const $pos = s.selection.$head;
    const depth = [...Array($pos.depth + 1).keys()].reverse().find(d => $pos.node(d).type.name === 'list_item')!;
    return s.tr.delete($pos.before(depth), $pos.after(depth));
  };

  it('is true for Enter after the first item of a numbered list', () => {
    expect(run('1. a\n2. b\n3. c', 4, enter)).toEqual({ renumbers: true, after: '1. a\n2. \n3. b\n4. c' });
  });

  it('is true for deleting the middle item of a four-item list', () => {
    expect(run('1. a\n2. b\n3. c\n4. d', 8, deleteItem)).toEqual({ renumbers: true, after: '1. a\n2. c\n3. d' });
  });

  it('is false for an edit inside one item', () => {
    expect(run('1. a\n2. b\n3. c', 8, s => s.tr.insertText('x'))).toEqual({ renumbers: false, after: '1. a\n2. xb\n3. c' });
  });

  it('is false for Enter after the last item, and for a bullet list', () => {
    expect(run('1. a\n2. b', 9, enter).renumbers).toBe(false);
    expect(run('- a\n- b\n- c', 3, enter).renumbers).toBe(false);
  });
});
