import { describe, it, expect } from 'vitest';
import { decodeHashFromBase64, encodeHashToBase64 } from '@holochain/client';
import { searchNotes } from './moss-search';
import { NoteEntry } from './note-index';

const dnaHash = new Uint8Array([132, 45, 36, ...new Array(36).fill(1)]);
const hashOf = (n: number) => encodeHashToBase64(new Uint8Array([132, 33, 36, ...new Array(35).fill(0), n]));

function note(n: number, title: string, text: string, extra: Partial<NoteEntry> = {}): NoteEntry {
  return {
    hash: hashOf(n),
    archived: false,
    tip: 'tip',
    modified: n,
    doc: { title, editorType: 'markdown', author: 'a', created: 0 },
    derived: { text, title, tags: [], comments: [] },
    ...extra,
  };
}

const options = { limit: 50, maxMatchesPerHit: 3 };

describe('searchNotes', () => {
  it('returns one hit per matching note with its WAL, name and matches', () => {
    const hits = searchNotes([note(1, 'Plans', 'Plans\nbuy apples and more apples')], 'apple', options, dnaHash);
    expect(hits).toHaveLength(1);
    expect(hits[0].wal).toEqual({ hrl: [dnaHash, decodeHashFromBase64(hashOf(1))] });
    expect(hits[0].assetInfo.name).toBe('Plans');
    expect(hits[0].matches!.map((m) => m.snippet.match)).toEqual(['apple', 'apple']);
    expect(hits[0].matches![0].openContext).toEqual({ reveal: { query: 'apple', offset: 10 } });
    expect(hits[0].matchCount).toBeUndefined();
  });

  it('keeps at most maxMatchesPerHit matches and counts the rest', () => {
    const hits = searchNotes([note(1, 'x', 'a a a a a')], 'a', options, dnaHash);
    expect(hits[0].matches).toHaveLength(3);
    expect(hits[0].matchCount).toBe(5);
  });

  it('leaves out archived notes and notes without a match', () => {
    const hits = searchNotes(
      [note(1, 'one', 'apple'), note(2, 'two', 'pear'), note(3, 'three', 'apple', { archived: true })],
      'apple',
      options,
      dnaHash,
    );
    expect(hits.map((h) => h.assetInfo.name)).toEqual(['one']);
  });

  it('puts title matches first, then the most recently modified', () => {
    const hits = searchNotes(
      [note(1, 'old', 'apple'), note(2, 'new', 'apple'), note(3, 'Apple pie', 'Apple pie')],
      'apple',
      options,
      dnaHash,
    );
    expect(hits.map((h) => h.assetInfo.name)).toEqual(['Apple pie', 'new', 'old']);
  });

  it('returns at most limit hits', () => {
    const notes = [1, 2, 3].map((n) => note(n, `n${n}`, 'apple'));
    expect(searchNotes(notes, 'apple', { ...options, limit: 2 }, dnaHash)).toHaveLength(2);
  });

  it('matches the title of a note whose text is not indexed yet', () => {
    const hits = searchNotes([note(1, 'Apple', '', { derived: undefined })], 'apple', options, dnaHash);
    expect(hits[0].assetInfo.name).toBe('Apple');
    expect(hits[0].matches).toBeUndefined();
  });

  it('keeps the text before a match short, with one ellipsis where it was cut', () => {
    const text = 'x'.repeat(100) + 'apple';
    const before = searchNotes([note(1, 't', text)], 'apple', options, dnaHash)[0].matches![0].snippet.before;
    expect(before.length).toBeLessThanOrEqual(30);
    expect(before).toMatch(/^…x+$/);
  });

  it('finds nothing for an empty query', () => {
    expect(searchNotes([note(1, 't', 'apple')], '', options, dnaHash)).toEqual([]);
  });
});
