import { css, html, LitElement } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { consume } from "@lit/context";
import { localized, msg } from "@lit/localize";
import { decode } from "@msgpack/msgpack";
import { synContext, SynStore, DocumentStore } from "@holochain-syn/core";
import { toPromise } from "@holochain-open-dev/stores";
import { sharedStyles } from "@holochain-open-dev/elements";

import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/checkbox/checkbox.js";
import "@shoelace-style/shoelace/dist/components/progress-bar/progress-bar.js";

import { createNote } from "../index.js";
import {
  MarkdownNote,
  MarkdownPlan,
  ReadFailure,
  parseMarkdownNote,
  planMarkdownImport,
  readPicked,
} from "../markdown-import.js";

/**
 * Import markdown files as notes: a zip of them (a HackMD export, say), some
 * picked files, or a folder. Shows what will be created before anything is
 * written.
 */
@localized()
@customElement("markdown-import")
export class MarkdownImport extends LitElement {
  @consume({ context: synContext })
  synStore!: SynStore;

  @query("#pick-zip") _zipInput!: HTMLInputElement;

  @query("#pick-files") _filesInput!: HTMLInputElement;

  @query("#pick-folder") _folderInput!: HTMLInputElement;

  @state() reading = false;

  @state() readDone = 0;

  @state() readTotal = 0;

  @state() failures: ReadFailure[] = [];

  @state() error = "";

  @state() notes: MarkdownNote[] = [];

  @state() existingTitles = new Set<string>();

  @state() ignoreEmpty = true;

  @state() skipExisting = true;

  @state() running = false;

  @state() created = 0;

  @state() result: { created: number; failed: string[]; cancelled: boolean } | undefined;

  /** Set by Cancel; the run stops before the next note. */
  @state() cancelling = false;

  get plan(): MarkdownPlan | undefined {
    if (this.notes.length === 0) return undefined;
    return planMarkdownImport(this.notes, this.existingTitles, {
      ignoreEmptyUntitled: this.ignoreEmpty,
      skipExistingTitles: this.skipExisting,
    });
  }

  /** Clear everything, ready for a fresh pick. */
  reset() {
    for (const input of [this._zipInput, this._filesInput, this._folderInput]) if (input) input.value = "";
    this.notes = [];
    this.failures = [];
    this.error = "";
    this.result = undefined;
  }

  /** Titles of every note, archived ones included. */
  async loadExistingTitles(): Promise<Set<string>> {
    const titles = new Set<string>();
    for (const tag of ["note", "arc"]) {
      const docs = await toPromise(this.synStore.documentsByTag.get(tag));
      for (const docStore of Array.from(docs.values() as IterableIterator<DocumentStore<any, any> | undefined>)) {
        if (docStore) {
          const record = await toPromise(docStore.record);
          const title = (decode(record.entry.meta!) as { title?: string }).title;
          if (title) titles.add(title);
        }
      }
    }
    return titles;
  }

  async choose(e: Event) {
    const input = e.target as HTMLInputElement;
    const picked = Array.from(input.files ?? []);
    this.reset();
    if (picked.length === 0) return;
    this.reading = true;
    this.readDone = 0;
    this.readTotal = 0;
    try {
      const [{ files, failed }, titles] = await Promise.all([
        readPicked(picked, (done, total) => {
          this.readDone = done;
          this.readTotal = total;
        }),
        this.loadExistingTitles(),
      ]);
      this.failures = failed;
      this.existingTitles = titles;
      this.notes = files.map(parseMarkdownNote);
      if (this.notes.length === 0 && failed.length === 0) this.error = msg("No markdown files found in what you picked.");
    } catch (err) {
      this.error = String(err);
    } finally {
      this.reading = false;
    }
  }

  async go() {
    const plan = this.plan;
    if (!plan) return;
    this.running = true;
    this.dispatchEvent(new CustomEvent("import-running", { bubbles: true, composed: true, detail: true }));
    this.created = 0;
    this.cancelling = false;
    const failed: string[] = [];
    for (const note of plan.create) {
      if (this.cancelling) break;
      try {
        await createNote(this.synStore, note.title, undefined, note.text, "markdown", undefined, note.tags);
        this.created += 1;
      } catch (err) {
        console.error("Error importing markdown note", note.name, err);
        failed.push(`${note.name}: ${err}`);
      }
    }
    const created = this.created;
    const cancelled = this.cancelling;
    this.cancelling = false;
    this.reset();
    this.result = { created, failed, cancelled };
    this.running = false;
    this.dispatchEvent(new CustomEvent("import-running", { bubbles: true, composed: true, detail: false }));
    this.dispatchEvent(new CustomEvent("imported", { bubbles: true, composed: true, detail: { created } }));
  }

  renderPlan(plan: MarkdownPlan) {
    return html`
      <div class="plan">
        <p><strong>${plan.create.length}</strong> ${msg("note(s) will be created.")}</p>
        ${plan.emptyUntitled.length
          ? html`<sl-checkbox ?checked=${this.ignoreEmpty} ?disabled=${this.running}
              @sl-change=${(e: any) => (this.ignoreEmpty = e.target.checked)}>
              ${msg("Skip")} ${plan.emptyUntitled.length} ${msg('empty "Untitled" note(s)')}
            </sl-checkbox>`
          : ""}
        ${plan.existing.length
          ? html`<sl-checkbox ?checked=${this.skipExisting} ?disabled=${this.running}
              @sl-change=${(e: any) => (this.skipExisting = e.target.checked)}>
              ${msg("Skip")} ${plan.existing.length} ${msg("note(s) with the title of an existing note")}
            </sl-checkbox>`
          : ""}
        ${this.running
          ? html`<div class="progress">
                <sl-progress-bar value=${(100 * this.created) / plan.create.length}></sl-progress-bar>
                <span>${this.created}/${plan.create.length}</span>
              </div>
              <sl-button ?disabled=${this.cancelling} @click=${() => (this.cancelling = true)}>
                ${this.cancelling ? msg("Cancelling…") : msg("Cancel")}
              </sl-button>`
          : html`<sl-button variant="primary" ?disabled=${plan.create.length === 0} @click=${() => this.go()}>
              ${msg("Import")}
            </sl-button>`}
      </div>
    `;
  }

  render() {
    const plan = this.plan;
    const busy = this.reading || this.running;
    return html`
      <p>${msg("Pick a zip of markdown files (a HackMD export, for example), individual .md files, or a folder. A title and tags in YAML front matter are used.")}</p>
      <input id="pick-zip" type="file" hidden @change=${this.choose} />
      <input id="pick-files" type="file" multiple hidden @change=${this.choose} />
      <input id="pick-folder" type="file" webkitdirectory multiple hidden @change=${this.choose} />
      <div class="pickers">
        <sl-button ?disabled=${busy} @click=${() => this._zipInput.click()}>${msg("Zip file…")}</sl-button>
        <sl-button ?disabled=${busy} @click=${() => this._filesInput.click()}>${msg("Files…")}</sl-button>
        <sl-button ?disabled=${busy} @click=${() => this._folderInput.click()}>${msg("Folder…")}</sl-button>
      </div>
      ${this.reading ? html`<p>${msg("Reading")} ${this.readDone}/${this.readTotal}…</p>` : ""}
      ${this.error ? html`<p class="error">${this.error}</p>` : ""}
      ${this.failures.length
        ? html`<p class="error">${this.failures.length} ${msg("file(s) could not be read:")}</p>
            <ul class="error">${this.failures.map((f) => html`<li>${f.name}: ${f.error}</li>`)}</ul>`
        : ""}
      ${plan ? this.renderPlan(plan) : ""}
      ${this.result
        ? html`<p>${this.result.created} ${msg("note(s) created.")}
              ${this.result.cancelled ? msg("Import cancelled; re-pick to import the rest, skipping titles already present.") : ""}</p>
            ${this.result.failed.length
              ? html`<p class="error">${this.result.failed.length} ${msg("note(s) failed:")}</p>
                  <ul class="error">${this.result.failed.map((f) => html`<li>${f}</li>`)}</ul>`
              : ""}`
        : ""}
    `;
  }

  static styles = [
    sharedStyles,
    css`
      :host { display: block; }
      .pickers { display: flex; gap: 8px; }
      .plan { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; margin-top: 12px; }
      .progress { display: flex; align-items: center; gap: 8px; width: 100%; }
      .progress sl-progress-bar { flex: 1; }
      .error { color: #b91c1c; }
      ul.error { max-height: 10em; overflow: auto; font-size: 0.85em; }
    `,
  ];
}
