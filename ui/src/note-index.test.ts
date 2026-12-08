import { describe, it, expect } from 'vitest';
import * as Automerge from '@automerge/automerge';
import {
  DERIVE_VERSION,
  NoteEntry,
  NoteIndex,
  NoteIndexBackend,
  NoteIndexStorage,
  RawHead,
  derivedKey,
  deriveNote,
  entryDisplayTitle,
  headOf,
  mergeHeads,
} from './note-index';
import { suggestMarkName } from './suggestions/types';

/** A conductor stand-in: notes with a tip and the state at each tip. */
class FakeBackend implements NoteIndexBackend {
  notes = new Map<string, { archived: boolean; tip: string | null; title: string; states: Record<string, any> }>();

  calls = { heads: 0, documents: [] as string[][], states: [] as string[][] };

  /** Hashes whose state the conductor does not hold yet. */
  missing = new Set<string>();

  add(hash: string, text: string, extra: any = {}, tip: string | null = null) {
    this.notes.set(hash, { archived: false, tip, title: `T-${hash}`, states: { [tip ?? 'initial']: { body: text, ...extra } } });
  }

  commit(hash: string, tip: string, text: string, extra: any = {}) {
    const n = this.notes.get(hash)!;
    n.tip = tip;
    n.states[tip] = { body: text, ...extra };
  }

  async listHeads(): Promise<RawHead[]> {
    this.calls.heads += 1;
    return [...this.notes.entries()].map(([hash, n]) => ({
      hash,
      archived: n.archived,
      workspaces: [{ hash: `ws-${hash}`, name: 'main', tips: n.tip ? [{ commit: n.tip, previous: [], timestamp: 5 }] : [] }],
    }));
  }

  async getDocuments(hashes: string[]) {
    this.calls.documents.push(hashes);
    return hashes.map((hash) => ({ hash, title: this.notes.get(hash)!.title, editorType: 'markdown' as const, author: 'me', created: 1 }));
  }

  async getStates(requests: Array<{ hash: string; tip: string | null }>) {
    this.calls.states.push(requests.map((r) => r.hash));
    return requests
      .filter((r) => !this.missing.has(r.hash))
      .map((r) => ({ ...r, state: this.notes.get(r.hash)!.states[r.tip ?? 'initial'] }));
  }
}

const memory = (initial: NoteEntry[] = []) => {
  const saved = new Map(initial.map((e) => [e.hash, e]));
  const storage: NoteIndexStorage = {
    load: async () => [...saved.values()].map((e) => structuredClone(e)),
    put: async (entries) => entries.forEach((e) => saved.set(e.hash, structuredClone(e))),
    remove: async (hashes) => hashes.forEach((h) => saved.delete(h)),
  };
  return { saved, storage };
};

const build = (backend: FakeBackend, storage?: NoteIndexStorage) => new NoteIndex(backend, storage, { pollMs: 0, stateBatch: 2 });

describe('headOf', () => {
  it('follows main, drops superseded tips, and picks the lowest hash of the rest', () => {
    const head = headOf({
      hash: 'd',
      archived: false,
      workspaces: [
        { hash: 'other', name: 'draft', tips: [{ commit: 'a', previous: [], timestamp: 1 }] },
        {
          hash: 'main',
          name: 'main',
          tips: [
            { commit: 'old', previous: [], timestamp: 1 },
            { commit: 'z', previous: ['old'], timestamp: 3 },
            { commit: 'm', previous: ['old'], timestamp: 2 },
          ],
        },
      ],
    });
    expect(head).toEqual({ hash: 'd', archived: false, workspaceHash: 'main', tip: 'm', modified: 2 });
  });

  it('has no tip for a note with no commits, and prefers the live listing of a note under both tags', () => {
    expect(headOf({ hash: 'd', archived: false, workspaces: [{ hash: 'w', name: 'main', tips: [] }] }).tip).toBeNull();
    const merged = mergeHeads([
      { hash: 'd', archived: true, workspaces: [] },
      { hash: 'd', archived: false, workspaces: [] },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].archived).toBe(false);
  });
});

describe('NoteIndex', () => {
  it('indexes every note: details, text, tags and comments', async () => {
    const backend = new FakeBackend();
    backend.add('a', '# Alpha\nbody', { tags: ['x'], comments: { c1: { id: 'c1', text: 'hi', replies: [] } } });
    backend.add('b', 'plain');
    backend.add('c', '# Gamma');
    const index = build(backend);
    await index.start();

    const a = index.get('a')!;
    expect(a.doc?.title).toBe('T-a');
    expect(a.derived).toEqual({ text: '# Alpha\nbody', title: 'Alpha', tags: ['x'], comments: [{ id: 'c1', text: 'hi', replies: [] }] });
    expect(entryDisplayTitle(a)).toBe('Alpha');
    expect(entryDisplayTitle(index.get('b')!)).toBe('T-b');
    expect(index.all()).toHaveLength(3);
    expect(backend.calls.states.map((b) => b.length)).toEqual([2, 1]);
    expect(index.status.phase).toBe('idle');
  });

  it('derives again only the notes whose tip moved', async () => {
    const backend = new FakeBackend();
    backend.add('a', 'one');
    backend.add('b', 'two');
    const index = build(backend);
    await index.start();
    backend.calls.states = [];
    backend.calls.documents = [];

    await index.refresh();
    expect(backend.calls.states).toEqual([]);
    expect(backend.calls.documents).toEqual([]);

    backend.commit('b', 'tip1', 'two changed', { tags: ['t'] });
    const seen: string[][] = [];
    index.subscribe((changed) => changed.size && seen.push([...changed]));
    await index.refresh();
    expect(backend.calls.states).toEqual([['b']]);
    expect(index.get('b')!.derived!.text).toBe('two changed');
    expect(index.get('b')!.derived!.tags).toEqual(['t']);
    expect(index.get('b')!.modified).toBe(5);
    expect(seen.flat()).toContain('b');
    expect(seen.flat()).not.toContain('a');
  });

  it('starts from the saved index and drops notes that are gone', async () => {
    const backend = new FakeBackend();
    backend.add('a', 'one');
    backend.add('b', 'two');
    const { saved, storage } = memory();
    await build(backend, storage).start();
    expect(saved.size).toBe(2);

    backend.notes.delete('b');
    backend.calls = { heads: 0, documents: [], states: [] };
    const index = build(backend, storage);
    await index.start();
    expect(index.all().map((e) => e.hash)).toEqual(['a']);
    expect(backend.calls.states).toEqual([]);
    expect(backend.calls.documents).toEqual([]);
    expect(saved.has('b')).toBe(false);
  });

  it('derives saved entries again when the derive version changes', async () => {
    const backend = new FakeBackend();
    backend.add('a', 'one');
    const old: NoteEntry = {
      hash: 'a', archived: false, tip: null,
      doc: { title: 'T-a', editorType: 'markdown', author: 'me', created: 1 },
      derived: { text: 'stale', tags: [], comments: [] },
      derivedFrom: `${DERIVE_VERSION - 1}:initial`,
    };
    const index = build(backend, memory([old]).storage);
    await index.start();
    expect(index.get('a')!.derived!.text).toBe('one');
    expect(index.get('a')!.derivedFrom).toBe(derivedKey(null));
  });

  it('keeps a note listed and retries when its state is not held yet', async () => {
    const backend = new FakeBackend();
    backend.add('a', 'one');
    backend.missing.add('a');
    const index = build(backend);
    await index.start();
    expect(index.get('a')!.doc?.title).toBe('T-a');
    expect(index.get('a')!.derived).toBeUndefined();

    backend.missing.clear();
    await index.refresh();
    expect(index.get('a')!.derived!.text).toBe('one');
  });

  it('does nothing while paused, and catches up on resume', async () => {
    const backend = new FakeBackend();
    backend.add('a', 'one');
    const index = build(backend);
    await index.start();
    index.pause();
    backend.add('b', 'two');
    await index.refresh();
    expect(index.get('b')).toBeUndefined();

    index.resume();
    await new Promise((r) => setTimeout(r, 20));
    await index.refresh();
    expect(index.get('b')!.derived!.text).toBe('two');
    index.stop();
  });

  it('rebuilds from nothing: saved entries go and every note is derived again', async () => {
    const backend = new FakeBackend();
    backend.add('a', 'one');
    backend.add('b', 'two');
    const { saved, storage } = memory();
    const index = build(backend, storage);
    await index.start();
    saved.get('a')!.derived!.text = 'wrong';
    index.get('a')!.derived!.text = 'wrong';
    backend.calls = { heads: 0, documents: [], states: [] };

    await index.rebuild();
    expect(backend.calls.documents.flat().sort()).toEqual(['a', 'b']);
    expect(backend.calls.states.flat().sort()).toEqual(['a', 'b']);
    expect(index.get('a')!.derived!.text).toBe('one');
    expect(saved.get('a')!.derived!.text).toBe('one');
  });

  it('stays held until every pause has its resume', async () => {
    const backend = new FakeBackend();
    backend.add('a', 'one');
    const index = build(backend);
    await index.start();
    index.pause();
    index.pause();
    index.resume();
    backend.add('b', 'two');
    await index.refresh();
    expect(index.get('b')).toBeUndefined();
    index.resume();
    await new Promise((r) => setTimeout(r, 20));
    await index.refresh();
    expect(index.get('b')).toBeDefined();
    index.stop();
  });

  it('drops a list read while a pause began, so a note between two tags is not removed', async () => {
    const backend = new FakeBackend();
    backend.add('a', 'one');
    const index = build(backend);
    await index.start();
    const list = backend.listHeads.bind(backend);
    backend.listHeads = async () => {
      index.pause(); // an archive starts while the list is read
      return (await list()).filter((h) => h.hash !== 'a');
    };
    await index.refresh();
    expect(index.get('a')).toBeDefined();
    index.stop();
  });

  it('lets callers that wait for the list go on when the refresh fails', async () => {
    const backend = new FakeBackend();
    backend.listHeads = async () => { throw new Error('no conductor'); };
    const index = build(backend);
    await index.start();
    await index.listed;
    expect(index.all()).toEqual([]);
    expect(index.status.error).toContain('no conductor');
  });

  it('follows archive and restore', async () => {
    const backend = new FakeBackend();
    backend.add('a', 'one');
    const index = build(backend);
    await index.start();
    index.setArchived('a', true);
    expect(index.get('a')!.archived).toBe(true);
    backend.notes.get('a')!.archived = true;
    await index.refresh();
    expect(index.get('a')!.archived).toBe(true);
    expect(index.get('a')!.derived!.text).toBe('one');
  });
});

describe('live notes', () => {
  it('shows an open note as its session has it, without saving that', async () => {
    const backend = new FakeBackend();
    backend.add('a', 'committed');
    const { saved, storage } = memory();
    const index = build(backend, storage);
    await index.start();

    const seen: string[] = [];
    index.subscribe((changed) => seen.push(...changed));
    index.setLive('a', { body: 'typing now', tags: ['t'], comments: { c: { id: 'c', replies: [] } as any } });
    expect(index.get('a')!.derived!.text).toBe('typing now');
    expect(index.all()[0].derived!.comments).toHaveLength(1);
    expect(seen).toEqual(['a']);

    await index.refresh();
    expect(index.get('a')!.derived!.text).toBe('typing now');
    expect(saved.get('a')!.derived!.text).toBe('committed');

    index.clearLive('a');
    expect(index.get('a')!.derived!.text).toBe('committed');
  });
});

describe('deriveNote with a pending suggestion', () => {
  it('keeps the raw text for search and titles from the original text', () => {
    const doc = Automerge.change(Automerge.from<any>({ body: '# Old New\ntext', comments: {} }), (s: any) => {
      s.comments.s1 = { id: 's1', author: 'a', created: 1, text: '', quote: '', resolved: false, replies: [], kind: 'suggestion' };
      Automerge.mark(s, ['body'], { start: 5, end: 9, expand: 'none' }, suggestMarkName('s1'), 'ins');
    });
    const derived = deriveNote(doc);
    expect(derived.text).toBe('# Old New\ntext');
    expect(derived.title).toBe('Old');
    const entry: NoteEntry = { hash: 'a', archived: false, tip: null, doc: { title: 'T', editorType: 'markdown', author: 'me', created: 1 }, derived };
    expect(entryDisplayTitle(entry)).toBe('Old');
  });
});

describe('deriveNote with a plain state', () => {
  it('titles from the given original text, not the raw body', () => {
    const derived = deriveNote({ body: '# Old New\ntext' }, '# Old\ntext');
    expect(derived.text).toBe('# Old New\ntext');
    expect(derived.title).toBe('Old');
  });
});
