import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection, Transaction } from 'prosemirror-state';
import { setBlockType, toggleMark, wrapIn } from 'prosemirror-commands';
import { wrapInList } from 'prosemirror-schema-list';
import { markdownToDoc, richTextSchema as schema } from '../pm-markdown';
import { changesOnlyText } from './pm-transaction';

/** State on `text` with the selection [from, to). */
const stateOn = (text: string, from: number, to = from) => {
  const state = EditorState.create({ schema, doc: markdownToDoc(text) });
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
};

/** The transaction a command dispatches. */
const run = (state: EditorState, command: (s: EditorState, d: (tr: Transaction) => void) => boolean) => {
  let out: Transaction | undefined;
  command(state, tr => { out = tr; });
  if (!out) throw new Error('command did nothing');
  return out;
};

describe('changesOnlyText', () => {
  it('allows typing, deleting, pasting, Enter and joining paragraphs', () => {
    const s = stateOn('ab\ncd', 2);
    expect(changesOnlyText(s.tr.insertText('x'))).toBe(true);
    expect(changesOnlyText(s.tr.delete(1, 2))).toBe(true);
    expect(changesOnlyText(s.tr.replaceSelectionWith(schema.text('x', [schema.marks.strong.create()])))).toBe(true);
    expect(changesOnlyText(s.tr.split(2))).toBe(true);
    expect(changesOnlyText(s.tr.join(4))).toBe(true);
  });

  it('allows a transaction that changes only the selection', () => {
    const s = stateOn('ab', 1);
    expect(changesOnlyText(s.tr.setSelection(TextSelection.create(s.doc, 2)))).toBe(true);
  });

  it('allows deleting all of a bold word, which keeps bold for the next typed text', () => {
    const s = stateOn('a **bc**', 3, 5);
    const tr = s.tr.deleteSelection();
    expect(tr.storedMarksSet).toBe(true);
    expect(changesOnlyText(tr)).toBe(true);
  });

  it('refuses marks on a selection', () => {
    expect(changesOnlyText(run(stateOn('ab', 1, 3), toggleMark(schema.marks.strong)))).toBe(false);
  });

  it('refuses a stored mark (bold with no selection, for the next typed text)', () => {
    expect(changesOnlyText(run(stateOn('ab', 2), toggleMark(schema.marks.strong)))).toBe(false);
  });

  it('refuses node type changes, wrapping and lists', () => {
    expect(changesOnlyText(run(stateOn('ab', 1), setBlockType(schema.nodes.heading, { level: 1 })))).toBe(false);
    expect(changesOnlyText(run(stateOn('ab', 1), wrapIn(schema.nodes.blockquote)))).toBe(false);
    expect(changesOnlyText(run(stateOn('ab', 1), wrapInList(schema.nodes.bullet_list)))).toBe(false);
  });
});
