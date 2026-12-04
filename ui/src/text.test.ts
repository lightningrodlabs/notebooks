import { describe, it, expect } from 'vitest';
import { textOf } from './text';

describe('textOf', () => {
  it('returns the body', () => {
    expect(textOf({ body: 'ab' })).toBe('ab');
  });
  it('is empty for a missing state or body', () => {
    expect(textOf(undefined)).toBe('');
    expect(textOf({})).toBe('');
  });
});

describe('displayTitleOf', () => {
  it('skips front matter blocks and heading marks', async () => {
    const { displayTitleOf } = await import('./text');
    expect(displayTitleOf('---\ntags: a\n---\n\n---\ntitle: x\n---\n\n# Real title\nbody', 'meta')).toBe('Real title');
    expect(displayTitleOf('## Heading', 'meta')).toBe('Heading');
  });
  it('falls back for blank or rule-only text, and does not mistake a rule for front matter', async () => {
    const { displayTitleOf } = await import('./text');
    expect(displayTitleOf('', 'meta')).toBe('meta');
    expect(displayTitleOf('\n\n---\n', 'meta')).toBe('meta');
    expect(displayTitleOf('---\n\nsome text\n---\n', 'meta')).toBe('meta');
    expect(displayTitleOf('A long opening paragraph.\n\n# Later', 'meta')).toBe('meta');
  });
});
