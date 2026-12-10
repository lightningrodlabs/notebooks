import type { EntryHash } from '@holochain/client';
import type { WAL } from '@theweave/api';
import type { Reveal } from './search';

/**
 * The search hit a WAL asks the note to select. Moss puts a search match's
 * `openContext` (see moss-search.ts) into the WAL's context when it opens
 * the hit. The context comes from outside, so its shape is checked.
 */
export function revealOf(wal: WAL | undefined): Reveal | undefined {
  const reveal = (wal?.context as { reveal?: unknown } | undefined)?.reveal as Partial<Reveal> | undefined;
  if (!reveal || typeof reveal.query !== 'string' || !reveal.query) return undefined;
  if (typeof reveal.offset !== 'number' || !Number.isInteger(reveal.offset) || reveal.offset < 0) return undefined;
  return { query: reveal.query, offset: reveal.offset };
}

/**
 * The app view for Moss's main view. Moss attaches a WAL when it opens the
 * tool for something specific, e.g. "Open in Notebooks" on a notification
 * about a note; that note is opened instead of the notes list.
 */
export function mainView(wal: WAL | undefined): { type: 'main' } | { type: 'note'; noteHash: EntryHash; reveal?: Reveal } {
  if (!wal) return { type: 'main' };
  const reveal = revealOf(wal);
  return reveal ? { type: 'note', noteHash: wal.hrl[1], reveal } : { type: 'note', noteHash: wal.hrl[1] };
}
