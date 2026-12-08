import { describe, it, expect } from 'vitest';
import * as Automerge from '@automerge/automerge';
import { textOf } from './text';
import { suggestMarkName } from './suggestions/types';

describe('textOf views', () => {
  const d = Automerge.change(Automerge.from<any>({ body: 'hello brave world', comments: {} }), s => {
    s.comments.s1 = { id: 's1', author: 'a', created: 1, text: '', quote: '', resolved: false, replies: [], kind: 'suggestion' };
    Automerge.mark(s, ['body'], { start: 6, end: 12, expand: 'none' }, suggestMarkName('s1'), 'ins');
  });
  it('raw is the body, original drops pending insertions', () => {
    expect(textOf(d)).toBe('hello brave world');
    expect(textOf(d, 'original')).toBe('hello world');
    expect(textOf(undefined, 'original')).toBe('');
  });
});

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
