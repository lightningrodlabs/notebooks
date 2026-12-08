import { describe, it, expect } from 'vitest';
import { suggestDecorationSpecs } from './pm-decorations';
import type { SuggestionRange } from './ranges';
import { docToMarkdown, markdownToDoc } from '../pm-markdown';
import { PmOffsets } from '../pm-offsets';

const range = (over: Partial<SuggestionRange>): SuggestionRange =>
  ({ id: 's1', kind: 'ins', start: 0, end: 3, author: 'A', ...over });
const color = () => 'rgb(1,2,3)';
const style = '--nb-suggest-color: rgb(1,2,3)';
// markdown offset n sits at ProseMirror position n + 1
const toPm = (o: number) => o + 1;

describe('suggestDecorationSpecs', () => {
  it('makes an inline spec with class and color', () => {
    const specs = suggestDecorationSpecs([range({})], null, 'abcdef', toPm, 100, color);
    expect(specs).toEqual([{ type: 'inline', from: 1, to: 4, class: 'nb-suggest-ins', style }]);
  });

  it('marks the active suggestion', () => {
    const specs = suggestDecorationSpecs([range({ kind: 'del' })], 's1', 'abcdef', toPm, 100, color);
    expect(specs[0]).toMatchObject({ class: 'nb-suggest-del nb-suggest-active' });
  });

  it('skips a range that maps to an empty span', () => {
    expect(suggestDecorationSpecs([range({})], null, 'abcdef', () => 5, 100, color)).toEqual([]);
  });

  it('clamps positions to the document', () => {
    const specs = suggestDecorationSpecs([range({ end: 9 })], null, 'abcdefghi', toPm, 6, color);
    expect(specs[0]).toMatchObject({ from: 1, to: 6 });
  });

  it('adds a widget at each line break in the range', () => {
    const specs = suggestDecorationSpecs([range({ kind: 'del', start: 1, end: 5 })], null, 'a\nb\nc', toPm, 100, color);
    expect(specs.filter(s => s.type === 'widget')).toEqual([
      { type: 'widget', pos: 2, class: 'nb-suggest-break nb-suggest-del', style },
      { type: 'widget', pos: 4, class: 'nb-suggest-break nb-suggest-del', style },
    ]);
  });

  it('keeps the widget for a range that is only a line break', () => {
    const specs = suggestDecorationSpecs([range({ start: 1, end: 2 })], null, 'a\nb', () => 4, 100, color);
    expect(specs).toEqual([{ type: 'widget', pos: 4, class: 'nb-suggest-break nb-suggest-ins', style }]);
  });

  it('puts the ¶ of a struck line break after closing markup at the end of the line', () => {
    const body = '**ab**\ncd';
    const doc = markdownToDoc(body);
    const offsets = new PmOffsets(doc, docToMarkdown(doc));
    const specs = suggestDecorationSpecs(
      [range({ kind: 'del', start: 6, end: 7 })], null, body, o => offsets.toPos(o), doc.content.size, color,
    );
    expect(specs.filter(s => s.type === 'widget')).toEqual([
      { type: 'widget', pos: 3, class: 'nb-suggest-break nb-suggest-del', style },
    ]);
    expect(doc.resolve(3).parent.textContent).toBe('ab');
  });
});
