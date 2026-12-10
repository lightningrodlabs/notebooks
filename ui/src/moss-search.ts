import { decodeHashFromBase64, DnaHash } from '@holochain/client';
import type { SearchHit, SearchMatch, SearchOptions } from '@theweave/api';
import { wrapPathInSvg } from '@holochain-open-dev/elements';
import { mdiNotebook } from '@mdi/js';
import { NoteEntry, entryDisplayTitle } from './note-index';
import { findHits, Reveal, SearchHit as FoundHit } from './search';

/**
 * The longest text Moss shows before a match. Moss cuts a longer one and adds
 * its own ellipsis, which would follow the one `findHits` may have added.
 */
const BEFORE_MAX = 30;

function shortBefore(before: string): string {
  return before.length <= BEFORE_MAX ? before : `…${before.slice(-(BEFORE_MAX - 1))}`;
}

/** What a match's `openContext` holds: the hit for the opened note to select. */
export interface SearchOpenContext {
  reveal: Reveal;
}

function matchOf(h: FoundHit, query: string): SearchMatch {
  const openContext: SearchOpenContext = { reveal: { query, offset: h.offset } };
  return { snippet: { before: shortBefore(h.before), match: h.match, after: h.after }, openContext };
}

/**
 * The notes that match `query`, as Moss search hits: one per note, with the
 * places in its text where the query occurs. Archived notes are left out.
 * Notes whose title matches come first, then the most recently modified.
 */
export function searchNotes(entries: NoteEntry[], query: string, options: SearchOptions, dnaHash: DnaHash): SearchHit[] {
  const q = query.toLowerCase();
  if (!q) return [];
  const found: Array<{ hit: SearchHit; inTitle: boolean; modified: number }> = [];
  for (const entry of entries) {
    if (entry.archived) continue;
    const name = entryDisplayTitle(entry);
    const inTitle = name.toLowerCase().includes(q);
    const { hits, total } = findHits(entry.derived?.text ?? '', query, options.maxMatchesPerHit);
    if (!inTitle && total === 0) continue;
    const hit: SearchHit = {
      wal: { hrl: [dnaHash, decodeHashFromBase64(entry.hash)] },
      assetInfo: { name, icon_src: wrapPathInSvg(mdiNotebook) },
    };
    if (hits.length) {
      hit.matches = hits.map((h) => matchOf(h, query));
    }
    if (total > hits.length) hit.matchCount = total;
    found.push({ hit, inTitle, modified: entry.modified ?? entry.doc?.created ?? 0 });
  }
  return found
    .sort((a, b) => Number(b.inTitle) - Number(a.inTitle) || b.modified - a.modified)
    .slice(0, options.limit)
    .map((f) => f.hit);
}
