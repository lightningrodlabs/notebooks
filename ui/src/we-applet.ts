import { wrapPathInSvg } from '@holochain-open-dev/elements';
import { Hrl } from '@holochain-open-dev/utils';
import { SynClient, SynStore } from '@holochain-syn/core';
import { AppClient, DnaHash, ProvisionedCell, RoleName, encodeHashToBase64 } from '@holochain/client';
import {
  WeaveClient,
  AppletServices,
  WAL,
  AppletHash,
  WeaveServices,
  AssetInfo,
  RecordInfo,
  SearchHit,
  SearchOptions,
} from '@theweave/api';
import { msg } from '@lit/localize';
import { mdiNotebook, mdiNotebookOutline } from '@mdi/js';
import { decode } from '@msgpack/msgpack';
import { ZomeNoteBackend } from './note-index-backend';
import { NoteIndex } from './note-index';
import { noteStorage } from './note-index-storage';
import { searchNotes } from './moss-search';
import { NoteMeta } from './types';

/**
 * The note index that search reads. The app's main view sets it to the index
 * it keeps, which also holds the text of open notes as it is typed. Where Moss
 * searches in a window without that view, search starts its own the first
 * time, which reads the saved index and keeps it up to date from then on.
 */
let searchIndex: { index: NoteIndex; dnaHash: DnaHash } | undefined;
let ownIndex = false;

export function setSearchIndex(index: NoteIndex, dnaHash: DnaHash) {
  if (ownIndex) searchIndex?.index.stop();
  ownIndex = false;
  searchIndex = { index, dnaHash };
}

async function indexFor(appletClient: AppClient): Promise<{ index: NoteIndex; dnaHash: DnaHash }> {
  if (!searchIndex) {
    const appInfo = await appletClient.appInfo();
    const dnaHash = (appInfo!.cell_info.notebooks[0].value as ProvisionedCell).cell_id[0];
    if (!searchIndex) {
      const index = new NoteIndex(
        new ZomeNoteBackend(appletClient),
        noteStorage(`${encodeHashToBase64(dnaHash)}:${encodeHashToBase64(appInfo!.agent_pub_key)}`),
      );
      index.start();
      searchIndex = { index, dnaHash };
      ownIndex = true;
    }
  }
  return searchIndex;
}

/** Search the notes once the index knows which exist. Notes it has not read yet match by title. */
async function searchNotesOf(appletClient: AppClient, query: string, options: SearchOptions): Promise<SearchHit[]> {
  const { index, dnaHash } = await indexFor(appletClient);
  await index.listed;
  return searchNotes(index.all(), query, options, dnaHash);
}

// First define your AppletServices that We can call on your applet
// to do things like search your applet or get information
// about its assets.
export const appletServices: AppletServices = {
  // Types of attachment that this Applet offers for other Applets to be created
  creatables: {
    note: {
      label: msg('Note'),
      icon_src: wrapPathInSvg(mdiNotebook),
      height: "medium"
    },
  },
  // bindAsset: async (
  //   appletClient: AppClient,
  //   srcWal: WAL,
  //   dstWal: WAL
  // ): Promise<void> => {
  //   console.log('Bind requested.  Src:', srcWal, '  Dst:', dstWal);
  // },

  getAssetInfo: async (
    appletClient,
    wal: WAL,
    recordInfo?: RecordInfo
  ): Promise<AssetInfo | undefined> => {
    if (!recordInfo) {
      throw new Error("Null WAL not supported, must supply a recordInfo")
    } else {
      const roleName: RoleName = recordInfo.roleName
      // const integrityZomeName: ZomeName = recordInfo.integrityZomeName
      const entryType: string = recordInfo.entryType

      if (entryType !== "document") {
        throw new Error("Kando doesn't know about entry type:"+ entryType)
      } else {

        const synClient = new SynClient(appletClient, roleName);
        const root = await synClient.getDocument(wal.hrl[1]);

        if (!root) return undefined;

        const rendered = wal.context?.view === "rendered";
        return {
          icon_src: wrapPathInSvg(rendered ? mdiNotebookOutline : mdiNotebook),
          name: (decode(root.entry.meta!) as NoteMeta).title,
        };
      }
    }
  },
  search: async (
    appletClient,
    appletHash: AppletHash,
    weServices: WeaveServices,
    searchFilter: string
  ): Promise<Array<WAL>> => {
    // For a Moss that does not call searchAssets.
    const hits = await searchNotesOf(appletClient, searchFilter, { limit: 50, maxMatchesPerHit: 0 });
    return hits.map((h) => h.wal);
  },
  searchAssets: async (appletClient, _appletHash, _weaveServices, searchFilter, options) =>
    searchNotesOf(appletClient, searchFilter, options),
};
