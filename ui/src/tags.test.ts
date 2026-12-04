import { describe, it, expect } from 'vitest';
import { hasAllTags, normalizeTags, parseTags, tagCounts, tagsOf } from './tags';

describe('tags', () => {
  it('normalizes: trims, drops blanks and case-insensitive repeats', () => {
    expect(normalizeTags([' a ', '', 'B', 'A', null, 'b'])).toEqual(['a', 'B']);
  });
  it('parses lists and comma strings', () => {
    expect(parseTags(['x', 'y'])).toEqual(['x', 'y']);
    expect(parseTags('x, y,')).toEqual(['x', 'y']);
    expect(parseTags(undefined)).toEqual([]);
  });
  it('reads a state without tags as none', () => {
    expect(tagsOf({})).toEqual([]);
    expect(tagsOf({ tags: ['a', 3, ' '] })).toEqual(['a']);
  });
  it('filters on every key', () => {
    expect(hasAllTags(['Holo', 'design'], ['holo'])).toBe(true);
    expect(hasAllTags(['Holo'], ['holo', 'design'])).toBe(false);
  });
  it('counts, most used first, with the commonest spelling', () => {
    expect(tagCounts([['Holo', 'a'], ['holo'], ['Holo']])).toEqual([
      { key: 'holo', label: 'Holo', count: 3 },
      { key: 'a', label: 'a', count: 1 },
    ]);
  });
});

describe('tags from front matter', () => {
  it('reads a single number or true/false as one tag, and skips values that are not text', () => {
    expect(parseTags(2024)).toEqual(['2024']);
    expect(parseTags(true)).toEqual(['true']);
    expect(parseTags(['a', 7, { b: 1 }, null, ['c']])).toEqual(['a', '7']);
    expect(parseTags({ a: 1 })).toEqual([]);
  });
});
