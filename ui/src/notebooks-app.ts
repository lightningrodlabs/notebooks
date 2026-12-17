import { LitElement, PropertyValues, css, html } from "lit";
import * as Automerge from "@automerge/automerge";
import { customElement, property, query, state } from "lit/decorators.js";
import {
  ActionHash,
  AdminWebsocket,
  AppClient,
  AppWebsocket,
  AppWebsocketConnectionOptions,
  CellType,
  EntryHash,
  ProvisionedCell, decodeHashFromBase64, encodeHashToBase64 } from "@holochain/client";
import {
  ProfilesClient,
  Profile,
  ProfilesStore,
  profilesStoreContext,
} from "@holochain-open-dev/profiles";
import {
  SynStore,
  synContext,
  SynClient,
  DocumentStore,
  WorkspaceStore,
  stateFromDocument,
  freeDoc,
} from "@holochain-syn/core";

import "@holochain-open-dev/elements/dist/elements/display-error.js";
import "@holochain-open-dev/profiles/dist/elements/agent-avatar.js";
import "@holochain-open-dev/profiles/dist/elements/profile-prompt.js";
import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";
import "@shoelace-style/shoelace/dist/components/icon-button/icon-button.js";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/alert/alert.js";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "@shoelace-style/shoelace/dist/components/radio-group/radio-group.js";
import "@shoelace-style/shoelace/dist/components/radio-button/radio-button.js";
import "@shoelace-style/shoelace/dist/components/switch/switch.js";
import "@holochain-syn/core/dist/elements/syn-document-context.js";
import {
  AppletServices,
  WAL,
  initializeHotReload,
  isWeaveContext,
  WeaveClient,
} from "@theweave/api";
import { EntryRecord } from "@holochain-open-dev/utils";

import { provide } from "@lit/context";
import { localized, msg } from "@lit/localize";

import {
  AsyncStatus,
  StoreSubscriber,
  get,
  pipe,
  subscribe,
  toPromise,
} from "@holochain-open-dev/stores";
import {
  notifyError,
  onSubmit,
  sharedStyles,
  wrapPathInSvg,
} from "@holochain-open-dev/elements";
import { mdiArrowLeft, mdiCog, mdiInformation } from "@mdi/js";
import { decode } from "@msgpack/msgpack";
import SlDialog from "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import SlInput from "@shoelace-style/shoelace/dist/components/input/input.js";

import "./elements/markdown-note.js";
import "./elements/richtext-note.js";
import "./elements/rendered-note.js";
import "./elements/all-notes.js";
import "./elements/markdown-import.js";
import { createNote } from "./index.js";
import { appletServices, setSearchIndex } from "./we-applet.js";
import { NoteMeta, NoteWorkspace, Notebook, noteMetaB64ToRaw, noteMetaToB64 } from "./types.js";
import { textOf } from "./text";
import { parseTags, tagsOf } from "./tags";
import { mainView, revealOf } from "./views";
import type { Reveal } from "./search";
import { TextEditorState } from "./grammar";
import { exportComments } from "./comments/export";
import { NotificationWatcher } from "./notification-watcher";
import { applyHints } from "./theme";
import { Preferences, getPreferences, setPreferences } from "./preferences";
import logo from "../../notebooks.svg";
import { NoteIndex, noteIndexContext } from "./note-index";
import { ZomeNoteBackend } from "./note-index-backend";
import { noteStorage } from "./note-index-storage";
import { frameNotification, PendingNotification } from "./comments/notifications";
import { deserializeExport, exportNotes, noteTextFromExport } from "./export.js";
import { NotebooksStore, notebooksContext } from "./store.js";
import { renderAsyncStatus } from "./utils.js";

// @ts-ignore
const appPort = import.meta.env.VITE_APP_PORT ? import.meta.env.VITE_APP_PORT : 8888
// @ts-ignore
const adminPort = import.meta.env.VITE_ADMIN_PORT
const url = `ws://localhost:${appPort}`;

type View =
  | {
    type: "main";
  }
  | {
    type: "note";
    noteHash: EntryHash;
    /** A search hit to select once the note is open. */
    reveal?: Reveal;
  }
  | {
    type: "standalone-note";
    noteHash: EntryHash;
    /** A search hit to select once the note is open, from a Moss search. */
    reveal?: Reveal;
  }
  | {
    type: "rendered-note";
    noteHash: EntryHash;
  }
  | {
    /** An archived note, to read: it does not join the note's session. */
    type: "archived-note";
    noteHash: EntryHash;
  }
  | {
    type: "create";
    data: any
  };

@localized()
@customElement("notebooks-app")
export class NotebooksApp extends LitElement {
  @state()
  view: View = {
    type: "main",
  };

  @state()
  _loading = true;

  @state()
  importing = false

  @state()
  exporting = false

  @state()
  importingMarkdown = false

  /** Tag keys the note list is filtered by. */
  @state()
  tagFilter: string[] = []

  @provide({ context: profilesStoreContext })
  @property()
  _profilesStore!: ProfilesStore;

  @provide({ context: synContext })
  @property()
  _synStore!: SynStore;

  @provide({ context: noteIndexContext })
  @property()
  _noteIndex!: NoteIndex;

  @provide({ context: notebooksContext })
  @property()
  _notebooksStore!: NotebooksStore;

  @query('#settings')
  private _settings!: SlDialog;

  @query("#file-input")
  _fileInput!: HTMLElement

  @query("#markdown-dialog")
  _markdownDialog!: SlDialog

  @query("#about-dialog")
  _aboutDialog!: SlDialog

  @query("#create-title")
  _createTitle!: SlInput

  @state()
  disabled: boolean = true


  // _activeNote = new StoreSubscriber(
  //   this,
  //   () =>
  //     this.view.type === "note"
  //       ? this._synStore.documents.get(this.view.noteHash)
  //       : undefined,
  //   () => [this.view.type]
  // );

  _myProfile!: StoreSubscriber<AsyncStatus<EntryRecord<Profile> | undefined>>;

  async buildClient(): Promise<{
    view: View;
    client: AppClient;
    profilesClient: ProfilesClient;
    weaveClient: WeaveClient | undefined;
  }> {
    if ((import.meta as any).env.DEV) {
      try {
        await initializeHotReload();
      } catch (e) {
        console.warn("Could not initialize applet hot-reloading. This is only expected to work in a We context in dev mode.")
      }
    }
    let weaveClient: WeaveClient | undefined
    let tokenResp;
    if (isWeaveContext()) {
      weaveClient = await WeaveClient.connect(appletServices);
      // Notebooks follows the Moss theme, and each change of it, in every view.
      applyHints(document.documentElement, weaveClient.getUiHints());
      weaveClient.onUiHintsChange((hints) => applyHints(document.documentElement, hints));

      // Then handle all the different types of views that you offer
      switch (weaveClient.renderInfo.type) {
        case "applet-view":
          switch (weaveClient.renderInfo.view.type) {
            case "main":
              // A WAL here means Moss opened us for one note, e.g. from a notification.
              return {
                view: mainView(weaveClient.renderInfo.view.wal),
                profilesClient: weaveClient.renderInfo.profilesClient as any,
                client: weaveClient.renderInfo.appletClient as unknown as AppClient,
                weaveClient
              };
            case "asset":
                            if (!weaveClient.renderInfo.view.recordInfo) {
                throw new Error(
                  "Notebooks does not implement asset views pointing to DNAs instead of Records."
                );
              } else {
                switch (weaveClient.renderInfo.view.recordInfo.roleName) {
                  case "notebooks":
                    switch (weaveClient.renderInfo.view.recordInfo.integrityZomeName) {
                      case "syn_integrity":
                        switch (weaveClient.renderInfo.view.recordInfo.entryType) {
                          case "document":
                            // here comes your rendering logic for that specific entry type
                            return {
                              view: {
                                type:
                                  weaveClient.renderInfo.view.wal.context?.view === "rendered"
                                    ? "rendered-note"
                                    : "standalone-note",
                                noteHash: weaveClient.renderInfo.view.wal.hrl[1],
                                reveal: revealOf(weaveClient.renderInfo.view.wal),
                              },
                              client: weaveClient.renderInfo.appletClient as unknown as AppClient,
                              profilesClient: weaveClient.renderInfo
                                .profilesClient as any,
                              weaveClient
                            };
                          default:
                            throw new Error(`Unknown entry type: ${weaveClient.renderInfo.view.recordInfo.entryType}`);
                        }
                      default:
                        throw new Error(`Unknown integrity zome ${weaveClient.renderInfo.view.recordInfo.integrityZomeName}`);
                    }
                  default:
                    throw new Error(`Unknown role name: ${weaveClient.renderInfo.view.recordInfo.roleName}`);
                }
              }
            case "creatable":
              switch (weaveClient.renderInfo.view.name) {
                case "Note":
                  return {
                    view: {
                      type: "create",
                      data: weaveClient.renderInfo.view
                    },
                    client: weaveClient.renderInfo.appletClient as unknown as AppClient,
                    profilesClient: weaveClient.renderInfo
                      .profilesClient as any,
                    weaveClient
                  };
                default: throw new Error(`Unknown creatable type: ${weaveClient.renderInfo.view.name}`);
              }
            default:
              throw new Error(`Unknown applet-view type: ${(weaveClient.renderInfo.view as any).type}`);
          }

        default:
          throw new Error(`Unknown render view type: ${weaveClient.renderInfo.type}`);
      }
    }
    if (adminPort) {
      console.log("adminPort is", adminPort)
      const adminWebsocket = await AdminWebsocket.connect({
        url: new URL(`ws://localhost:${adminPort}`)
      })
      tokenResp = await adminWebsocket.issueAppAuthenticationToken({
        installed_app_id: "notebooks",
      });
      const x = await adminWebsocket.listApps({})
      console.log("apps", x)
      const cellIds = await adminWebsocket.listCellIds()
      console.log("CELL IDS", cellIds)
      await adminWebsocket.authorizeSigningCredentials(cellIds[0])
    }
    const params: AppWebsocketConnectionOptions = { url: new URL(url) };
    if (tokenResp) params.token = tokenResp.token;
    const client = await AppWebsocket.connect(params);

    const profilesClient = new ProfilesClient(client, "notebooks");
    return {
      view: {
        type: "main",
      },
      client,
      profilesClient,
      weaveClient
    };
  }

  /** Delivers mention and assignment notifications; set in Moss, absent elsewhere. */
  notifier: ((items: PendingNotification[]) => Promise<void> | void) | undefined;

  private _notificationWatcher: NotificationWatcher | undefined;

  private _signalUnsub: (() => void) | undefined;

  /**
   * Hold index refreshes while an import runs: each created note signals a
   * change, and one refresh at the end covers them all.
   */
  willUpdate(changed: PropertyValues) {
    if (!changed.has("importing") && !changed.has("importingMarkdown")) return
    const hold = this.importing || this.importingMarkdown
    if (hold === this._indexHeld || !this._noteIndex) return
    this._indexHeld = hold
    if (hold) this._noteIndex.pause()
    else this._noteIndex.resume()
  }

  private _indexHeld = false;

  async connectToHolochain() {
    const { view, profilesClient, client, weaveClient } = await this.buildClient();
    this._synStore = new SynStore(new SynClient(client as unknown as ConstructorParameters<typeof SynClient>[0], "notebooks"), true);


    const appInfo = await this._synStore.client.client.appInfo();
    const dnaHash = (appInfo?.cell_info.notebooks[0].value as ProvisionedCell).cell_id[0];
    this._notebooksStore = new NotebooksStore(dnaHash, weaveClient)
    this._profilesStore = new ProfilesStore(profilesClient);

    const myPubKey = this._synStore.client.client.myPubKey;
    if (weaveClient) {
      this.notifier = async (items) => {
        const notifications = [];
        for (const p of items) {
          let name = "Someone";
          try {
            const store = this._profilesStore.profiles.get(decodeHashFromBase64(p.from));
            const profile = store ? await toPromise(store) : undefined;
            if (profile) name = profile.entry.nickname;
          } catch (e) {
            // no profile: keep the generic name
          }
          notifications.push(frameNotification(p, name, dnaHash, myPubKey));
        }
        await weaveClient.notifyFrame(notifications);
      };
    }
    // The index of every note: the list, search, import and notifications
    // read it instead of subscribing to each note's stores.
    this._noteIndex?.stop();
    this._signalUnsub?.();
    this._noteIndex = new NoteIndex(
      new ZomeNoteBackend(client),
      noteStorage(`${encodeHashToBase64(dnaHash)}:${encodeHashToBase64(myPubKey)}`),
    );
    this._noteIndex.start();
    setSearchIndex(this._noteIndex, dnaHash);
    // Our own writes (a new note, a commit, an archive) signal at once;
    // changes by others arrive by gossip and are found by the timed refresh.
    this._signalUnsub = this._synStore.client.onSignal((signal: any) => {
      if (signal?.type === "LinkCreated" || signal?.type === "LinkDeleted") this._noteIndex.requestRefresh();
    });

    this._notificationWatcher?.stop();
    this._notificationWatcher = new NotificationWatcher(this._noteIndex, encodeHashToBase64(myPubKey), () => this.notifier, () => getPreferences().notifications);
    this._notificationWatcher.start();

    this._myProfile = new StoreSubscriber(
      this,
      () => this._profilesStore.myProfile
    );

    this.view = view;
  }

  async firstUpdated() {
    await this.connectToHolochain();

    this._loading = false;
  }

  /** Every note with all its workspaces, text and comments, as written to an export file. */
  async collectNotebooks(): Promise<Array<Notebook>> {
    const notes: Array<Notebook> = []
    const docs = await toPromise(this._synStore.documentsByTag.get("note"))
    for (const docStore of Array.from(docs.values() as IterableIterator<DocumentStore<any,any>|undefined>)) {
      if (!docStore) {
        console.warn("Document store is undefined, skipping")
      } else {
        const record = await toPromise(docStore.record)
        const noteMeta: NoteMeta = decode(record.entry.meta!) as NoteMeta
        const workspaceStores = await toPromise(docStore.allWorkspaces)
        const workspaces: Array<NoteWorkspace> = []
        for (const wsStore of Array.from(workspaceStores.values() as IterableIterator<WorkspaceStore<any,any>|undefined>)) {
          if (!wsStore) {
            console.warn("Workspace store is undefined, skipping")
          } else {
            const name = await toPromise(wsStore.name)
            // Snapshots are plain objects without marks: resolve the tip's doc to read comment ranges.
            const tip = await toPromise(wsStore.tip)
            const doc = (tip
              ? await docStore.resolveCommitState(tip)
              : stateFromDocument(record.entry)) as Automerge.Doc<TextEditorState>
            workspaces.push({ name, note: textOf(doc), comments: exportComments(doc), tags: tagsOf(doc) })
            freeDoc(doc) // wasm docs are never reclaimed by the GC
          }
        }
        notes.push({
          meta: noteMetaToB64(noteMeta),
          workspaces
        })
      }
    }
    return notes
  }

  /** Leave a note for the list of notes carrying one tag. */
  showTagged(key: string) {
    if (this.view.type !== "note") return
    this.tagFilter = [key]
    this.view = { type: "main" }
  }

  async doExport() {
    this.exporting = true
    try {
      exportNotes(await this.collectNotebooks())
    } finally {
      this.exporting = false
    }
  }

  /**
   * Create a note for each note in an export file, from this or any earlier
   * release (see noteTextFromExport for the shapes). Only the first workspace
   * of each note is imported, as before. Returns the hashes of the notes created.
   */
  async importNotebooks(json: string): Promise<Array<EntryHash>> {
    const created: Array<EntryHash> = []
    for (const n of deserializeExport(json)) {
      try {
        const noteMeta = noteMetaB64ToRaw(n.meta)
        const ws = n.workspaces[0]
        created.push(await createNote(this._synStore, noteMeta.title, noteMeta.attachedToHrl, noteTextFromExport(ws?.note), noteMeta.editorType || "markdown", ws?.comments, parseTags(ws?.tags)))
      } catch (e) {
        console.error("Error importing note", n?.meta?.title, e)
      }
    }
    return created
  }

  onFileSelected = (e: any) => {
    const file = e.target.files[0];
    const reader = new FileReader();

    reader.addEventListener("load", async () => {
      this.importing = true
      try {
        await this.importNotebooks(reader.result as string)
      } finally {
        this.importing = false
      }
    }, false);
    reader.readAsText(file);
  };

  renderContent() {
    if (this.view.type === "create")
      return html`
      <div style="display:flex; flex-direction:column;padding:20px; background: #ededed00; z-index: 999; position: absolute;">
        <form id="create-note-form">
          <sl-input
            id="create-title"
            name="title"
            @sl-input=${(e: any) => this.disabled = !e.target.value}
            .label=${msg("Title")}></sl-input>
          <br>
          <sl-radio-group label="Select a document type" name="documentType" value=${getPreferences().newNoteType}>
            <sl-radio-button value="markdown">Markdown</sl-radio-button>
            <sl-radio-button value="richtext">Rich Text</sl-radio-button>
          </sl-radio-group>
        </form>
        <div style="margin-top:10px;display:flex;justify-content:flex-end;width:400px">
          <sl-button @click=${() => {
          // @ts-ignore
          this.view.data.cancel()
        }}>Cancel</sl-button>

          <sl-button 
            style="margin-left:10px;"
            variant="primary"
            .disabled=${this.disabled}
            @click=${async () => {
          try {
            const form = this.shadowRoot?.getElementById("create-note-form") as HTMLFormElement;
            const formData = new FormData(form);
            const title = formData.get("title") as string;
            const documentType = formData.get("documentType") as string;
            const editorType = documentType === "richtext" ? "richtext" : "markdown";
            const noteHash = await createNote(this._synStore, title, undefined, `# ${title}\n\n`, editorType);

            const hrlWithContext: WAL = {
              hrl: [this._notebooksStore.dnaHash, noteHash],
              context: {},
            }
            // @ts-ignore
            this.view.data.resolve(hrlWithContext)
          } catch (e) {
            console.log("ERR", e)
            // @ts-ignore
            this.view.reject(e)
          }
        }}>Create</sl-button>
        </div>
      </div>
      `;
    if (this.view.type === "rendered-note") {
      const documentStore = this._synStore.documents.get(this.view.noteHash)!;

      return html`
        <syn-document-context
          .documentstore=${documentStore}
        >
          <rendered-note style="flex: 1;"></rendered-note>
        </syn-document-context>
      `;
    }
    if (this.view.type === "archived-note") {
      return html`
        <div class="column" style="flex: 1;">
          <div class="archived-bar">
            <sl-button circle title=${msg("Back to the notes")} @click=${() => { this.view = { type: "main" } }}>
              <sl-icon .src=${wrapPathInSvg(mdiArrowLeft)} label=${msg("Back to the notes")}></sl-icon>
            </sl-button>
            <span class="archived-label">${msg("Archived")}</span>
            <span>${msg("Read only. To edit this note, restore it in the list.")}</span>
          </div>
          <syn-document-context .documentstore=${this._synStore.documents.get(this.view.noteHash)!}>
            <rendered-note anyStyle style="flex: 1;"></rendered-note>
          </syn-document-context>
        </div>
      `;
    }
    if (this.view.type === "note" || this.view.type === "standalone-note") {
      const documentStore = this._synStore.documents.get(this.view.noteHash)!;
      
      return html`
        <syn-document-context
          .documentstore=${documentStore}
        >
          ${subscribe(
            pipe(
              documentStore.record,
              (record) => decode(record.entry.meta!) as NoteMeta
            ),
            renderAsyncStatus({
              complete: (meta: NoteMeta) => {
                const editorType = meta.editorType || "markdown";
                if (editorType === "richtext") {
                  return html`<richtext-note 
                    @close=${()=>this.view = {
                      type: "main",
                    }}
                    @tag-selected=${(e: CustomEvent) => this.showTagged(e.detail.key)}
                    .reveal=${this.view.type === "note" || this.view.type === "standalone-note" ? this.view.reveal : undefined}
                    .standalone=${this.view.type === "standalone-note"} 
                    style="flex: 1;">
                  </richtext-note>`;
                }
                return html`<markdown-note 
                  @close=${()=>this.view = {
                    type: "main",
                  }}
                  @tag-selected=${(e: CustomEvent) => this.showTagged(e.detail.key)}
                  .reveal=${this.view.type === "note" || this.view.type === "standalone-note" ? this.view.reveal : undefined}
                    .standalone=${this.view.type === "standalone-note"} 
                  style="flex: 1;">
                </markdown-note>`;
              },
              pending: () => html`<div class="column center-content" style="flex: 1;">
                <sl-spinner></sl-spinner>
              </div>`,
              error: (e: Error) => html`<div class="column center-content" style="flex: 1;">
                <span>Error loading note: ${e.message}</span>
              </div>`
            })
          )}
        </syn-document-context>
      `;
    }
    return html`
      <div class="flex-scrollable-parent">
        <div class="flex-scrollable-container">
          <div class="flex-scrollable-y">
            <div class="column" style="flex: 1; margin: 16px">
              ${ this._synStore && this._noteIndex ? html`
              <all-notes
                style="flex: 1;"
                .tagFilter=${this.tagFilter}
                @tag-filter-changed=${(e: CustomEvent) => { this.tagFilter = e.detail }}
                @note-selected=${(e: CustomEvent) => {
                  const { noteHash, reveal, archived } = e.detail;
                  this.view = archived ? { type: "archived-note", noteHash } : { type: "note", noteHash, reveal };
                }}
              ></all-notes>
              `:``}
            </div>
          </div>
        </div>
      </div>
      ${this.renderNewNoteButton()}
    `;
  }

  get _newNoteDialog(): SlDialog {
    return this.shadowRoot?.getElementById("new-note-dialog") as SlDialog;
  }

  @state()
  creatingNote = false;

  async createNote(title: string, documentType: string = "markdown") {
    if (this.creatingNote) return;

    this.creatingNote = true;

    try {
      const editorType = documentType === "richtext" ? "richtext" : "markdown";
      const noteHash = await createNote(this._synStore, title, undefined, `# ${title}\n\n`, editorType);

      this._newNoteDialog.hide();
      (this.shadowRoot?.getElementById("note-form") as HTMLFormElement).reset();

      this.view = {
        type: "note",
        noteHash,
      };
    } catch (e) {
      console.error(e);
      notifyError(msg("Error creating the note"));
    }
    this.creatingNote = false;
  }

  renderNewNoteButton() {
    return html`<sl-button
        variant="primary"
        style="
      margin: 16px;
      position: absolute;
      right: 0;
      bottom: 0;
    "
        @click=${() => this._newNoteDialog.show()}
      >
        ${msg("Create Note")}
      </sl-button>
      <sl-dialog .label=${msg("Create Note")} id="new-note-dialog"
        @sl-show=${() => {
            (this.shadowRoot?.getElementById("note-type") as any).value = getPreferences().newNoteType
          }}
        @sl-initial-focus=${(e: { preventDefault: () => void }) => {
            e.preventDefault();
            const title = this.shadowRoot?.getElementById("title") as unknown as SlInput
            title.focus()
          }}
      >
        <form ${onSubmit((f) => this.createNote(f.title, f.documentType))} id="note-form">
          <sl-input id="title" name="title" .label=${msg("Title")} required></sl-input>
          <br>
          <sl-radio-group id="note-type" label="Select a document type" name="documentType" value="markdown">
            <sl-radio-button value="markdown">Markdown</sl-radio-button>
            <sl-radio-button value="richtext">Rich Text</sl-radio-button>
          </sl-radio-group>
        </form>

        <sl-button slot="footer" @click=${() => this._newNoteDialog.hide()}>
          ${msg("Cancel")}
        </sl-button>

        <sl-button
          slot="footer"
          variant="primary"
          type="submit"
          form="note-form"
          .loading=${this.creatingNote}
        >
          ${msg("Create")}
        </sl-button>
      </sl-dialog> `;
  }

  renderMyProfile() {
    if (
      this._myProfile.value.status !== "complete" ||
      this._myProfile.value.value === undefined
    )
      return html``;
    return html` <div
      class="row"
      style="align-items: center;"
      slot="actionItems"
    >
      <agent-avatar
        .agentPubKey=${this._profilesStore.client.client.myPubKey}
      ></agent-avatar>
      <span style="margin: 0 16px;"
        >${this._myProfile.value.value?.entry.nickname}</span
      >
    </div>`;
  }

  renderFooter() {
    const buttons = html`
    <div style="display:flex;align-items:center;margin-right:${isWeaveContext()? "0px": "40px"};">
      <sl-icon-button 
        style="color:var(--nb-bar-text, white);"
        .src=${wrapPathInSvg(mdiInformation)}
        @click=${() => {
          this._aboutDialog.show()
        }}>
        </sl-icon-button>
      <sl-icon-button style="color:var(--nb-bar-text, white);" class="settings-button" .src=${wrapPathInSvg(mdiCog)} @click=${() => { this._settings.show() }}></sl-icon-button>
      </div>
`

    return html`
    <div class="footer" style="height: 40px; background-color: var(--nb-bar-bg, #0c4a6e); border-top: 1px solid var(--nb-bar-border, transparent); display:flex;align-items:center;">
      <h3 style="color:var(--nb-bar-text, white);margin-left:10px;">${msg("Notebooks")} 
      </h3>
        ${buttons}
    </div>
    `
  }

  @state()
  prefs: Preferences = getPreferences();

  @state()
  rebuilding = false;

  setPref(patch: Partial<Preferences>) {
    this.prefs = setPreferences(patch);
  }

  async rebuildIndex() {
    this.rebuilding = true;
    try {
      await this._noteIndex.rebuild();
    } finally {
      this.rebuilding = false;
    }
  }

  renderSettings() {
    const choice = (e: Event) => (e.target as any).value;
    return html`
      <sl-dialog id="settings" label="Settings" @sl-show=${() => { this.prefs = getPreferences() }}>
        <div class="settings">
          <h4>Preferences</h4>
          <div class="hint">Saved on this device.</div>
          <div class="setting">
            <div>
              <div>Open a note in</div>
              <div class="hint">Markdown notes: the editor, the preview, or both side by side.</div>
            </div>
            <sl-radio-group size="small" value=${this.prefs.openView}
              @sl-change=${(e: Event) => this.setPref({ openView: choice(e) })}>
              <sl-radio-button value="edit">Edit</sl-radio-button>
              <sl-radio-button value="both">Both</sl-radio-button>
              <sl-radio-button value="view">View</sl-radio-button>
            </sl-radio-group>
          </div>
          <div class="setting">
            <div>
              <div>Type for a new note</div>
              <div class="hint">You can still choose when you create a note.</div>
            </div>
            <sl-radio-group size="small" value=${this.prefs.newNoteType}
              @sl-change=${(e: Event) => this.setPref({ newNoteType: choice(e) })}>
              <sl-radio-button value="markdown">Markdown</sl-radio-button>
              <sl-radio-button value="richtext">Rich Text</sl-radio-button>
            </sl-radio-group>
          </div>
          ${isWeaveContext() ? html`
          <div class="setting">
            <div>
              <div>Notifications</div>
              <div class="hint">Tell Moss when someone mentions you or assigns you a comment.</div>
            </div>
            <sl-switch ?checked=${this.prefs.notifications}
              @sl-change=${(e: Event) => this.setPref({ notifications: (e.target as any).checked })}></sl-switch>
          </div>` : ""}

          <h4>Data</h4>
          <div class="setting">
            <div>
              <div>Export all notes</div>
              <div class="hint">Save every note, with its tags and comments, to one .json file.</div>
            </div>
            <sl-button size="small" .loading=${this.exporting} @click=${async () => { await this.doExport() }}>Export</sl-button>
          </div>
          <div class="setting">
            <div>
              <div>Import a Notebooks export</div>
              <div class="hint">Add the notes from a .json file made by Export.</div>
            </div>
            <sl-button size="small" .loading=${this.importing} @click=${() => this._fileInput.click()}>Import</sl-button>
          </div>
          <div class="setting">
            <div>
              <div>Import markdown files</div>
              <div class="hint">Add notes from .md files, a folder, or a .zip of them.</div>
            </div>
            <sl-button size="small" @click=${() => { this._settings.hide(); this._markdownDialog.show() }}>Import</sl-button>
          </div>
          <div class="setting">
            <div>
              <div>Rebuild the note index</div>
              <div class="hint">The list and search read a local index. Rebuild it if they look wrong. No notes change.</div>
            </div>
            <sl-button size="small" .loading=${this.rebuilding} ?disabled=${this.importing || this.importingMarkdown} @click=${() => this.rebuildIndex()}>Rebuild</sl-button>
          </div>
        </div>
      </sl-dialog>`;
  }

  render() {
    if (this._loading)
      return html`<div
        class="row"
        style="flex: 1; height: 100%; align-items: center; justify-content: center;"
      >
        <sl-spinner style="font-size: 2rem"></sl-spinner>
      </div>`;
    if (this.view.type === "standalone-note" || this.view.type === "rendered-note") {
      return this.renderContent()
    }

    return html`
      <input id="file-input" style="display:none" type="file" accept=".json" @change=${(e: any) => { this.onFileSelected(e) }} >

      ${this.renderSettings()}
      <sl-dialog id="markdown-dialog" label="Import markdown files"
        @import-running=${(e: CustomEvent) => { this.importingMarkdown = e.detail }}
        @sl-request-close=${(e: any) => { if ((this.shadowRoot!.querySelector("markdown-import") as any)?.running) e.preventDefault() }}>
        <markdown-import></markdown-import>
      </sl-dialog>
      <sl-dialog label="About Notebooks" id="about-dialog">
          <div class="about">
              <div class="about-head">
                <img src=${logo} alt="" />
                <div>
                  <div class="about-name">Notebooks</div>
                  <div class="small">UI v${__APP_VERSION__} · DNA v${__DNA_VERSION__}</div>
                </div>
              </div>
              <p>Notebooks is a Holochain app for writing notes together in real time, built by Lightning Rod Labs.</p>
              <p> <b>Developers:</b>
                  The source code is <a target="_blank" href="https://github.com/lightningrodlabs/notebooks">in our GitHub repo</a>.
                  Real-time synchronization is powered by <a target="_blank" href="https://github.com/holochain/syn">Syn</a>,
                  a library for building real-time collaboration into Holochain apps.
              </p>
              <p class="small">Copyright © 2023-${new Date().getFullYear()} Harris-Braun Enterprises, LLC. This software is distributed under the MIT License.</p>
          </div>
      </sl-dialog>
      <div class="column" style="flex: 1; display: flex;">
        <div class="fill row" style="width: 100vw; height: 100%;">
          <profile-prompt style="flex: 1;">
            ${this.renderContent()}
          </profile-prompt>
        </div>
        ${this.renderFooter()}
      </div>
    `;
  }

  static styles = [
    css`
      :host {
        display: flex;
        flex: 1;
      }
      .title {
        display:flex;
        align-items: center;
      }
      .back-button {
        color: white;
        font-size: 22px;
      }
      .back-button:hover {
        background: color-mix(in srgb, currentColor 40%, transparent);
        border-radius: 50%;
      }
      sl-dialog::part(body) {
        padding-top: 0;
      }
      .archived-bar {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 8px;
        background: var(--sl-color-neutral-0);
        color: var(--sl-color-neutral-600);
        border-bottom: 1px solid var(--sl-color-neutral-200);
      }
      .archived-label {
        background-color: var(--sl-color-neutral-200);
        color: var(--sl-color-neutral-1000);
        border-radius: 10px;
        font-size: 80%;
        padding: 5px;
      }
      .settings-button {
        font-size: 22px;
      }
      .settings-button:hover {
        background: color-mix(in srgb, currentColor 40%, transparent);
        border-radius: 50%;
      }
      .about-head {
        display: flex;
        align-items: center;
        gap: 16px;
        margin-bottom: 16px;
      }
      .about-head img {
        width: 64px;
        height: 64px;
      }
      .about-name {
        font-size: 1.4rem;
        font-weight: 600;
      }
      .settings h4 {
        margin: 20px 0 0 0;
        padding-bottom: 4px;
        border-bottom: 1px solid var(--sl-color-neutral-200);
      }
      .settings h4:first-child {
        margin-top: 0;
      }
      .setting {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        margin-top: 14px;
      }
      .setting sl-button {
        min-width: 80px;
      }
      .hint {
        font-size: 80%;
        color: var(--sl-color-neutral-600);
        margin-top: 2px;
      }
      .about p {

          margin-bottom:10px;
      }
      .small {
          font-size: 80%;
      }

    `,
    sharedStyles,
  ];
}
