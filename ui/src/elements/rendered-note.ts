import { consume } from "@lit/context";
import { css, html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";

import {
  DocumentStore,
  WorkspaceStore,
  synDocumentContext,
  stateFromDocument,
  freeDocLater,
} from "@holochain-syn/core";
import * as Automerge from "@automerge/automerge";

import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";
import "@shoelace-style/shoelace/dist/components/card/card.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";

import { sharedStyles } from "@holochain-open-dev/elements";
import { EntryHash, HoloHashMap } from "@holochain/client";
import {
  mapAndJoin,
  pipe,
  StoreSubscriber,
} from "@holochain-open-dev/stores";
import { msg } from "@lit/localize";
import { decode } from "@msgpack/msgpack";
import { Marked } from "@ts-stack/markdown";
import {
  TextEditorEphemeralState,
  TextEditorState,
} from "../grammar";
import { stripFrontMatter, textOf } from "../text";
import { commentsView } from "../comments/model";
import { clearRendered, paintRendered, renderedHighlightStyles } from "../comments/rendered-highlights";
import { NoteMeta } from "../types.js";
import { markdownStyles } from "./markdown-styles";
import "./mermaid-diagram";

const WORKSPACE_NOT_FOUND = "The requested workspace was not found";

/**
 * Read-only view of a note that displays only the rendered markdown.
 * It does not join the syn session: it follows the latest committed
 * state of the workspace instead.
 */
@customElement("rendered-note")
export class RenderedNote extends LitElement {
  @consume({ context: synDocumentContext, subscribe: true })
  @property()
  documentStore!: DocumentStore<TextEditorState, TextEditorEphemeralState>;

  @property()
  workspaceName: string = "main";

  /** Show rich text notes too, as their text renders. Moss's rendered view is for markdown notes only. */
  @property({ type: Boolean })
  anyStyle = false;

  _meta = new StoreSubscriber(
    this,
    () =>
      pipe(
        this.documentStore.record,
        (document) => decode(document.entry.meta!) as NoteMeta
      ),
    () => [this.documentStore]
  );

  _state = new StoreSubscriber(
    this,
    () =>
      pipe(
        this.documentStore.allWorkspaces,
        (map) => mapAndJoin(map as unknown as HoloHashMap<Uint8Array, WorkspaceStore<TextEditorState, TextEditorEphemeralState>>, (w) => w.name),
        (allWorkspaces) => {
          const workspace: [EntryHash, String] | undefined = Array.from(
            allWorkspaces.entries() as IterableIterator<[EntryHash, string]>
          ).find(([_hash, name]) => name === this.workspaceName);

          if (!workspace) throw new Error(WORKSPACE_NOT_FOUND);
          return this.documentStore.workspaces.get(workspace[0]);
        },
        (workspaceStore) => workspaceStore!.latestState
      ),
    () => [this.documentStore, this.workspaceName]
  );

  /**
   * The latest committed state as a real Automerge doc (latestState is a
   * plain snapshot without marks), for the comment highlights.
   */
  _doc = new StoreSubscriber(
    this,
    () =>
      pipe(
        this.documentStore.allWorkspaces,
        (map) => mapAndJoin(map as unknown as HoloHashMap<Uint8Array, WorkspaceStore<TextEditorState, TextEditorEphemeralState>>, (w) => w.name),
        (allWorkspaces) => {
          const workspace = Array.from(
            allWorkspaces.entries() as IterableIterator<[EntryHash, string]>
          ).find(([_hash, name]) => name === this.workspaceName);
          if (!workspace) throw new Error(WORKSPACE_NOT_FOUND);
          return this.documentStore.workspaces.get(workspace[0])!.tip;
        },
        (tip) =>
          tip
            ? this.documentStore.resolveCommitState(tip)
            : pipe(this.documentStore.record, (record) => stateFromDocument(record.entry))
      ),
    () => [this.documentStore, this.workspaceName]
  );

  /** The doc last painted; each resolved doc is a wasm handle that must be freed when superseded. */
  private _paintedDoc: Automerge.Doc<TextEditorState> | undefined;

  updated() {
    const container = this.shadowRoot?.querySelector(".markd") as HTMLElement | null;
    const doc = this._doc.value.status === "complete" ? (this._doc.value.value as Automerge.Doc<TextEditorState>) : undefined;
    if (doc !== this._paintedDoc) {
      if (this._paintedDoc) freeDocLater(this._paintedDoc);
      this._paintedDoc = doc;
    }
    paintRendered(this, container, textOf(doc), doc ? commentsView(doc, false) : []);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearRendered(this);
    if (this._paintedDoc) {
      freeDocLater(this._paintedDoc);
      this._paintedDoc = undefined;
    }
  }

  renderLoading() {
    return html`
      <div
        class="row"
        style="flex: 1; align-items: center; justify-content: center"
      >
        <sl-spinner style="font-size: 2rem"></sl-spinner>
      </div>
    `;
  }

  render() {
    switch (this._state.value.status) {
      case "pending":
        return this.renderLoading();
      case "complete":
        const state = this._state.value.value;
        if (!state) return this.renderLoading();
        const richtext = this._meta.value.status === "complete" && this._meta.value.value.editorType === "richtext";
        if (richtext && !this.anyStyle)
          return html`<div class="column center-content" style="flex: 1;">
            <span class="placeholder"
              >${msg(
                "The rendered view is only available for markdown notes."
              )}</span
            >
          </div>`;
        const text = textOf(this._doc.value.status === "complete" && this._doc.value.value ? this._doc.value.value : state, 'original');
        return html`
          <div class="flex-scrollable-parent">
            <div class="flex-scrollable-container">
              <div class="flex-scrollable-y">
                <div class="markd">
                  ${unsafeHTML(Marked.parse(richtext ? stripFrontMatter(text) : text))}
                </div>
              </div>
            </div>
          </div>
        `;
      case "error":
        return html`<div class="column center-content" style="flex: 1;">
          <span class="placeholder"
            >${msg(
              "The note was not found. Try again when one of its past contributors is online."
            )}</span
          >
        </div>`;
    }
  }

  static styles = [
    sharedStyles,
    renderedHighlightStyles,
    markdownStyles,
    css`
      :host {
        display: flex;
        flex: 1;
      }
      .markd {
        display: block;
        word-wrap: normal;
        background-color: var(--sl-color-neutral-0);
        padding: 16px;
        min-height: 100%;
        box-sizing: border-box;
      }

    `,
  ];
}
