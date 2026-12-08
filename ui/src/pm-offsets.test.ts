import { describe, expect, it } from 'vitest';
import { docToMarkdown, markdownToDoc } from './pm-markdown.js';
import { PmOffsets } from './pm-offsets.js';

const offsetsOf = (text: string) => {
  const doc = markdownToDoc(text);
  return { doc, offsets: new PmOffsets(doc, docToMarkdown(doc)) };
};

/** The text of the textblock holding `pos`, split at `pos` with a `|`. */
const caretIn = (text: string, offset: number) => {
  const { doc, offsets } = offsetsOf(text);
  const $pos = doc.resolve(offsets.toPos(offset));
  const block = $pos.parent.textContent;
  return `${block.slice(0, $pos.parentOffset)}|${block.slice($pos.parentOffset)}`;
};

describe('PmOffsets.toPos', () => {
  it('puts a character offset before that character', () => {
    expect(caretIn('ab\ncd', 0)).toBe('|ab');
    expect(caretIn('ab\ncd', 4)).toBe('c|d');
    expect(caretIn('a **b**', 4)).toBe('a |b');
  });

  it('puts the end of the text at the end of the last block', () => {
    expect(caretIn('ab\ncd', 5)).toBe('cd|');
    expect(caretIn('ab **cd**', 9)).toBe('ab cd|');
  });

  // A line break's offset is where its ¶ is drawn: the end of the block before it.
  it.each([
    ['ab\ncd', 2, 'ab|'],
    ['ab\n\ncd', 3, '|'],             // after an empty line
    ['ab\n\ncd', 2, 'ab|'],
    ['**ab**\ncd', 6, 'ab|'],         // after closing markup
    ['a `b`\ncd', 5, 'a b|'],
    ['[a](u)\ncd', 6, 'a|'],
    ['- a\n- b\ncd', 3, 'a|'],        // inside a list
    ['- a\n- b\ncd', 7, 'b|'],
    ['1. a\n2. b', 4, 'a|'],
    ['> a\n> b\ncd', 3, 'a|'],        // inside a quote
    ['> a\n> b\ncd', 7, 'b|'],
    ['# h\ncd', 3, 'h|'],
  ])('puts the line break in %j at %i at the end of its block', (text, at, caret) => {
    expect(text[at]).toBe('\n');
    expect(caretIn(text, at)).toBe(caret);
  });

  it('puts an offset inside a line prefix at the start of its text', () => {
    expect(caretIn('ab\n- cd', 4)).toBe('|cd');
    expect(caretIn('ab\n**cd**', 4)).toBe('|cd');
  });
});

describe('PmOffsets.toOffset', () => {
  it('is the inverse of toPos at characters and line ends', () => {
    for (const text of ['ab\n\ncd', '**ab**\ncd', '- a\n- b\ncd', '> a\n> b', '# h\n1. x']) {
      const { offsets } = offsetsOf(text);
      for (let at = 0; at <= text.length; at += 1) {
        const pos = offsets.toPos(at);
        expect(offsets.toPos(offsets.toOffset(pos)), `${JSON.stringify(text)} at ${at}`).toBe(pos);
      }
    }
  });

  it('maps a caret to the markdown offset before the next character', () => {
    const { offsets } = offsetsOf('ab\ncd');
    expect(offsets.toOffset(1)).toBe(0); // |ab
    expect(offsets.toOffset(3)).toBe(2); // ab|
    expect(offsets.toOffset(5)).toBe(3); // |cd
  });

  it('maps the end of formatted text to before its closing markup', () => {
    expect(offsetsOf('**ab**').offsets.toOffset(3)).toBe(4);
    expect(offsetsOf('ab **cd** ef').offsets.toOffset(6)).toBe(7); // cd| is inside the bold, as typing there is
  });

  it('maps an empty block to its line', () => {
    const { doc, offsets } = offsetsOf('ab\n\ncd');
    const empty = doc.child(1);
    expect(empty.content.size).toBe(0);
    expect(offsets.toOffset(5)).toBe(3);
  });

  // The rich text editor publishes the caret after each edit: it must use the new doc's maps.
  it('maps the caret after typing at the end of a paragraph only with the new doc', () => {
    const caret = 5; // after typing x into "abc": paragraph start 1, plus four characters
    expect(offsetsOf('abcx').offsets.toOffset(caret)).toBe(4);
    expect(offsetsOf('abc').offsets.toOffset(caret)).not.toBe(4);
  });
});
