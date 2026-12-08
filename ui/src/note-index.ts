import { createContext } from "@lit/context";
import { Comment } from "./comments/types";
import { EditorType } from "./types";
import { textOf, displayTitleOf } from "./text";
import { tagsOf } from "./tags";

/**
 * The note index: one record per note holding everything the list, search,
 * the tag filter, import and the notification watcher need, so none of them
 * subscribes to a note's live stores.
 *
 * A commit never changes, so what is derived from a note's tip stays valid
 * for as long as that commit is the tip. A refresh asks which tip every note
 * has (one zome call), and derives again only the notes whose tip moved. The
 * index is saved, so a launch starts from the last one instead of deriving
 * every note again.
 */

/**
 * Everything read out of a note's state. To index a new piece of metadata:
 * add it here, fill it in `deriveNote`, and bump DERIVE_VERSION so saved
 * entries are derived again.
 */
export interface NoteDerived {
  text: string;
  /** The title source line, from the text without pending suggestions. */
  title: string;
  tags: string[];
  comments: Comment[];
}

export const DERIVE_VERSION = 2;

/** The one place a note's state is turned into indexed fields. */
/** `originalText` is the text without pending suggestions, for a state that is a plain object with no marks. */
export function deriveNote(state: { body?: string; tags?: unknown; comments?: Record<string, Comment> } | undefined, originalText?: string): NoteDerived {
  return {
    text: textOf(state),
    title: displayTitleOf(originalText ?? textOf(state, 'original'), ''),
    tags: tagsOf(state),
    comments: Object.values(state?.comments ?? {}),
  };
}

/** The parts of a note's Document record, which never change. */
export interface NoteDoc {
  title: string;
  editorType: EditorType;
  /** AgentPubKeyB64 */
  author: string;
  /** ms since epoch */
  created: number;
}

export interface NoteEntry {
  /** EntryHashB64 of the note's document. */
  hash: string;
  archived: boolean;
  doc?: NoteDoc;
  /** The workspace the index follows: "main", else the first. */
  workspaceHash?: string;
  /** ActionHashB64 of the tip commit; null while the note has no commits. */
  tip: string | null;
  /** ms since epoch of the tip; absent while the note has no commits. */
  modified?: number;
  derived?: NoteDerived;
  /** `derivedKey` of the tip `derived` was read from. */
  derivedFrom?: string;
}

export const derivedKey = (tip: string | null) => `${DERIVE_VERSION}:${tip ?? "initial"}`;
export const isStale = (e: NoteEntry) => e.derivedFrom !== derivedKey(e.tip);
export const entryDisplayTitle = (e: NoteEntry) => e.derived?.title || e.doc?.title || "";

/** One tip link of a workspace. */
export interface RawTip {
  commit: string;
  previous: string[];
  timestamp: number;
}
export interface RawWorkspace {
  hash: string;
  name: string;
  tips: RawTip[];
}
/** A note as the batch zome call lists it. */
export interface RawHead {
  hash: string;
  archived: boolean;
  workspaces: RawWorkspace[];
}

export interface Head {
  hash: string;
  archived: boolean;
  workspaceHash?: string;
  tip: string | null;
  modified?: number;
}

/**
 * The workspace and tip the index follows for a note. Tips named as
 * `previous` by another tip are superseded; of the rest the lowest hash
 * wins, the same choice the syn store makes, so every agent agrees.
 */
export function headOf(raw: RawHead): Head {
  const workspace = raw.workspaces.find((w) => w.name === "main") ?? raw.workspaces[0];
  const head: Head = { hash: raw.hash, archived: raw.archived, workspaceHash: workspace?.hash, tip: null };
  if (!workspace) return head;
  const superseded = new Set(workspace.tips.flatMap((t) => t.previous));
  const live = workspace.tips.filter((t) => !superseded.has(t.commit)).sort((a, b) => (a.commit < b.commit ? -1 : 1));
  if (live.length > 0) {
    head.tip = live[0].commit;
    head.modified = live[0].timestamp;
  }
  return head;
}

/** A note listed under both tags, mid archive or restore, counts as live. */
export function mergeHeads(raw: RawHead[]): Head[] {
  const byHash = new Map<string, Head>();
  for (const r of raw) {
    const head = headOf(r);
    const prior = byHash.get(head.hash);
    if (!prior || (prior.archived && !head.archived)) byHash.set(head.hash, head);
  }
  return [...byHash.values()];
}

export interface NoteIndexBackend {
  listHeads(): Promise<RawHead[]>;
  /** Documents not held locally yet are left out. */
  getDocuments(hashes: string[]): Promise<Array<NoteDoc & { hash: string }>>;
  /** The state at each tip, as a plain object with no marks, and the text without pending suggestions. Unresolvable ones are left out. */
  getStates(requests: Array<{ hash: string; tip: string | null }>): Promise<Array<{ hash: string; tip: string | null; state: any; originalText?: string }>>;
}

export interface NoteIndexStorage {
  load(): Promise<NoteEntry[]>;
  put(entries: NoteEntry[]): Promise<void>;
  remove(hashes: string[]): Promise<void>;
}

export const memoryStorage = (): NoteIndexStorage => ({
  load: async () => [],
  put: async () => {},
  remove: async () => {},
});

export interface NoteIndexStatus {
  phase: "starting" | "listing" | "indexing" | "idle";
  /** While indexing: notes derived so far, and how many needed it. */
  done: number;
  total: number;
  error?: string;
}

export interface NoteIndexOptions {
  /** ms between refreshes; 0 for none (tests). */
  pollMs?: number;
  documentBatch?: number;
  stateBatch?: number;
}

type Listener = (changed: ReadonlySet<string>) => void;

const chunks = <T>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

export class NoteIndex {
  private entries = new Map<string, NoteEntry>();

  private listeners = new Set<Listener>();

  private timer: ReturnType<typeof setTimeout> | undefined;

  private debounce: ReturnType<typeof setTimeout> | undefined;

  private running: Promise<void> | undefined;

  private again = false;

  /** How many callers hold refreshes now, and how many ever did. */
  private pauses = 0;

  private pauseCount = 0;

  private get paused() {
    return this.pauses > 0;
  }

  private stopped = true;

  private pollMs: number;

  private documentBatch: number;

  private stateBatch: number;

  status: NoteIndexStatus = { phase: "starting", done: 0, total: 0 };

  /** Notes derived since this index was created; a saved index keeps it near zero. */
  derivedCount = 0;

  /** Resolves once the notes that exist are known (their state may still be indexing). */
  readonly listed: Promise<void>;

  private markListed!: () => void;

  constructor(
    private backend: NoteIndexBackend,
    private storage: NoteIndexStorage = memoryStorage(),
    options: NoteIndexOptions = {},
  ) {
    this.pollMs = options.pollMs ?? 30_000;
    this.documentBatch = options.documentBatch ?? 200;
    this.stateBatch = options.stateBatch ?? 25;
    this.listed = new Promise((resolve) => {
      this.markListed = resolve;
    });
  }

  /**
   * What open notes hold right now. A session's state runs ahead of its last
   * commit, so an open note reports it here and readers see the note live.
   * Never saved: the saved entry stays what its tip says.
   */
  private live = new Map<string, NoteDerived>();

  private withLive(entry: NoteEntry): NoteEntry {
    const live = this.live.get(entry.hash);
    return live ? { ...entry, derived: live } : entry;
  }

  all(): NoteEntry[] {
    const entries = [...this.entries.values()];
    return this.live.size ? entries.map((e) => this.withLive(e)) : entries;
  }

  get(hash: string): NoteEntry | undefined {
    const entry = this.entries.get(hash);
    return entry && this.withLive(entry);
  }

  /** The current state of a note that is open in a session. */
  setLive(hash: string, state: Parameters<typeof deriveNote>[0], originalText?: string) {
    this.live.set(hash, deriveNote(state, originalText));
    this.notify([hash]);
  }

  /** The note was closed: go back to what its tip says. */
  clearLive(hash: string) {
    if (this.live.delete(hash)) this.notify([hash]);
  }

  /** Called after entries change, with their hashes, and on status changes (empty set). */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(changed: Iterable<string> = []) {
    const set = new Set(changed);
    this.listeners.forEach((l) => l(set));
  }

  private setStatus(status: NoteIndexStatus) {
    this.status = status;
    this.notify();
  }

  /** Load the saved index, then refresh now and on a timer. */
  async start(): Promise<void> {
    this.stopped = false;
    try {
      const saved = await this.storage.load();
      saved.forEach((e) => this.entries.set(e.hash, e));
      if (saved.length) this.notify(saved.map((e) => e.hash));
    } catch (e) {
      console.warn("notebooks: could not load the saved note index", e);
    }
    await this.refresh();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.debounce) clearTimeout(this.debounce);
  }

  /**
   * Hold refreshes, for a bulk import that would otherwise trigger one per
   * note. Each pause needs its own resume; refreshes start again after the last.
   */
  pause() {
    this.pauses += 1;
    this.pauseCount += 1;
  }

  resume() {
    if (!this.paused) return;
    this.pauses -= 1;
    if (!this.paused) this.requestRefresh(0);
  }

  /** Refresh soon; calls made close together share one refresh. */
  requestRefresh(delayMs = 400) {
    if (this.stopped || this.paused) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      this.refresh();
    }, delayMs);
  }

  /** Throw the index away, saved copy included, and build it again from the conductor. */
  async rebuild(): Promise<void> {
    if (this.paused) return;
    await this.running;
    const hashes = [...this.entries.keys()];
    this.entries.clear();
    await this.storage.remove(hashes).catch(() => {});
    this.notify(hashes);
    await this.refresh();
  }

  /** Show an archive or restore at once; the next refresh confirms it. */
  setArchived(hash: string, archived: boolean) {
    const entry = this.entries.get(hash);
    if (!entry) return;
    entry.archived = archived;
    this.notify([hash]);
  }

  /** Bring the index in line with the conductor. One runs at a time. */
  refresh(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.runRefresh()
      .catch((e) => {
        console.warn("notebooks: note index refresh failed", e);
        // Callers that wait for the list go on with what is known.
        this.markListed();
        this.setStatus({ ...this.status, phase: "idle", error: String(e) });
      })
      .finally(() => {
        this.running = undefined;
        if (this.timer) clearTimeout(this.timer);
        if (this.stopped) return;
        if (this.again) {
          this.again = false;
          this.refresh();
        } else if (this.pollMs > 0) {
          this.timer = setTimeout(() => this.requestRefresh(0), this.pollMs);
        }
      });
    return this.running;
  }

  private async save(hashes: string[]) {
    try {
      await this.storage.put(hashes.map((h) => this.entries.get(h)).filter((e): e is NoteEntry => !!e));
    } catch (e) {
      console.warn("notebooks: could not save the note index", e);
    }
  }

  private async runRefresh() {
    if (this.paused) return;
    if (this.status.phase !== "starting") this.setStatus({ phase: "listing", done: 0, total: 0 });

    // 1. Which notes exist, and which tip each has.
    const pausesBefore = this.pauseCount;
    const heads = mergeHeads(await this.backend.listHeads());
    // A pause that began while the list was read means a caller is changing
    // the notes (an archive moves a note between two tags): this list may
    // show a state in between, so drop it. The resume refreshes again.
    if (this.pauseCount !== pausesBefore) return;
    const changed = new Set<string>();
    const present = new Set(heads.map((h) => h.hash));
    const removed = [...this.entries.keys()].filter((h) => !present.has(h));
    removed.forEach((h) => {
      this.entries.delete(h);
      changed.add(h);
    });
    for (const head of heads) {
      const entry = this.entries.get(head.hash);
      if (!entry) {
        this.entries.set(head.hash, { ...head });
        changed.add(head.hash);
      } else if (
        entry.archived !== head.archived ||
        entry.tip !== head.tip ||
        entry.workspaceHash !== head.workspaceHash ||
        entry.modified !== head.modified
      ) {
        Object.assign(entry, { workspaceHash: undefined, modified: undefined }, head);
        changed.add(head.hash);
      }
    }
    if (removed.length) await this.storage.remove(removed).catch(() => {});

    // 2. The fixed details of notes seen for the first time.
    const needDoc = [...this.entries.values()].filter((e) => !e.doc).map((e) => e.hash);
    for (const batch of chunks(needDoc, this.documentBatch)) {
      const docs = await this.backend.getDocuments(batch);
      for (const { hash, ...doc } of docs) {
        const entry = this.entries.get(hash);
        if (entry) {
          entry.doc = doc;
          changed.add(hash);
        }
      }
    }
    if (changed.size) {
      await this.save([...changed]);
      this.notify(changed);
    }
    this.markListed();

    // 3. Derive the notes whose tip moved, most recently modified first.
    const stale = [...this.entries.values()]
      .filter(isStale)
      .sort((a, b) => (b.modified ?? b.doc?.created ?? 0) - (a.modified ?? a.doc?.created ?? 0));
    let done = 0;
    if (stale.length) this.setStatus({ phase: "indexing", done, total: stale.length });
    for (const batch of chunks(stale, this.stateBatch)) {
      if (this.paused || this.stopped) break;
      const states = await this.backend.getStates(batch.map((e) => ({ hash: e.hash, tip: e.tip })));
      const derived: string[] = [];
      for (const { hash, tip, state, originalText } of states) {
        const entry = this.entries.get(hash);
        // The tip may have moved while this batch was in flight: keep the
        // result only if it is still the tip that was asked for.
        if (entry && entry.tip === tip) {
          entry.derived = deriveNote(state, originalText);
          entry.derivedFrom = derivedKey(tip);
          derived.push(hash);
          this.derivedCount += 1;
        }
      }
      done += batch.length;
      await this.save(derived);
      this.status = { phase: "indexing", done, total: stale.length };
      this.notify(derived);
    }
    this.setStatus({ phase: "idle", done: 0, total: 0 });
  }
}

export const noteIndexContext = createContext<NoteIndex>("notebooks-note-index");
