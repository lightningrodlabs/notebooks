import { describe, it, expect } from 'vitest';
import * as Automerge from '@automerge/automerge';
import { commentsView, commentAt, visibleRanges } from './model';
import { TextEditorState } from '../grammar';
import { Comment, markName } from './types';
import { suggestMarkName } from '../suggestions/types';

const c = (id: string, created: number, resolved = false): Comment =>
  ({ id, author: 'x', created, text: id, quote: 'q', resolved, replies: [] });

function doc(): Automerge.Doc<TextEditorState> {
  return Automerge.change(Automerge.from<TextEditorState>({ body: 'hello world', comments: {} }), s => {
    s.comments!.late = c('late', 3);
    s.comments!.early = c('early', 1);
    s.comments!.orphanB = c('orphanB', 5);
    s.comments!.orphanA = c('orphanA', 4);
    s.comments!.done = c('done', 2, true);
    Automerge.mark(s, ['body'], { start: 6, end: 11, expand: 'none' }, markName('late'), true);
    Automerge.mark(s, ['body'], { start: 0, end: 5, expand: 'none' }, markName('early'), true);
    Automerge.mark(s, ['body'], { start: 2, end: 3, expand: 'none' }, markName('done'), true);
  });
}

describe('commentsView', () => {
  it('orders anchored comments by position, then orphans by creation, hiding resolved', () => {
    const v = commentsView(doc(), false);
    expect(v.map(x => x.id)).toEqual(['early', 'late', 'orphanA', 'orphanB']);
    expect(v[0].range).toEqual({ id: 'early', start: 0, end: 5 });
    expect(v[2].range).toBeNull();
  });
  it('includes resolved comments on request', () => {
    expect(commentsView(doc(), true).map(x => x.id)).toEqual(['early', 'done', 'late', 'orphanA', 'orphanB']);
  });
  it('is empty for a legacy doc', () => {
    expect(commentsView(Automerge.from({ text: ['a'] }) as any, true)).toEqual([]);
  });
});

describe('commentAt', () => {
  const ranges = [{ id: 'outer', start: 0, end: 10 }, { id: 'inner', start: 2, end: 4 }];
  it('picks the innermost range containing the offset', () => {
    expect(commentAt(ranges, 3)).toBe('inner');
    expect(commentAt(ranges, 7)).toBe('outer');
  });
  it('is null outside every range (end is exclusive)', () => {
    expect(commentAt(ranges, 10)).toBeNull();
  });
});

describe('visibleRanges', () => {
  it('drops the ranges of resolved comments when they are hidden', () => {
    expect(visibleRanges(doc(), false).map(r => r.id)).toEqual(['early', 'late']);
    expect(visibleRanges(doc(), true).map(r => r.id)).toEqual(['early', 'done', 'late']);
  });
});

describe('filters in the view model', () => {
  const filtered = (): Automerge.Doc<TextEditorState> =>
    Automerge.change(Automerge.from<TextEditorState>({ body: 'hello world', comments: {} }), s => {
      s.comments!.mine = { ...c('mine', 1), author: 'me' };
      s.comments!.theirs = { ...c('theirs', 2), assignee: { agent: 'me', by: 'x', at: 3 } };
      Automerge.mark(s, ['body'], { start: 0, end: 5, expand: 'none' }, markName('mine'), true);
      Automerge.mark(s, ['body'], { start: 6, end: 11, expand: 'none' }, markName('theirs'), true);
    });
  it('commentsView keeps only matching comments', () => {
    expect(commentsView(filtered(), false, { filter: 'assigned', me: 'me' }).map(x => x.id)).toEqual(['theirs']);
    expect(commentsView(filtered(), false, { filter: 'mine', me: 'me' }).map(x => x.id)).toEqual(['mine']);
    expect(commentsView(filtered(), false, { filter: 'all', me: 'me' }).map(x => x.id)).toEqual(['mine', 'theirs']);
  });
  it('visibleRanges hides the highlights of filtered-out comments', () => {
    expect(visibleRanges(filtered(), false, { filter: 'assigned', me: 'me' }).map(r => r.id)).toEqual(['theirs']);
  });
});

describe('suggestions in the view model', () => {
  const sug = (id: string, created: number, extra: Partial<Comment> = {}): Comment =>
    ({ ...c(id, created), kind: 'suggestion', quote: 'raw', ...extra });
  const sdoc = (): Automerge.Doc<TextEditorState> =>
    Automerge.change(Automerge.from<TextEditorState>({ body: 'hello brave world', comments: {} }), s => {
      s.comments!.cm = c('cm', 1);
      s.comments!.rep = sug('rep', 2);
      s.comments!.old = sug('old', 3, { resolved: true, outcome: 'accepted', closed: { ins: 'new' } });
      Automerge.mark(s, ['body'], { start: 12, end: 17, expand: 'none' }, markName('cm'), true);
      Automerge.mark(s, ['body'], { start: 0, end: 5, expand: 'none' }, suggestMarkName('rep'), 'ins');
      Automerge.mark(s, ['body'], { start: 6, end: 11, expand: 'none' }, suggestMarkName('rep'), 'del');
    });

  it('gives a pending suggestion its range, ranges and summary, sorted among comments', () => {
    const v = commentsView(sdoc(), false);
    expect(v.map(x => x.id)).toEqual(['rep', 'cm']);
    expect(v[0].range).toEqual({ id: 'rep', start: 0, end: 11 });
    expect(v[0].suggestion!.map(r => [r.kind, r.start, r.end])).toEqual([['ins', 0, 5], ['del', 6, 11]]);
    expect(v[0].summary).toBe('Replace: “brave” with “hello”');
    expect(v[1].suggestion).toBeUndefined();
    expect(v[1].summary).toBeUndefined();
  });
  it('builds the summary of a resolved suggestion from closed', () => {
    const v = commentsView(sdoc(), true).find(x => x.id === 'old')!;
    expect(v.summary).toBe('Add: “new”');
    expect(v.suggestion).toEqual([]);
    expect(v.range).toBeNull();
  });
  it('leaves suggestion ranges out of visibleRanges', () => {
    expect(visibleRanges(sdoc(), true).map(r => r.id)).toEqual(['cm']);
  });
});
