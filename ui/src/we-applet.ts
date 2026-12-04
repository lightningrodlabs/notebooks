import { wrapPathInSvg } from '@holochain-open-dev/elements';
import { Hrl } from '@holochain-open-dev/utils';
import { SynClient, SynStore } from '@holochain-syn/core';
import { AppClient, CellType, ProvisionedCell, RoleName, ZomeName, decodeHashFromBase64 } from '@holochain/client';
import {
  WeaveClient,
  AppletServices,
  WAL,
  AppletHash,
  WeaveServices,
  AssetInfo,
  RecordInfo,
} from '@theweave/api';
import { msg } from '@lit/localize';
import { mdiNotebook, mdiNotebookOutline } from '@mdi/js';
import { decode } from '@msgpack/msgpack';
import { ZomeNoteBackend } from './note-index-backend';
import { NoteMeta } from './types';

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
    // Two batch calls, whatever the number of notes.
    const backend = new ZomeNoteBackend(appletClient);
    const live = (await backend.listHeads()).filter(h => !h.archived).map(h => h.hash);
    const documents = await backend.getDocuments(live);
    const appInfo = await appletClient.appInfo();
    const dnaHash = (appInfo?.cell_info.notebooks[0].value as ProvisionedCell).cell_id[0];
    const query = searchFilter.toLowerCase();

    return documents
      .filter(d => d.title.toLowerCase().includes(query))
      .map(d => ({ hrl: [dnaHash, decodeHashFromBase64(d.hash)], context: {} }));
  },
};
