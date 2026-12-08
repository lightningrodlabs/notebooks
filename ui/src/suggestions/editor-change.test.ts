import { describe, it, expect } from 'vitest';
import { SuggestEdit } from './ops';
import { caretAfterSuggest, lineBreaks, runSuggestOp, suggestClassName, suggestOpFor } from './editor-change';

const edit = (caretStart: number, caretEnd: number): SuggestEdit =>
  ({ id: 'x', marked: [], removed: [], caretStart, caretEnd });

describe('suggestOpFor', () => {
  it('maps a pure insert to insert', () => {
    expect(suggestOpFor(3, 3, 'ab')).toEqual({ kind: 'insert', from: 3, text: 'ab' });
  });
  it('maps a pure delete to delete', () => {
    expect(suggestOpFor(2, 5, '')).toEqual({ kind: 'delete', from: 2, count: 3 });
  });
  it('maps a delete with text to replace', () => {
    expect(suggestOpFor(2, 5, 'X')).toEqual({ kind: 'replace', from: 2, count: 3, text: 'X' });
  });
  it('treats a line break as text', () => {
    expect(suggestOpFor(1, 1, '\n')).toEqual({ kind: 'insert', from: 1, text: '\n' });
  });
  it('returns null for a change that does nothing', () => {
    expect(suggestOpFor(4, 4, '')).toBeNull();
  });
});

describe('runSuggestOp', () => {
  const calls: unknown[][] = [];
  const ops = {
    suggestInsert: (...a: unknown[]) => { calls.push(['insert', ...a]); return edit(0, 0); },
    suggestDelete: (...a: unknown[]) => { calls.push(['delete', ...a]); return edit(0, 0); },
    suggestReplace: (...a: unknown[]) => { calls.push(['replace', ...a]); return edit(0, 0); },
  };
  it('calls the operation the op names', () => {
    runSuggestOp(ops as any, { kind: 'insert', from: 1, text: 'a' });
    runSuggestOp(ops as any, { kind: 'delete', from: 2, count: 3 });
    runSuggestOp(ops as any, { kind: 'replace', from: 4, count: 1, text: 'b' });
    expect(calls).toEqual([['insert', 1, 'a'], ['delete', 2, 3], ['replace', 4, 1, 'b']]);
  });
});

describe('caretAfterSuggest', () => {
  it('Backspace (caret at the end of the deleted range) uses caretStart', () => {
    expect(caretAfterSuggest(edit(4, 5), { anchor: 5, head: 5 }, { from: 4, to: 5 })).toBe(4);
  });
  it('the Delete key (caret at the start) uses caretEnd', () => {
    expect(caretAfterSuggest(edit(4, 5), { anchor: 4, head: 4 }, { from: 4, to: 5 })).toBe(5);
  });
  it('a selection deleted with either key uses caretEnd', () => {
    expect(caretAfterSuggest(edit(2, 6), { anchor: 2, head: 6 }, { from: 2, to: 6 })).toBe(6);
    expect(caretAfterSuggest(edit(2, 6), { anchor: 6, head: 2 }, { from: 2, to: 6 })).toBe(6);
  });
  it('an insert uses caretEnd', () => {
    expect(caretAfterSuggest(edit(5, 5), { anchor: 3, head: 3 }, { from: 3, to: 3 })).toBe(5);
  });
});

describe('lineBreaks', () => {
  it('lists the offset of each line break inside the range', () => {
    expect(lineBreaks('a\nb\n\nc', 0, 6)).toEqual([1, 3, 4]);
    expect(lineBreaks('a\nb\n\nc', 2, 4)).toEqual([3]);
  });
  it('excludes a break at the range end', () => {
    expect(lineBreaks('ab\ncd', 0, 2)).toEqual([]);
    expect(lineBreaks('ab\ncd', 2, 3)).toEqual([2]);
  });
});

describe('suggestClassName', () => {
  it('names the kind, and active when it is', () => {
    expect(suggestClassName('ins', false)).toBe('nb-suggest-ins');
    expect(suggestClassName('del', true)).toBe('nb-suggest-del nb-suggest-active');
  });
});
