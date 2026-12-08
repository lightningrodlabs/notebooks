import * as Automerge from "@automerge/automerge";
import { decode } from "@msgpack/msgpack";
import { AppClient, decodeHashFromBase64, encodeHashToBase64 } from "@holochain/client";
import { freeDoc } from "@holochain-syn/core";
import { NoteDoc, NoteIndexBackend, RawHead } from "./note-index";
import { NoteMeta } from "./types";
import { textOf } from "./text";

/** Holochain timestamps are microseconds. */
const ms = (micros: number | bigint) => Math.floor(Number(micros) / 1000);

/** The index backend: the batch functions of the `notebooks` coordinator zome. */
export class ZomeNoteBackend implements NoteIndexBackend {
  constructor(private client: AppClient, private roleName = "notebooks") {}

  private call<T>(fn_name: string, payload: unknown): Promise<T> {
    return this.client.callZome({ role_name: this.roleName, zome_name: "notebooks", fn_name, payload });
  }

  async listHeads(): Promise<RawHead[]> {
    const heads = await this.call<any[]>("list_note_heads", ["note", "arc"]);
    return heads.map((h) => ({
      hash: encodeHashToBase64(h.document_hash),
      archived: h.tag === "arc",
      workspaces: h.workspaces.map((w: any) => ({
        hash: encodeHashToBase64(w.workspace_hash),
        name: w.name,
        tips: w.tips.map((t: any) => ({
          commit: encodeHashToBase64(t.commit_hash),
          previous: t.previous.map(encodeHashToBase64),
          timestamp: ms(t.timestamp),
        })),
      })),
    }));
  }

  async getDocuments(hashes: string[]): Promise<Array<NoteDoc & { hash: string }>> {
    const docs = await this.call<any[]>("get_note_documents", hashes.map(decodeHashFromBase64));
    return docs.map((d) => {
      // One unreadable document must not stop the others from being listed.
      let meta: Partial<NoteMeta> = {};
      try {
        meta = ((d.meta ? decode(d.meta) : null) ?? {}) as Partial<NoteMeta>;
      } catch (e) {
        console.warn("notebooks: could not read the details of note", encodeHashToBase64(d.document_hash), e);
      }
      return {
        hash: encodeHashToBase64(d.document_hash),
        title: meta.title ?? "",
        editorType: meta.editorType ?? "markdown",
        author: encodeHashToBase64(d.author),
        created: ms(d.created),
      };
    });
  }

  async getStates(requests: Array<{ hash: string; tip: string | null }>) {
    const states = await this.call<any[]>(
      "get_note_states",
      requests.map((r) => ({ document_hash: decodeHashFromBase64(r.hash), tip: r.tip ? decodeHashFromBase64(r.tip) : null })),
    );
    const out: Array<{ hash: string; tip: string | null; state: any; originalText: string }> = [];
    for (const s of states) {
      const hash = encodeHashToBase64(s.document_hash);
      let doc: Automerge.Doc<any> | undefined;
      try {
        // The initial state is msgpack-wrapped by its creator; a snapshot is
        // the saved doc itself. Read-only, so no save/load round trip.
        doc = Automerge.load<any>(s.base_is_initial ? (decode(s.base) as Uint8Array) : s.base);
        for (const delta of s.deltas) doc = Automerge.loadIncremental(doc, delta);
        out.push({ hash, tip: s.tip ? encodeHashToBase64(s.tip) : null, state: Automerge.toJS(doc), originalText: textOf(doc, 'original') });
      } catch (e) {
        console.warn("notebooks: could not read the state of note", hash, e);
      } finally {
        if (doc) freeDoc(doc); // wasm docs are never reclaimed by the GC
      }
    }
    return out;
  }
}
