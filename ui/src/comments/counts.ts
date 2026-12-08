import { Comment } from './types';

export interface CommentCounts {
  open: number;
  resolved: number;
  /** Pending suggestions. `open` and `resolved` count ordinary comments only. */
  suggestions: number;
}

export function countComments(comments: Record<string, Comment> | undefined): CommentCounts {
  let open = 0;
  let resolved = 0;
  let suggestions = 0;
  for (const c of Object.values(comments ?? {})) {
    if (c.kind === 'suggestion') {
      if (!c.resolved) suggestions += 1;
    } else if (c.resolved) resolved += 1;
    else open += 1;
  }
  return { open, resolved, suggestions };
}

/** Margin header text: both numbers once anything is resolved, so flipping the switch never changes it. */
export function headerLabel({ open, resolved, suggestions }: CommentCounts): string {
  const base = resolved === 0 ? (open === 1 ? '1 comment' : `${open} comments`) : `${open} open · ${resolved} resolved`;
  if (suggestions === 0) return base;
  return `${base} · ${suggestions === 1 ? '1 suggestion' : `${suggestions} suggestions`}`;
}
