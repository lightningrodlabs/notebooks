import * as Automerge from '@automerge/automerge';
import { Comment } from '../comments/types';
import { SuggestKind, idOfSuggestMark } from './types';

export interface SuggestionRange {
  id: string;
  kind: SuggestKind;
  /** Offsets into the markdown body. */
  start: number;
  end: number;
  /** AgentPubKeyB64 */
  author: string;
}

export type DocLike = { body?: string; comments?: Record<string, Comment> };

/**
 * Pending suggestions only, sorted by start then end. A mark counts while its
 * record exists, is a suggestion and is not resolved. Works on a frozen doc
 * and inside Automerge.change.
 */
export function suggestionRanges(doc: DocLike): SuggestionRange[] {
  if (typeof doc.body !== 'string' || !Automerge.isAutomerge(doc)) return [];
  const out: SuggestionRange[] = [];
  for (const m of Automerge.marks(doc as any, ['body'])) {
    const id = idOfSuggestMark(m.name);
    if (id === null || (m.value !== 'ins' && m.value !== 'del')) continue;
    const rec = doc.comments?.[id];
    if (!rec || rec.kind !== 'suggestion' || rec.resolved) continue;
    out.push({ id, kind: m.value, start: m.start, end: m.end, author: rec.author });
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** `body` without the pending `ins` ranges. */
export function originalText(doc: DocLike): string {
  const body = typeof doc.body === 'string' ? doc.body : '';
  let out = '';
  let at = 0;
  for (const r of suggestionRanges(doc)) {
    if (r.kind !== 'ins') continue;
    if (r.start > at) out += body.slice(at, r.start);
    at = Math.max(at, r.end);
  }
  return out + body.slice(at);
}
