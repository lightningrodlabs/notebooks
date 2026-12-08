import { describe, it, expect } from 'vitest';
import * as Automerge from '@automerge/automerge';
import { suggestionRanges, originalText } from './ranges';
import { suggestMarkName } from './types';
import { markName, Comment } from '../comments/types';
import { TextEditorState } from '../grammar';

const rec = (id: string, resolved = false): Comment =>
  ({ id, author: 'a', created: 1, text: '', quote: '', resolved, replies: [], kind: 'suggestion' });

function doc(): Automerge.Doc<TextEditorState> {
  return Automerge.change(Automerge.from<TextEditorState>({ body: 'hello brave world', comments: {} }), s => {
    s.comments!.s1 = rec('s1');
    s.comments!.s2 = rec('s2');
    Automerge.mark(s, ['body'], { start: 6, end: 12, expand: 'none' }, suggestMarkName('s1'), 'ins');
    Automerge.mark(s, ['body'], { start: 0, end: 5, expand: 'none' }, suggestMarkName('s2'), 'del');
  });
}

describe('suggestionRanges', () => {
  it('reads pending ranges in order', () => expect(suggestionRanges(doc())).toEqual([
    { id: 's2', kind: 'del', start: 0, end: 5, author: 'a' },
    { id: 's1', kind: 'ins', start: 6, end: 12, author: 'a' },
  ]));
  it('ignores a mark whose record is resolved', () => {
    const d = Automerge.change(doc(), s => { s.comments!.s1.resolved = true; });
    expect(suggestionRanges(d).map(r => r.id)).toEqual(['s2']);
  });
  it('ignores a mark with no record', () => {
    const d = Automerge.change(doc(), s => {
      Automerge.mark(s, ['body'], { start: 1, end: 3, expand: 'none' }, suggestMarkName('ghost'), 'ins');
    });
    expect(suggestionRanges(d).map(r => r.id)).toEqual(['s2', 's1']);
  });
  it('ignores a record that is not a suggestion', () => {
    const d = Automerge.change(doc(), s => { delete s.comments!.s1.kind; });
    expect(suggestionRanges(d).map(r => r.id)).toEqual(['s2']);
  });
  it('ignores a comment: mark', () => {
    const d = Automerge.change(doc(), s => {
      Automerge.mark(s, ['body'], { start: 1, end: 3, expand: 'none' }, markName('s1'), true);
    });
    expect(suggestionRanges(d)).toHaveLength(2);
  });
  it('works inside Automerge.change', () => {
    let seen: unknown;
    Automerge.change(doc(), s => { seen = suggestionRanges(s).map(r => r.id); });
    expect(seen).toEqual(['s2', 's1']);
  });
  it('returns [] for a plain object that is not an Automerge doc', () => {
    expect(suggestionRanges({ body: 'x', comments: {} })).toEqual([]);
  });
});

describe('originalText', () => {
  it('drops pending ins only', () => expect(originalText(doc())).toBe('hello world'));
});
