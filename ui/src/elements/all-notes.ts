import { synContext, SynStore } from "@holochain-syn/core";
import { consume } from "@lit/context";
import { css, html, LitElement, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { localized, msg } from "@lit/localize";
import { sharedStyles, wrapPathInSvg } from "@holochain-open-dev/elements";

import "@holochain-open-dev/elements/dist/elements/display-error.js";
import "@holochain-open-dev/profiles/dist/elements/agent-avatar.js";
import "@shoelace-style/shoelace/dist/components/card/card.js";
import "@shoelace-style/shoelace/dist/components/relative-time/relative-time.js";
import "@shoelace-style/shoelace/dist/components/skeleton/skeleton.js";
import "@shoelace-style/shoelace/dist/components/checkbox/checkbox.js";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import { mdiArchive } from "@mdi/js";
import { decodeHashFromBase64 } from "@holochain/client";
import SlCheckbox from "@shoelace-style/shoelace/dist/components/checkbox/checkbox.js";
import { SortDirection } from "./column-label.js";
import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";
import "./search-box.js";
import "@shoelace-style/shoelace/dist/components/tag/tag.js";
import "@shoelace-style/shoelace/dist/components/dropdown/dropdown.js";
import "@shoelace-style/shoelace/dist/components/menu/menu.js";
import "@shoelace-style/shoelace/dist/components/menu-item/menu-item.js";
import { hasAllTags, tagCounts, tagKey } from "../tags.js";
import { getPreferences, setPreferences } from "../preferences.js";
import { SearchPick, SearchSource } from "./search-box.js";
import { entryDisplayTitle, NoteEntry, NoteIndex, noteIndexContext } from "../note-index.js";

/** Rows drawn at first, and added each time the end of the list comes into view. */
const ROW_PAGE = 100

enum SortColumn {
  Created,
  Modified,
  Title,
  Style,
  Author
}

/** One note as the list shows it, read from its index entry. */
type NoteRow = {
  /** EntryHashB64 of the note's document. */
  hash: string,
  title: string,
  created: number,
  modified: number|undefined
  /** AgentPubKeyB64 */
  author: string,
  authorSort: number,
  style: string,
  archived: boolean,
  tags: string[],
  text: string
}

/**
 * The list of notes. It reads the note index (note-index.ts) and holds no
 * per-note stores, so its cost does not grow with what a note costs to load,
 * and it draws only the first rows until the user scrolls for more. Search
 * and the tag filter cover every indexed note, drawn or not.
 */
@localized()
@customElement("all-notes")
export class AllNotes extends LitElement {
  @consume({ context: synContext, subscribe: true })
  synStore!: SynStore;

  @consume({ context: noteIndexContext, subscribe: true })
  noteIndex!: NoteIndex;

  private prefs = getPreferences()

  @state()
  sortColumn: SortColumn = SortColumn[this.prefs.sortColumn as keyof typeof SortColumn] ?? SortColumn.Modified

  @state()
  sortDirection = this.prefs.sortDirection === SortDirection.Ascending ? SortDirection.Ascending : SortDirection.Descending

  @state()
  showArchived = this.prefs.showArchived

  /** How many rows are drawn. */
  @state()
  rowLimit = ROW_PAGE

  /** Tag keys a note must all carry to be listed; owned by the app. */
  @property({ attribute: false })
  tagFilter: string[] = []

  setTagFilter(keys: string[]) {
    this.dispatchEvent(new CustomEvent("tag-filter-changed", { bubbles: true, composed: true, detail: keys }))
  }

  /** The rows the tag filter lets through. */
  get shownRows(): NoteRow[] {
    return this.tagFilter.length ? this.noteRows.filter(n => hasAllTags(n.tags, this.tagFilter)) : this.noteRows
  }

  /** Every listed note; rebuilt from the index before each render. */
  noteRows:NoteRow[] = []

  authors:string[] = []

  private subscribedIndex: NoteIndex | undefined

  private unsubscribe: (() => void) | undefined

  private renderTimer: ReturnType<typeof setTimeout> | undefined

  private moreObserver = new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) this.rowLimit += ROW_PAGE
  })

  /** The index reports in bursts while it builds: redraw at most every 150ms. */
  private scheduleRender() {
    if (this.renderTimer) return
    this.renderTimer = setTimeout(() => {
      this.renderTimer = undefined
      this.requestUpdate()
    }, 150)
  }

  connectedCallback() {
    super.connectedCallback()
    this.requestUpdate()
  }

  disconnectedCallback() {
    super.disconnectedCallback()
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.subscribedIndex = undefined
    this.moreObserver.disconnect()
    if (this.renderTimer) clearTimeout(this.renderTimer)
    this.renderTimer = undefined
  }

  rowOf(e: NoteEntry): NoteRow {
    const doc = e.doc!
    let authorSort = this.authors.indexOf(doc.author)
    if (authorSort === -1) {
      authorSort = this.authors.length
      this.authors.push(doc.author)
    }
    return {
      hash: e.hash,
      title: entryDisplayTitle(e),
      created: doc.created,
      modified: e.modified,
      author: doc.author,
      authorSort,
      style: doc.editorType,
      archived: e.archived,
      tags: e.derived?.tags ?? [],
      text: e.derived?.text ?? "",
    }
  }

  willUpdate(changed: PropertyValues) {
    if (this.noteIndex && this.noteIndex !== this.subscribedIndex) {
      this.unsubscribe?.()
      this.subscribedIndex = this.noteIndex
      this.unsubscribe = this.noteIndex.subscribe(() => this.scheduleRender())
    }
    // A new order or filter starts again from the top.
    if (["sortColumn", "sortDirection", "showArchived", "tagFilter"].some(k => changed.has(k))) this.rowLimit = ROW_PAGE
    this.noteRows = this.noteIndex
      ? this.noteIndex.all().filter(e => e.doc && (this.showArchived || !e.archived)).map(e => this.rowOf(e))
      : []
  }

  updated() {
    // Watch the marker after the last drawn row; observing again reports at
    // once if it is still in view, so short rows keep filling the page.
    this.moreObserver.disconnect()
    const more = this.renderRoot.querySelector("#more")
    if (more) this.moreObserver.observe(more)
  }

  /** The app opens an archived note to read only. `hash` is an EntryHashB64. */
  openNote(hash: string, reveal?: SearchPick["reveal"]) {
    const archived = this.noteRows.some(n => n.hash === hash && n.archived)
    this.dispatchEvent(
      new CustomEvent("note-selected", {
        bubbles: true,
        composed: true,
        detail: { noteHash: decodeHashFromBase64(hash), reveal, archived },
      })
    )
  }

  /** Every note the filters let through, in the list's order, for the search box. */
  searchSources(): SearchSource[] {
    return this.doSort([...this.shownRows]).map(note => ({
      id: note.hash,
      title: note.title,
      text: note.text,
      archived: note.archived,
    }))
  }

  setSort(column: SortColumn, direction:SortDirection) {
    this.sortColumn = column
    this.sortDirection = direction
    setPreferences({ sortColumn: SortColumn[column], sortDirection: direction })
    // The list starts again from its first rows, so show them: a reader far
    // down the old order would otherwise be left in the middle of the new one.
    this.updateComplete.then(() => this.renderRoot.querySelector(".notes")?.scrollIntoView({ block: "start" }))
  }

  @state()
  error = ""

  /** Archive or restore: move the note between the two syn tags. */
  async toggleArchived(note: NoteRow) {
    const hash = decodeHashFromBase64(note.hash)
    const [from, to] = note.archived ? ["arc", "note"] : ["note", "arc"]
    // Show it at once, and hold refreshes so one between the two calls does
    // not see the note under neither tag.
    this.noteIndex.pause()
    this.noteIndex.setArchived(note.hash, !note.archived)
    try {
      await this.synStore.client.removeDocumentTag(hash, from)
      await this.synStore.client.tagDocument(hash, to)
    } catch (e) {
      console.error("Error archiving note", e)
    } finally {
      this.noteIndex.resume()
    }
  }

  /**
   * Sort every row by the chosen column. Rows that are equal there (one
   * author, one style, the same minute) fall back to the most recently
   * changed first, so the order never depends on how the index holds them.
   */
  doSort(notes: NoteRow[]): NoteRow[] {
    const changed = (n: NoteRow) => n.modified || n.created
    const byColumn: Record<SortColumn, (a: NoteRow, b: NoteRow) => number> = {
      [SortColumn.Modified]: (a, b) => changed(a) - changed(b),
      [SortColumn.Created]: (a, b) => a.created - b.created,
      [SortColumn.Title]: (a, b) => a.title.localeCompare(b.title),
      [SortColumn.Author]: (a, b) => a.authorSort - b.authorSort,
      [SortColumn.Style]: (a, b) => a.style.localeCompare(b.style),
    }
    const column = byColumn[this.sortColumn]
    const sign = this.sortDirection === SortDirection.Descending ? -1 : 1
    return notes.sort((a, b) => sign * column(a, b) || changed(b) - changed(a) || a.title.localeCompare(b.title))
  }

  renderNote(note: NoteRow) {
    const createDate = new Date(note.created)
    const modifiedDate = note.modified ? new Date(note.modified) : undefined
    const title = note.title
    const open = () => this.openNote(note.hash)
    const toggle = (e: MouseEvent) => {
      e.stopPropagation()
      this.toggleArchived(note)
    }
    return html`
        <div
          class="note-row"
          tabindex="0"
          @click=${open}
          @keypress=${(e: KeyboardEvent) => { if (e.key === "Enter") open() }}
        >
          <span class="note-title" style="font-size: 18px;">
            ${title}
            ${note.archived ? html`<span class="archived">${msg("Archived")}</span>`:""}
            ${note.tags.map(tag => html`<sl-tag size="small" pill class="row-tag"
              title="${msg("Show notes tagged")} ${tag}"
              @click=${(e: MouseEvent) => {
                e.stopPropagation()
                const key = tagKey(tag)
                if (!this.tagFilter.includes(key)) this.setTagFilter([...this.tagFilter, key])
              }}>${tag}</sl-tag>`)}
          </span>
        
          <span class="note-modified">
            ${modifiedDate ? html`${modifiedDate.toLocaleDateString()} ${modifiedDate.toLocaleTimeString()}` : "never"}
          </span>
          <span class="note-created">
            ${createDate.toLocaleDateString()} ${createDate.toLocaleTimeString()}
          </span>
          <span class="note-style">
            ${note.style === "richtext" ? msg("Rich Text") : msg("Markdown")}
          </span>
          <span class="note-author">
            <agent-avatar .agentPubKey=${decodeHashFromBase64(note.author)}></agent-avatar>
          </span>
          <span class="note-controls" @keypress=${(e: KeyboardEvent) => e.stopPropagation()}>
          ${note.archived
            // A word: every common "unarchive" icon is the archive icon with a small arrow turned round.
            ? html`<sl-button size="small" @click=${toggle}>${msg("Unarchive")}</sl-button>`
            : html`<sl-icon-button title=${msg("Archive")} label=${msg("Archive")} .src=${wrapPathInSvg(mdiArchive)} @click=${toggle}></sl-icon-button>`}
          </span>

        </div>
    `;
  }
 

  /** Active tag filters as removable chips, and a menu of every tag with its count. */
  renderTagFilter() {
    const counts = tagCounts(this.noteRows.map(n => n.tags))
    if (counts.length === 0 && this.tagFilter.length === 0) return ""
    const label = new Map(counts.map(c => [c.key, c.label]))
    return html`
      <sl-dropdown hoist>
        <sl-button slot="trigger" size="small" caret>${msg("Tags")}</sl-button>
        <sl-menu class="tag-menu" @sl-select=${(e: CustomEvent) => {
          const key = e.detail.item.value as string
          this.setTagFilter(this.tagFilter.includes(key) ? this.tagFilter.filter(k => k !== key) : [...this.tagFilter, key])
        }}>
          ${counts.map(c => html`<sl-menu-item type="checkbox" value=${c.key} ?checked=${this.tagFilter.includes(c.key)}>
            ${c.label}<span slot="suffix">${c.count}</span></sl-menu-item>`)}
        </sl-menu>
      </sl-dropdown>
      ${this.tagFilter.map(key => html`<sl-tag size="small" pill removable variant="primary"
        @sl-remove=${() => this.setTagFilter(this.tagFilter.filter(k => k !== key))}>${label.get(key) ?? key}</sl-tag>`)}
    `
  }

  render() {
    const { phase, done, total } = this.noteIndex?.status ?? { phase: "starting", done: 0, total: 0 }
    const starting = phase === "starting"
    const rows = this.doSort([...this.shownRows])

    return html`
      <div class="notes ${this.showArchived ? "with-archived" : ""}">
        <div class="toolbar">
          <slot name="start"></slot>
          ${this.error ? html`
          <display-error
            .headline=${msg("Error fetching notes")}
            .error=${this.error}
          ></display-error>
          `:""}
          <sl-checkbox
            ?checked=${this.showArchived}
            @sl-change=${(e:CustomEvent)=>{
              this.showArchived = (e.target as SlCheckbox).checked
              setPreferences({ showArchived: this.showArchived })
            }}
          >
            show archived
          </sl-checkbox>
          ${starting || phase === "indexing" ? html`<span class="loading">
            <sl-spinner></sl-spinner>
            ${starting ? msg("Loading notes") : html`${msg("Indexing notes")} ${done}/${total}`}
          </span>` : ""}
          ${this.noteIndex?.status.error ? html`<span class="loading" title=${this.noteIndex.status.error}>${msg("Could not refresh the notes")}</span>` : ""}
          ${this.renderTagFilter()}
          <span style="flex: 1;"></span>
          <search-box
            memory="all-notes"
            findKey
            .placeholder=${msg("Search notes")}
            .sources=${this.searchSources()}
            .bounds=${() => this.closest(".flex-scrollable-container")?.getBoundingClientRect()}
            @search-pick=${(e: CustomEvent<SearchPick>) => this.openNote(e.detail.id, e.detail.reveal)}
          ></search-box>
          <div class="end"><slot name="end"></slot></div>
        </div>
        <div class="notes-row notes-header">
          <span class="note-title"> 
            <column-label id="title"
              direction=${this.sortColumn === SortColumn.Title?this.sortDirection:SortDirection.None}
              @column-selected=${(e:any)=>this.setSort(SortColumn.Title, e.detail.direction)}
              >
              ${msg("Title")}
            </column-label>
          </span>
          <span class="note-modified"> 
            <column-label id="modified"
              direction=${this.sortColumn === SortColumn.Modified?this.sortDirection:SortDirection.None}
              @column-selected=${(e:any)=>this.setSort(SortColumn.Modified, e.detail.direction)}
            >${msg("Modified")}
            </column-label >
          </span>
          <span class="note-created"> 
            <column-label id="created"
              direction=${this.sortColumn === SortColumn.Created?this.sortDirection:SortDirection.None}
              @column-selected=${(e:any)=>this.setSort(SortColumn.Created, e.detail.direction)}
            >${msg("Created")}
            </column-label >
          </span>
          <span class="note-style"> 
            <column-label id="style"
              direction=${this.sortColumn === SortColumn.Style?this.sortDirection:SortDirection.None}
              @column-selected=${(e:any)=>this.setSort(SortColumn.Style, e.detail.direction)}>
              ${msg("Style")}
            </column-label>
          </span>
          <span class="note-author"> 
            <column-label id="author"
              direction=${this.sortColumn === SortColumn.Author?this.sortDirection:SortDirection.None}
              @column-selected=${(e:any)=>this.setSort(SortColumn.Author, e.detail.direction)}>
              ${msg("Author")}
            </column-label>
          </span>
          <span class="note-controls"> 
          </span>

        </div>
        ${(rows.length > 0) ? html`
          ${rows.slice(0, this.rowLimit).map(n=>this.renderNote(n))}
          ${rows.length > this.rowLimit ? html`<div id="more" class="more">
            ${msg("Showing")} ${this.rowLimit}/${rows.length}
          </div>` : ""}
        ` :html`
          <div
            class="row"
            style="flex: 1; justify-content: center; align-items: center"
          >
            <span class="placeholder" style="margin: 24px;"
              >${starting ? msg("Loading notes…") : msg("No notes to display.")}</span
            >
          </div>
          `}
      </div>
    `;
    
  }

  static styles = [
    sharedStyles,
    css`
      .notes {
        flex: 1; 
        min-width: 0;
      }
      /* In view while the list scrolls under it. */
      .toolbar {
        position: sticky;
        top: 0;
        z-index: 5;
        display: flex;
        align-items: center;
        gap: 16px;
        padding: 8px 0;
        margin: -8px 0 2px;
        background: var(--nb-page-bg, #ededed);
      }
      .end {
        display: flex;
        align-items: center;
      }
      /* Narrow: drop the Created and Style columns so the rest fit. */
      @media (max-width: 860px) {
        .note-created, .note-style {
          display: none !important;
        }
      }
      .notes-header {
        display:flex; align-items:center; justify-content: space-between;
        border-bottom: solid 1px var(--sl-color-neutral-400);
        width: 100%;
        font-weight: bold;
      }
      .note-row {
        cursor: pointer;
        display:flex; align-items:center; justify-content: space-between;
        padding:5px; 
        width:100%; 
        border-bottom: solid 1px var(--sl-color-neutral-300);
      }
      .note-style {
        display:flex;
        width: 67px;
        margin-left:10px;
        justify-content:flex-start;
      }
      .note-row:hover {
        box-shadow: 1px 1px 8px var(--sl-color-neutral-400);
      }
      .note-title {
        flex: 1;
      }
      .note-author {
        display:flex;
        width: 80px;
        margin-left:10px;
        justify-content:center;
      }
      .note-created, .note-modified {
        display:flex;
        width: 180px;
        margin-left:10px;
        justify-content:flex-start;
      }
      .note-controls {
        display:flex;
        width: 40px;
        margin-left: 4px;
        justify-content:center;
        font-size: 24px;
      }
      /* Room for the Unarchive button, in every row so the columns line up. */
      .with-archived .note-controls {
        width: 92px;
      }
      .loading {
        display: flex;
        align-items: center;
        gap: 6px;
        color: var(--sl-color-neutral-600);
      }
      .more {
        padding: 12px;
        text-align: center;
        color: var(--sl-color-neutral-600);
      }
      .row-tag {
        margin-left: 6px;
        vertical-align: middle;
      }
      .tag-menu {
        max-height: 60vh;
        overflow-y: auto;
      }
      .archived {
        background-color: var(--sl-color-neutral-200);
        border-radius: 10px;
        font-size:80%;
        padding:5px;
      }
      sl-card::part(body) {
        display: flex;
        flex: 1;
      }
      :host {
        display: flex;
      }
    `,
  ];
}
