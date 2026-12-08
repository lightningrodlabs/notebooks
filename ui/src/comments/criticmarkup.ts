import { CommentRange, segments } from './ranges';
import { Comment } from './types';
import { SuggestionRange } from '../suggestions/ranges';

function note(c: Comment, names: Map<string, string>, tag = ''): string {
  const name = (author: string) => names.get(author) ?? author;
  const replies = c.replies.map(r => ` // @${name(r.author)}: ${r.text}`).join('');
  return `{>>@${name(c.author)}${tag}: ${c.text}${replies}<<}`;
}

/**
 * Markdown with comments as CriticMarkup: `{==text==}{>>@author: comment<<}`.
 * Overlapping comments become adjacent pieces, each carrying every comment
 * that covers it; resolved comments are left out; comments whose text was
 * deleted are appended at the end as detached notes.
 * Pending suggestions become `{++new++}`, `{--old--}` and, for a deletion
 * followed at once by an insertion of one id, `{~~old~>new~~}`. A comment
 * over suggested text stays inside the suggestion's braces.
 */
export function toCriticMarkup(
  body: string,
  records: Comment[],
  ranges: CommentRange[],
  /** Pending suggestions, offsets into `body`. */
  suggestions: SuggestionRange[] = [],
  /** Display name per author key; authors without one show their key. */
  names: Map<string, string> = new Map()
): string {
  // Suggestions are records too, but they are not comments.
  const comments = records.filter(c => c.kind !== 'suggestion');
  const byId = new Map(comments.map(c => [c.id, c]));
  const live = ranges.filter(r => byId.get(r.id) && !byId.get(r.id)!.resolved);
  const segs = segments(live);

  /** body[from, to) with its comment highlights. */
  const span = (from: number, to: number): string => {
    let out = '';
    let pos = from;
    for (const seg of segs) {
      const start = Math.max(seg.start, from);
      const end = Math.min(seg.end, to);
      if (end <= start) continue;
      out += body.slice(pos, start) + `{==${body.slice(start, end)}==}`;
      for (const id of seg.ids) out += note(byId.get(id)!, names);
      pos = end;
    }
    return out + body.slice(pos, to);
  };

  let out = '';
  let pos = 0;
  const sorted = [...suggestions].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 0; i < sorted.length; i += 1) {
    const r = sorted[i];
    if (r.start < pos) continue; // overlapping suggestions: the first one wins
    out += span(pos, r.start);
    const next = sorted[i + 1];
    if (r.kind === 'del' && next && next.kind === 'ins' && next.id === r.id && next.start === r.end) {
      out += `{~~${span(r.start, r.end)}~>${span(next.start, next.end)}~~}`;
      pos = next.end;
      i += 1;
    } else {
      const [open, close] = r.kind === 'ins' ? ['{++', '++}'] : ['{--', '--}'];
      out += open + span(r.start, r.end) + close;
      pos = r.end;
    }
  }
  out += span(pos, body.length);
  const anchored = new Set(ranges.map(r => r.id));
  const orphans = comments.filter(c => !c.resolved && !anchored.has(c.id));
  if (orphans.length > 0) {
    out += '\n\n' + orphans.map(c => note(c, names, ` (detached, was "${c.quote}")`)).join('\n');
  }
  return out;
}
