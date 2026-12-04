import { NoteEntry, NoteIndexStorage } from "./note-index";

const STORE = "notes";

/** The saved index: one IndexedDB record per note, keyed by document hash. */
export class IdbNoteStorage implements NoteIndexStorage {
  private db: Promise<IDBDatabase>;

  /** `name` keeps networks and agents apart: each has its own conductor data. */
  constructor(name: string) {
    this.db = new Promise((resolve, reject) => {
      const open = indexedDB.open(`notebooks-note-index:${name}`, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE, { keyPath: "hash" });
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
  }

  private async tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
    const db = await this.db;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async load(): Promise<NoteEntry[]> {
    return (await this.tx("readonly", (s) => s.getAll())) ?? [];
  }

  async put(entries: NoteEntry[]): Promise<void> {
    if (entries.length) await this.tx("readwrite", (s) => { entries.forEach((e) => s.put(e)); });
  }

  async remove(hashes: string[]): Promise<void> {
    if (hashes.length) await this.tx("readwrite", (s) => { hashes.forEach((h) => s.delete(h)); });
  }
}

/** IndexedDB when the environment has it, else nothing saved between launches. */
export function noteStorage(name: string): NoteIndexStorage | undefined {
  try {
    return typeof indexedDB === "undefined" ? undefined : new IdbNoteStorage(name);
  } catch (e) {
    return undefined;
  }
}
