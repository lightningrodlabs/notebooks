import { describe, it, expect } from 'vitest';
import { suggestionSummary } from './summary';

describe('suggestionSummary', () => {
  it('names an insertion', () => {
    expect(suggestionSummary({ ins: 'X' })).toBe('Add: “X”');
  });
  it('names a deletion', () => {
    expect(suggestionSummary({ del: 'bc' })).toBe('Delete: “bc”');
  });
  it('names a replacement', () => {
    expect(suggestionSummary({ del: 'bc', ins: 'X' })).toBe('Replace: “bc” with “X”');
  });
  it('reads a text of only line breaks as paragraph', () => {
    expect(suggestionSummary({ ins: '\n\n' })).toBe('Add: paragraph');
    expect(suggestionSummary({ del: '\n' })).toBe('Delete: paragraph');
    expect(suggestionSummary({ del: 'a', ins: '\n' })).toBe('Replace: “a” with paragraph');
  });
  it('cuts each text at 60 characters', () => {
    const long = 'x'.repeat(61);
    const cut = 'x'.repeat(60) + '…';
    expect(suggestionSummary({ ins: long })).toBe(`Add: “${cut}”`);
    expect(suggestionSummary({ ins: 'x'.repeat(60) })).toBe(`Add: “${'x'.repeat(60)}”`);
    expect(suggestionSummary({ del: long, ins: long })).toBe(`Replace: “${cut}” with “${cut}”`);
  });
});
