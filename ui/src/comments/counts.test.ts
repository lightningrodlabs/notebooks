import { describe, it, expect } from 'vitest';
import { countComments, headerLabel } from './counts';
import { Comment } from './types';

const c = (id: string, resolved: boolean): Comment =>
  ({ id, author: 'x', created: 0, text: '', quote: '', resolved, replies: [] });

describe('countComments', () => {
  it('splits open and resolved', () => {
    expect(countComments({ a: c('a', false), b: c('b', true), d: c('d', false) })).toEqual({ open: 2, resolved: 1, suggestions: 0 });
  });
  it('counts pending suggestions apart from comments', () => {
    const pending = { ...c('s', false), kind: 'suggestion' as const };
    const closed = { ...c('t', true), kind: 'suggestion' as const };
    expect(countComments({ a: c('a', false), b: c('b', false), s: pending, t: closed }))
      .toEqual({ open: 2, resolved: 1, suggestions: 1 });
  });
  it('counts a closed suggestion as resolved', () => {
    const accepted = { ...c('s', true), kind: 'suggestion' as const };
    expect(countComments({ s: accepted })).toEqual({ open: 0, resolved: 1, suggestions: 0 });
  });
  it('is zero for no comments', () => {
    expect(countComments(undefined)).toEqual({ open: 0, resolved: 0, suggestions: 0 });
  });
});

describe('headerLabel', () => {
  it('names only the total when nothing is resolved', () => {
    expect(headerLabel({ open: 1, resolved: 0, suggestions: 0 })).toBe('1 comment');
    expect(headerLabel({ open: 2, resolved: 0, suggestions: 0 })).toBe('2 comments');
  });
  it('shows both numbers once anything is resolved', () => {
    expect(headerLabel({ open: 2, resolved: 1, suggestions: 0 })).toBe('2 open · 1 resolved');
    expect(headerLabel({ open: 0, resolved: 3, suggestions: 0 })).toBe('0 open · 3 resolved');
  });
  it('appends the suggestion count', () => {
    expect(headerLabel({ open: 2, resolved: 0, suggestions: 3 })).toBe('2 comments · 3 suggestions');
    expect(headerLabel({ open: 1, resolved: 1, suggestions: 1 })).toBe('1 open · 1 resolved · 1 suggestion');
  });
});
