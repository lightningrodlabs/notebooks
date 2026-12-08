import * as Automerge from '@automerge/automerge';
import { TextEditorState } from '../grammar';
import { CommentRange, commentRanges } from './ranges';
import { Comment } from './types';
import { SuggestionRange, suggestionRanges } from '../suggestions/ranges';
import { suggestionSummary } from '../suggestions/summary';
import { CommentFilter, matchesFilter } from './filters';

export interface FilterOptions {
  filter: CommentFilter;
  /** AgentPubKeyB64 of the viewer */
  me: string;
}

export interface CommentView extends Comment {
  /** Current range in the body, or null when the commented text was deleted. */
  range: CommentRange | null;
  /** Suggestions only: the pending ranges, in order. Empty for a closed or detached one. */
  suggestion?: SuggestionRange[];
  /** Suggestions only: suggestionSummary of the current ranges, or of `closed` when resolved. */
  summary?: string;
}

/** The inserted and struck text of a suggestion's pending ranges. */
function pendingParts(body: string, ranges: SuggestionRange[]): { ins?: string; del?: string } {
  const text = (kind: 'ins' | 'del') => ranges.filter(r => r.kind === kind).map(r => body.slice(r.start, r.end)).join('');
  return { ins: text('ins'), del: text('del') };
}

/** Comments in margin order: anchored ones by position, then orphans by creation time. */
export function commentsView(doc: Automerge.Doc<TextEditorState>, showResolved: boolean, filter?: FilterOptions): CommentView[] {
  const records = doc.comments ? Object.values(doc.comments) : [];
  const ranges = new Map(commentRanges(doc).map(r => [r.id, r]));
  const pending = new Map<string, SuggestionRange[]>();
  for (const r of suggestionRanges(doc)) pending.set(r.id, [...(pending.get(r.id) ?? []), r]);
  const body = typeof doc.body === 'string' ? doc.body : '';
  const toView = (c: Comment): CommentView => {
    const view: CommentView = { ...c, replies: [...c.replies], range: ranges.get(c.id) ?? null };
    if (c.kind !== 'suggestion') return view;
    const mine = pending.get(c.id) ?? [];
    view.suggestion = mine;
    view.range = mine.length ? { id: c.id, start: mine[0].start, end: Math.max(...mine.map(r => r.end)) } : null;
    view.summary = suggestionSummary(c.resolved ? c.closed ?? {} : pendingParts(body, mine));
    return view;
  };
  const views: CommentView[] = records
    .filter(c => showResolved || !c.resolved)
    .filter(c => !filter || matchesFilter(c, filter.filter, filter.me))
    .map(toView);
  return views.sort((a, b) => {
    if (a.range && b.range) return a.range.start - b.range.start || a.range.end - b.range.end;
    if (a.range) return -1;
    if (b.range) return 1;
    return a.created - b.created;
  });
}

/** The ranges to paint: resolved comments only count while they are shown. */
export function visibleRanges(doc: Automerge.Doc<TextEditorState>, showResolved: boolean, filter?: FilterOptions): CommentRange[] {
  const records = doc.comments ?? {};
  return commentRanges(doc).filter(r => {
    const c = records[r.id];
    if (!c) return !filter; // a mark whose record has not synced yet
    if (!showResolved && c.resolved) return false;
    return !filter || matchesFilter(c, filter.filter, filter.me);
  });
}

/** The innermost (shortest) comment range containing `offset`, or null. */
export function commentAt(ranges: CommentRange[], offset: number): string | null {
  let best: CommentRange | null = null;
  for (const r of ranges) {
    if (r.start <= offset && offset < r.end && (!best || r.end - r.start < best.end - best.start)) best = r;
  }
  return best ? best.id : null;
}
