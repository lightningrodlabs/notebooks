import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection, Transaction } from 'prosemirror-state';
import { docToMarkdown, markdownToDoc, richTextSchema as schema } from '../pm-markdown';
import { PmOffsets } from '../pm-offsets';
import { textChange } from './editor-change';
import { suggestedChange } from './pm-transaction';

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
  return suggestedChange(old.selection, [tr], before.markdown, after, new PmOffsets(old.doc, before));
};

const backspace = (s: EditorState) => s.tr.delete(s.selection.head - 1, s.selection.head);
const deleteKey = (s: EditorState) => s.tr.delete(s.selection.head, s.selection.head + 1);

describe('textChange', () => {
  it('is the plain diff without a hint', () => {
    expect(textChange('abc', 'axc')).toEqual({ from: 1, to: 2, text: 'x' });
    expect(textChange('abb', 'ab')).toEqual({ from: 2, to: 3, text: '' });
    expect(textChange('ab', 'ab')).toBeNull();
  });

  it('takes the hint when it explains the change', () => {
    expect(textChange('abb', 'ab', { from: 1, to: 2 })).toEqual({ from: 1, to: 2, text: '' });
    expect(textChange('aaaa', 'aaa', { from: 1, to: 3 })).toEqual({ from: 1, to: 3, text: 'a' });
  });

  it('slides the diff toward a hint that does not explain the change', () => {
    // the hint is off (markup between), but the run lets the diff end where it points
    expect(textChange('aaa', 'aa', { from: 0, to: 9 })).toEqual({ from: 0, to: 1, text: '' });
  });

  it('falls back to the diff when the hint is out of range or wrong', () => {
    expect(textChange('abc', 'axc', { from: 5, to: 7 })).toEqual({ from: 1, to: 2, text: 'x' });
    expect(textChange('[a](u)', '[a](u)x', { from: 2, to: 2 })).toEqual({ from: 6, to: 6, text: 'x' });
  });
});

describe('suggestedChange', () => {
  it('Backspace after bold text mid-line: deletes the character before the caret', () => {
    // ab **cd|** ef: pos 6 is after 'd'
    expect(changeOf('ab **cd** ef', 6, 6, backspace)).toEqual({ from: 6, to: 7, text: '', backspace: true });
  });

  it('Backspace in a run of equal letters strikes the one before the caret', () => {
    // abb with the last b struck stays abb in the view; the caret is at ab|b
    expect(changeOf('abb', 3, 3, backspace)).toEqual({ from: 1, to: 2, text: '', backspace: true });
  });

  it('Backspace pressed three times in aaa walks left', () => {
    expect(changeOf('aaa', 4, 4, backspace)).toMatchObject({ from: 2, to: 3, backspace: true });
    expect(changeOf('aaa', 3, 3, backspace)).toMatchObject({ from: 1, to: 2, backspace: true });
    expect(changeOf('aaa', 2, 2, backspace)).toMatchObject({ from: 0, to: 1, backspace: true });
  });

  it('the Delete key in a run strikes the one after the caret', () => {
    expect(changeOf('abb', 2, 2, deleteKey)).toEqual({ from: 1, to: 2, text: '', backspace: false });
  });

  it('typing over a selection in a run replaces that selection', () => {
    const typeA = (s: EditorState) => s.tr.insertText('a');
    expect(changeOf('aaaa', 2, 4, typeA)).toEqual({ from: 1, to: 3, text: 'a', backspace: false });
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
