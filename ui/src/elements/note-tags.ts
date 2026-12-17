import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { localized, msg } from "@lit/localize";
import { SliceStore } from "@holochain-syn/core";

import "@shoelace-style/shoelace/dist/components/tag/tag.js";

import { textEditorGrammar, TextEditorEphemeralState, TextEditorState } from "../grammar.js";
import { parseTags, tagKey } from "../tags.js";

/**
 * A note's tags as chips, with a box to add more. Changes go through the
 * session like any other edit, so they sync and land in the next commit.
 * Clicking a tag fires `tag-selected` so the app can list notes tagged so.
 */
@localized()
@customElement("note-tags")
export class NoteTags extends LitElement {
  @property({ attribute: false }) tags: string[] = [];

  /** Absent: the tags are shown, not editable. */
  @property({ attribute: false }) slice: SliceStore<TextEditorState, TextEditorEphemeralState> | undefined;

  @state() draft = "";

  private change(fn: (g: ReturnType<typeof textEditorGrammar.changes>) => void) {
    const { slice } = this;
    if (!slice) return;
    slice.change((s, eph) => fn(textEditorGrammar.changes(slice.myPubKey, s, eph)));
  }

  /** Add what was typed; "a, b" adds two. */
  commit() {
    const tags = parseTags(this.draft);
    this.draft = "";
    if (tags.length) this.change((g) => tags.forEach((t) => g.addTag(t)));
  }

  select(tag: string) {
    this.dispatchEvent(new CustomEvent("tag-selected", { bubbles: true, composed: true, detail: { tag, key: tagKey(tag) } }));
  }

  render() {
    return html`
      ${this.tags.map(
        (tag) => html`<sl-tag size="small" pill ?removable=${!!this.slice}
          title="${msg("Show notes tagged")} ${tag}"
          @click=${(e: Event) => {
            // The remove button's click also arrives here; it is not a pick.
            const onRemove = e.composedPath().some((n) => (n as Element).getAttribute?.("part")?.includes("remove-button"));
            if (!onRemove) this.select(tag);
          }}
          @sl-remove=${(e: Event) => { e.stopPropagation(); this.change((g) => g.removeTag(tag)); }}
        >${tag}</sl-tag>`,
      )}
      ${this.slice
        ? html`<input
            class="add"
            .value=${this.draft}
            placeholder=${msg("Add tag")}
            @input=${(e: InputEvent) => { this.draft = (e.target as HTMLInputElement).value; }}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === "Enter" || e.key === ",") { e.preventDefault(); this.commit(); }
              else if (e.key === "Escape") { this.draft = ""; (e.target as HTMLInputElement).blur(); }
            }}
            @blur=${() => this.commit()}
          />`
        : ""}
    `;
  }

  static styles = css`
    :host { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
    sl-tag { cursor: pointer; }
    .add { border: none; outline: none; font: inherit; font-size: 0.85em; width: 7em; background: transparent; color: inherit; }
    .add:focus { border-bottom: 1px solid var(--sl-color-neutral-400); }
  `;
}
