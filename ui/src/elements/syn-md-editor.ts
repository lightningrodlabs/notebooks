import { css, html, LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { getFolkColors, SliceStore } from '@holochain-syn/core';
import '@vanillawc/wc-codemirror/index.js';
import * as Automerge from '@automerge/automerge';
import {
  AgentPubKey,
  decodeHashFromBase64,
  encodeHashToBase64,
} from '@holochain/client';
import { sharedStyles, wrapPathInSvg } from '@holochain-open-dev/elements';
import { derived, get, StoreSubscriber } from '@holochain-open-dev/stores';
import { consume } from '@lit/context';
import { ProfilesStore, profilesStoreContext } from '@holochain-open-dev/profiles';
import { toPromise } from '@holochain-open-dev/stores';
import { styleMap } from 'lit/directives/style-map.js';
import { query } from 'lit/decorators.js';
import { mdiCommentPlusOutline } from '@mdi/js';
import '@shoelace-style/shoelace/dist/components/button/button.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import { cursorToPosition } from '../utils.js';
import { textOf } from '../text.js';
import { nearestOccurrence, Reveal } from '../search.js';
import { CommentsController, CommentsHost } from '../comments/controller.js';
import { Segment } from '../comments/ranges.js';
import { SuggestionRange } from '../suggestions/ranges.js';
import { SuggestHistory } from '../suggestions/history.js';
import {
  caretAfterSuggest, lineBreaks, runSuggestOp, suggestClassName, suggestOpFor,
} from '../suggestions/editor-change.js';
import { selectionRanges, selectionStyle } from '../selections.js';
import { placeAddButton } from '../comments/add-button.js';
import { commentStyles } from '../comments/styles.js';
import './comment-margin.js';
import { CommentMargin } from './comment-margin.js';
import { commentMarginTemplate } from '../comments/margin-template.js';
import { Person } from '../comments/people.js';
import type { SuggestEdit } from '../suggestions/ops.js';
import {
  AgentSelection,
  TextEditorEphemeralState,
  TextEditorState,
  textEditorGrammar,
} from '../grammar.js';
import './agent-cursor.js';

type CodeMirrorPosition = {
  line: number;
  ch: number;
  sticky?: 'before' | 'after';
  xRel?: number;
};

type TextEditorChange = {
  canceled?: boolean;
  from: CodeMirrorPosition;
  to: CodeMirrorPosition;
  text: string[];
  removed?: string[];
  origin?: string;
  cancel(): void;
};

/** A position in the body that survives other people's edits: an Automerge cursor. */
type HistoryAnchor = {
  cursor: Automerge.Cursor | null;
};

type EditorChangePatch = {
  anchor: HistoryAnchor;
  deleteCount: number;
  insertText: string;
};

type LocalHistoryEntry = {
  undo: EditorChangePatch;
  redo: EditorChangePatch;
};

/** CodeMirror's own light colors, as theme colors; adopted into its shadow root, after its style sheet. */
const codeMirrorTheme = css`
  .CodeMirror {
    background: var(--sl-color-neutral-0);
    color: var(--sl-color-neutral-1000);
  }
  .CodeMirror-scrollbar-filler,
  .CodeMirror-gutter-filler {
    background-color: var(--sl-color-neutral-0);
  }
  .CodeMirror-gutters {
    background-color: var(--sl-color-neutral-50);
    border-right-color: var(--sl-color-neutral-200);
  }
  .CodeMirror-linenumber {
    color: var(--sl-color-neutral-500);
  }
  .CodeMirror-cursor {
    border-left-color: currentColor;
  }
  .CodeMirror-selected {
    background: var(--nb-selection, #d9d9d9);
  }
  .CodeMirror-focused .CodeMirror-selected,
  .CodeMirror-line::selection,
  .CodeMirror-line > span::selection,
  .CodeMirror-line > span > span::selection {
    background: var(--nb-selection, #d7d4f0);
  }
  .cm-s-default .cm-header { color: var(--nb-code-blue, blue); }
  .cm-s-default .cm-quote { color: var(--nb-code-green, #090); }
  .cm-s-default .cm-keyword { color: var(--nb-code-purple, #708); }
  .cm-s-default .cm-atom { color: var(--nb-code-purple, #219); }
  .cm-s-default .cm-number { color: var(--nb-code-green, #164); }
  .cm-s-default .cm-def { color: var(--nb-code-blue, #00f); }
  .cm-s-default .cm-variable-2 { color: var(--nb-code-teal, #05a); }
  .cm-s-default .cm-variable-3 { color: var(--nb-code-green, #085); }
  .cm-s-default .cm-type { color: var(--nb-code-green, #085); }
  .cm-s-default .cm-comment { color: var(--nb-code-orange, #a50); }
  .cm-s-default .cm-string { color: var(--nb-code-red, #a11); }
  .cm-s-default .cm-string-2 { color: var(--nb-code-orange, #f50); }
  .cm-s-default .cm-meta { color: var(--nb-code-gray, #555); }
  .cm-s-default .cm-qualifier { color: var(--nb-code-gray, #555); }
  .cm-s-default .cm-builtin { color: var(--nb-code-purple, #30a); }
  .cm-s-default .cm-tag { color: var(--nb-code-green, #170); }
  .cm-s-default .cm-attribute { color: var(--nb-code-blue, #00c); }
  .cm-s-default .cm-link { color: var(--nb-code-blue, #00c); }
  .cm-s-default .cm-error { color: var(--nb-code-red, #f00); }
`;

/** The revealed search hit's highlight; adopted into CodeMirror's shadow root. */
const searchHitStyles = css`
  .nb-search-hit {
    background: #fde68a;
    color: #1a1a1a;
    border-radius: 2px;
  }
`;

@customElement('syn-md-editor')
export class SynMarkdownEditor extends LitElement implements CommentsHost {
  private _editorHistoryKeyMap = {
    'Ctrl-Z': () => {
      this.onUndoShortcut();
    },
    'Cmd-Z': () => {
      this.onUndoShortcut();
    },
    'Shift-Ctrl-Z': () => {
      this.onRedoShortcut();
    },
    'Shift-Cmd-Z': () => {
      this.onRedoShortcut();
    },
    'Ctrl-Y': () => {
      this.onRedoShortcut();
    },
    'Cmd-Y': () => {
      this.onRedoShortcut();
    },
  };

  @property({ type: Object })
  slice!: SliceStore<TextEditorState, TextEditorEphemeralState>;

  @property({ type: Function})
  doSet = (val:string) => {
    const e = this.editorEl
    e.set(val)
  }

  @state()
  _localChanges: LocalHistoryEntry[] = [];

  @state()
  _localChangeCurrentIndex: number = -1;

  /**
   * Suggesting mode: edits become suggestions. The note shell owns the mode.
   * Each mode keeps its own undo stack, and undo acts on the current mode's.
   */
  @property({ type: Boolean })
  suggesting = false;

  /** Undo and redo of the edits made in Suggesting mode. */
  private _suggestHistory = new SuggestHistory();

  // docState (the live automerge doc), not state: cursor and undo anchors
  // resolve element ids via Automerge.getObjectId, which needs a real
  // document — on the materialized toJS snapshot it throws "must be the
  // document root" for every index past 0
  _state = new StoreSubscriber(
    this,
    () => this.slice.docState,
    () => [this.slice]
  );

  _cursors = new StoreSubscriber(
    this,
    () => this.slice.ephemeral,
    () => [this.slice]
  );

  _lastCursorPosition = 0;

  /** Comments: derived state, mutations and margin cards (see comments/controller.ts). */
  comments = new CommentsController(this);

  @consume({ context: profilesStoreContext, subscribe: true })
  profilesStore!: ProfilesStore;

  /** Everyone with a profile in the group, for mentions and assignment. */
  private _people = new StoreSubscriber(
    this,
    () => this.profilesStore.allProfiles,
    () => [this.profilesStore]
  );

  private people(): Person[] {
    const v = this._people.value;
    if (!v || v.status !== 'complete') return [];
    return Array.from(v.value.entries())
      .filter(([, profile]) => !!profile?.entry) // a profile still loading
      .map(([key, profile]) => ({ key: encodeHashToBase64(key), name: profile.entry.nickname }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Nickname for an author key, for the markdown copy. */
  private nameOf = async (author: string): Promise<string | undefined> => {
    if (!this.profilesStore) return undefined;
    const store = this.profilesStore.profiles.get(decodeHashFromBase64(author));
    if (!store) return undefined;
    const profile = await toPromise(store);
    return profile?.entry.nickname;
  };

  /** Whether the margin is shown; the note shell owns it and listens for `show-comments`. */
  @property({ type: Boolean })
  showComments = false;

  /** Card to focus once the margin is on screen (it may only appear after the shell re-renders). */
  private _pendingFocus: string | null = null;

  /** Card to scroll into view, without focus, after the margin opened. */
  private _pendingShow: string | null = null;

  /** A search hit to select and scroll to once the note's text is in the editor. */
  @property({ type: Object })
  reveal: Reveal | undefined;

  private _revealed: Reveal | undefined;

  /** Highlight on the revealed hit, which shows even while the editor is not focused. */
  private _searchMark: { clear(): void } | undefined;

  private clearSearchMark() {
    this._searchMark?.clear();
    this._searchMark = undefined;
  }

  private applyReveal() {
    const r = this.reveal;
    if (!r || r === this._revealed || !this.editor) return;
    const text = this.editor.getValue();
    if (!text) return; // the note's text has not arrived yet
    this._revealed = r;
    const range = nearestOccurrence(text, r.query, r.offset);
    if (!range) return;
    if (r.focus !== false) this.editor.focus();
    const from = this.editor.posFromIndex(range[0]);
    const to = this.editor.posFromIndex(range[1]);
    // An origin makes beforeSelectionChange publish it as my cursor, so the next sync keeps it.
    this.editor.setSelection(from, to, { origin: '+search', scroll: false });
    this.clearSearchMark();
    this._searchMark = this.editor.markText(from, to, { className: 'nb-search-hit' });
    requestAnimationFrame(() => {
      this.editor.getWrapperElement().querySelector('.nb-search-hit')?.scrollIntoView({ block: 'center' });
    });
  }

  private requestShowComments() {
    this.dispatchEvent(new CustomEvent('show-comments', { bubbles: true, composed: true }));
  }

  @query('.nb-row') private rowEl!: HTMLDivElement;

  @query('.nb-text') private textEl!: HTMLDivElement;

  @query('comment-margin') private marginEl!: CommentMargin | null;

  /** CodeMirror TextMarkers currently painted for comments. */
  private _commentMarks: Array<{ clear(): void }> = [];

  /** Where the floating "+ Comment" button sits while there is a selection, relative to the text column. */
  @state() private _addButton: { left: number; top: number } | null = null;

  _cursorPosition = 0;

  editor: any;

  get editorEl() {
    return this.shadowRoot?.getElementById('editor')! as any;
  }

  refreshEditor() {
    if (!this.editor) return;

    this.editor.refresh();
    this.requestUpdate();
  }

  /**
   * CodeMirror caches where each line is and measures again only when the window
   * resizes. The comment margin and the split view's divider also change the
   * width, which wraps the text again: without a refresh, a mouse position maps
   * to the text that was there before.
   */
  private watchWidth() {
    let width = this.textEl.clientWidth;
    new ResizeObserver(() => {
      const now = this.textEl.clientWidth;
      if (now === 0 || now === width) return; // 0: hidden
      width = now;
      this.refreshEditor();
      this.updateAddButton({ anchor: this.editor.getCursor('anchor'), head: this.editor.getCursor('head') });
    }).observe(this.textEl);
  }

  focusEditor() {
    if (!this.editor) return;

    this.editor.focus();
    this.editor.getInputField()?.focus();
  }

  get canUndo() {
    if (this.suggesting) return this._suggestHistory.canUndo;
    return this._localChangeCurrentIndex >= 0;
  }

  get canRedo() {
    if (this.suggesting) return this._suggestHistory.canRedo;
    return this._localChangeCurrentIndex < this._localChanges.length - 1;
  }

  private emitHistoryState() {
    this.dispatchEvent(
      new CustomEvent('history-state-changed', {
        detail: {
          canUndo: this.canUndo,
          canRedo: this.canRedo,
        },
        bubbles: true,
        composed: true,
      })
    );
  }

  private createHistoryAnchorForDoc(doc: TextEditorState, index: number): HistoryAnchor {
    try {
      return { cursor: Automerge.getCursor(doc as any, ['body'], index) };
    } catch (e) {
      return { cursor: null };
    }
  }

  private createHistoryAnchor(index: number): HistoryAnchor {
    const doc = this._state.value;
    return doc ? this.createHistoryAnchorForDoc(doc, index) : { cursor: null };
  }

  private resolveHistoryAnchorForDoc(doc: TextEditorState, anchor: HistoryAnchor): number | undefined {
    if (!anchor.cursor) return 0;
    return cursorToPosition(doc as any, anchor.cursor);
  }

  applyChange(change: EditorChangePatch | undefined) {
    if (!change) return undefined;

    let inverseChange: EditorChangePatch | undefined;

    this.slice.change((state, eph) => {
      const from = this.resolveHistoryAnchorForDoc(state, change.anchor);
      if (from === undefined) return;

      const deletedText = textOf(state).slice(from, from + change.deleteCount);
      const grammar = textEditorGrammar.changes(this.slice.myPubKey, state, eph);

      if (change.deleteCount > 0) {
        grammar.delete(from, change.deleteCount);
      }

      if (change.insertText.length > 0) {
        grammar.insert(from, change.insertText);
      }

      if (change.deleteCount > 0 || change.insertText.length > 0) {
        inverseChange = {
          anchor: this.createHistoryAnchorForDoc(state, from),
          deleteCount: change.insertText.length,
          insertText: deletedText,
        };
      }
    });

    return inverseChange;
  }

  /** Runs a SuggestHistory step in one synchronous slice change. */
  private suggestHistoryChange = (fn: (state: TextEditorState, me: string) => void) => {
    const me = encodeHashToBase64(this.slice.myPubKey);
    this.slice.change(state => fn(state, me));
  };

  onUndoShortcut() {
    if (this.suggesting) {
      // Even when no step acted: dead steps were dropped, so the buttons may change.
      this._suggestHistory.undo(this.suggestHistoryChange);
      this.emitHistoryState();
      return;
    }
    if (this._localChangeCurrentIndex < 0) return;

    const historyIndex = this._localChangeCurrentIndex;
    const change = this._localChanges[historyIndex];
    const inverseChange = this.applyChange(change?.undo);
    if (!inverseChange) return;

    this._localChanges = this._localChanges.map((entry, index) =>
      index === historyIndex
        ? {
            ...entry,
            redo: inverseChange,
          }
        : entry
    );

    this._localChangeCurrentIndex -= 1;
    this.emitHistoryState();
  }

  onRedoShortcut() {
    if (this.suggesting) {
      // Even when no step acted: dead steps were dropped, so the buttons may change.
      this._suggestHistory.redo(this.suggestHistoryChange);
      this.emitHistoryState();
      return;
    }
    if (this._localChangeCurrentIndex >= this._localChanges.length - 1) return;

    const nextIndex = this._localChangeCurrentIndex + 1;
    const change = this._localChanges[nextIndex];
    const inverseChange = this.applyChange(change?.redo);
    if (!inverseChange) return;

    this._localChanges = this._localChanges.map((entry, index) =>
      index === nextIndex
        ? {
            ...entry,
            undo: inverseChange,
          }
        : entry
    );

    this._localChangeCurrentIndex = nextIndex;
    this.emitHistoryState();
  }

  /** Subscribe the CodeMirror instance to the slice's state; re-run whenever `slice` changes. */
  private _sliceUnsub: (() => void) | undefined;

  private bindSlice() {
    if (!this.editor) return;
    // History anchors are cursors into the previous note; none of them may be replayed here.
    this._localChanges = [];
    this._localChangeCurrentIndex = -1;
    this._suggestHistory.clear();
    this.emitHistoryState();
    this._sliceUnsub?.();
    this._sliceUnsub = derived([this.slice.docState, this.slice.ephemeral], i => i).subscribe(
      ([state, cursors]) => {
        const stateText = textOf(state);
        const myAgentSelection =
          cursors[encodeHashToBase64(this.slice.myPubKey)];

        if (this.editor.doc.getValue() !== stateText) {
          // console.log("Setting State Text")
          this.editor.doc.setValue(stateText);
          // console.log("Done setting State Text")
          // setValue dropped the comment marks with the old text.
          this.comments.repaint();
        }
        if (myAgentSelection) {
          if (stateText.length > 0) {
            const position = cursorToPosition(state, myAgentSelection.cursor) ?? 0;

            this.editor.doc.setSelection(
              this.editor.posFromIndex(position),
              this.editor.posFromIndex(
                position + myAgentSelection.characterCount
              )
            );
          } else {
            this.editor.doc.setSelection(
              this.editor.posFromIndex(0),
              this.editor.posFromIndex(0)
            );
          }
          // These selections carry no origin, so beforeSelectionChange skips the button.
          this.updateAddButton({ anchor: this.editor.getCursor('anchor'), head: this.editor.getCursor('head') });
        }
        this.paintSelections(state, cursors);
      }
    );
    this.comments.bind();
  }

  updated(changed: Map<string | number | symbol, unknown>) {
    if (changed.has('slice') && this.editor) this.bindSlice();
    if (changed.has('suggesting')) this.emitHistoryState();
    this.applyReveal();
    if (this.comments.marginRendered(this.rowEl, this.textEl, () => this.editor?.refresh())) {
      // The cards' anchors are from before the text wrapped again: show the card after the next render.
      if (!this._pendingFocus) this._pendingShow = this.comments.activeId;
      this.requestUpdate();
      return;
    }
    if (this.marginEl) {
      if (this._pendingFocus) this.marginEl.focusCard(this._pendingFocus);
      else if (this._pendingShow) this.marginEl.showCard(this._pendingShow);
    }
    if (this.marginEl) this._pendingFocus = null;
    this._pendingShow = null;
  }

  firstUpdated() {
    // CodeMirror draws inside <wc-codemirror>'s own shadow root, where this
    // element's styles do not reach: give it the theme, comment and search highlight styles.
    const cmRoot = this.editorEl.shadowRoot as ShadowRoot | null;
    const sheets = [codeMirrorTheme.styleSheet, commentStyles.styleSheet, searchHitStyles.styleSheet].filter((x): x is CSSStyleSheet => !!x);
    if (cmRoot) cmRoot.adoptedStyleSheets = [...cmRoot.adoptedStyleSheets, ...sheets];
    this.editor = this.editorEl.editor;
    this.editor.setOption('lineWrapping', true)
    this.editor.addKeyMap(this._editorHistoryKeyMap);
    this.emitHistoryState();

    setTimeout(() => {
      this.editor.getInputField().click();
    }, 500);

    this.bindSlice();
    this.watchWidth();

    this.editor.on('beforeChange', (_:any, e: TextEditorChange) => {
      if (e.origin === 'setValue') return;
      e.cancel();

      const fromIndex = this.editor.indexFromPos({
        line: e.from.line,
        ch: e.from.ch,
      });
      const toIndex = this.editor.indexFromPos({
        line: e.to.line,
        ch: e.to.ch,
      });
      const insertedText = e.text.join('\n');
      if (this.suggesting) {
        // Undo and redo come from our own history; CodeMirror's stays empty.
        if (e.origin !== 'undo' && e.origin !== 'redo') this.onSuggestedChange(fromIndex, toIndex, insertedText);
        return;
      }
      // A beforeChange event has no `removed`: read the text while the editor still holds it.
      const removedText = this.editor.getRange(e.from, e.to);
      const redoStart = this.createHistoryAnchor(fromIndex);

      if (toIndex > fromIndex) {
        this.onTextDeleted(fromIndex, toIndex - fromIndex);
      }

      if (e.text[0] !== '' || e.text.length > 1) {
        this.onTextInserted(fromIndex, insertedText);
      }

      const historyEntry: LocalHistoryEntry = {
        redo: {
          anchor: redoStart,
          deleteCount: toIndex - fromIndex,
          insertText: insertedText,
        },
        undo: {
          // Taken after the edit. A cursor follows its character, so the one
          // taken before an insert ends up after the inserted text.
          anchor: this.createHistoryAnchorForDoc(get(this.slice.docState), fromIndex),
          deleteCount: insertedText.length,
          insertText: removedText,
        },
      };

      if (e.origin !== 'undo' && e.origin !== 'redo') {
        if (this._localChangeCurrentIndex < this._localChanges.length - 1) {
          this._localChanges = this._localChanges.slice(0, this._localChangeCurrentIndex + 1);
        }

        this._localChanges = [...this._localChanges, historyEntry];
        this._localChangeCurrentIndex = this._localChanges.length - 1;
        this.emitHistoryState();
      }
    });

    this.editor.on('beforeSelectionChange', (_:any, e:any) => {
      if (e.origin !== undefined && e.origin !== '+search') this.clearSearchMark();
      if (e.origin !== undefined) {
        const ranges = e.ranges;
        // @ts-ignore
        const transformedRanges = ranges.map(r => ({
          from: this.editor.indexFromPos(r.anchor),
          to: this.editor.indexFromPos(r.head),
        }));
        this.onSelectionChanged(transformedRanges);
        this.updateAddButton(ranges[0]);
        // A click into commented text activates that comment and opens the
        // margin. CodeMirror swallows the native click, so the mouse-driven
        // caret move is the signal; keyboard moves only change the active card.
        const { from, to } = transformedRanges[0];
        if (from === to && (e.origin === '*mouse' || e.origin === '+move')) {
          const id = this.comments.idAt(from);
          this.comments.activate(id);
          if (id && e.origin === '*mouse') this.requestShowComments();
        }
      }
    });
  }

  disconnectedCallback() {
    this.editor?.removeKeyMap(this._editorHistoryKeyMap);
    this._sliceUnsub?.();
    this._sliceUnsub = undefined;
    super.disconnectedCallback();
  }

  // ---- comments (CommentsHost) ----

  /** CodeMirror TextMarkers and `¶` bookmarks currently painted for suggestions. */
  private _suggestMarks: Array<{ clear(): void }> = [];

  paintSuggestions(ranges: SuggestionRange[], activeId: string | null) {
    if (!this.editor) return;
    for (const m of this._suggestMarks) m.clear();
    this._suggestMarks = [];
    // Skip while the editor shows older text than Syn: the state subscriber
    // repaints after setValue. Read the store, which a change updates at once.
    const doc = this.slice ? get(this.slice.docState) : undefined;
    const body = doc ? textOf(doc) : undefined;
    if (body === undefined || this.editor.doc.getValue() !== body) return;
    for (const r of ranges) {
      const { r: red, g, b } = getFolkColors(r.author);
      const css = `--nb-suggest-color: rgb(${red},${g},${b})`;
      const className = suggestClassName(r.kind, r.id === activeId);
      this._suggestMarks.push(
        this.editor.markText(this.editor.posFromIndex(r.start), this.editor.posFromIndex(r.end), { className, css })
      );
      // A line break has no glyph to color: draw a ¶ before it.
      for (const at of lineBreaks(body, r.start, r.end)) {
        const widget = document.createElement('span');
        widget.className = `nb-suggest-break ${className}`;
        widget.setAttribute('style', css);
        widget.textContent = '¶';
        this._suggestMarks.push(this.editor.setBookmark(this.editor.posFromIndex(at), { widget }));
      }
    }
  }

  /** CodeMirror TextMarkers on the text other people have selected. */
  private _selectionMarks: Array<{ clear(): void }> = [];

  private paintSelections(doc: Automerge.Doc<TextEditorState>, cursors: TextEditorEphemeralState) {
    for (const m of this._selectionMarks) m.clear();
    this._selectionMarks = selectionRanges(doc, cursors, encodeHashToBase64(this.slice.myPubKey)).map(r =>
      this.editor.markText(this.editor.posFromIndex(r.start), this.editor.posFromIndex(r.end), { css: selectionStyle(getFolkColors(r.agent)) })
    );
  }

  paint(segs: Segment[], activeId: string | null) {
    if (!this.editor) return;
    for (const m of this._commentMarks) m.clear();
    this._commentMarks = [];
    // Skip while the editor still shows older text than Syn: the state
    // subscriber repaints after setValue.
    if (this._state.value && this.editor.doc.getValue() !== textOf(this._state.value)) return;
    for (const seg of segs) {
      const active = activeId !== null && seg.ids.includes(activeId);
      const className = `nb-comment nb-depth-${Math.min(seg.ids.length, 3)}${active ? ' nb-comment-active' : ''}`;
      this._commentMarks.push(
        this.editor.markText(this.editor.posFromIndex(seg.start), this.editor.posFromIndex(seg.end), {
          className,
          attributes: { 'data-comment-ids': seg.ids.join(' ') },
        })
      );
    }
  }

  anchorTop(offset: number): number | null {
    if (!this.editor || !this.rowEl) return null;
    const coords = this.editor.charCoords(this.editor.posFromIndex(offset), 'window');
    return coords.top - this.rowEl.getBoundingClientRect().top;
  }

  commentSelection(): { from: number; to: number } | null {
    if (!this.editor) return null;
    const from = this.editor.indexFromPos(this.editor.getCursor('from'));
    const to = this.editor.indexFromPos(this.editor.getCursor('to'));
    return from < to ? { from, to } : null;
  }

  private updateAddButton(range: { anchor: CodeMirrorPosition; head: CodeMirrorPosition } | undefined) {
    if (!range || !this.textEl) {
      this._addButton = null;
      return;
    }
    const a = this.editor.indexFromPos(range.anchor);
    const h = this.editor.indexFromPos(range.head);
    // No button on a dismissed selection: it comes back when the selection changes.
    const done = this._dismissedSelection;
    if (done && done.from === Math.min(a, h) && done.to === Math.max(a, h)) {
      this._addButton = null;
      return;
    }
    this._dismissedSelection = null;
    if (a === h) {
      this._addButton = null;
      return;
    }
    const end = a > h ? range.anchor : range.head;
    const coords = this.editor.charCoords(end, 'window');
    this._addButton = placeAddButton(coords, this.textEl.getBoundingClientRect(), this.textEl.scrollTop, this.textEl.scrollLeft);
  }

  /** The selection that must not show the button: it just got a comment, or the user went on to the preview. */
  private _dismissedSelection: { from: number; to: number } | null = null;

  /** Hide "+ Comment" until the selection changes. */
  dismissAddButton() {
    this._dismissedSelection = this.commentSelection();
    this._addButton = null;
  }

  private addCommentFromSelection() {
    const id = this.comments.createFromSelection();
    this.dismissAddButton();
    if (!id) return;
    this._pendingFocus = id;
    this.requestShowComments();
    this.requestUpdate();
  }

  /**
   * Whether a mouse button is down on the text. A press can open the margin (on
   * commented text) or close it (it drops an empty new comment). Either wraps
   * the text again under the pointer, so it waits for the release.
   */
  @state() private _pressing = false;

  private _marginShown = false;

  private onPress() {
    this._pressing = true;
    const release = () => {
      this._pressing = false;
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
  }

  private renderMargin() {
    const c = this.comments;
    if (!this._pressing) this._marginShown = this.showComments && c.total > 0;
    c.marginWillRender(this._marginShown, this.rowEl, this.textEl);
    if (!this._marginShown) return html``;
    return commentMarginTemplate(c, this.people(), this.nameOf);
  }

  /** A change in Suggesting mode: one suggestion operation, recorded for undo, then the caret. */
  private onSuggestedChange(from: number, to: number, text: string) {
    const op = suggestOpFor(from, to, text);
    if (!op) return;
    const selection = {
      anchor: this.editor.indexFromPos(this.editor.getCursor('anchor')),
      head: this.editor.indexFromPos(this.editor.getCursor('head')),
    };
    let edit: SuggestEdit | undefined;
    this.slice.change((state, eph) => {
      const grammar = textEditorGrammar.changes(this.slice.myPubKey, state, eph);
      edit = runSuggestOp(grammar, op);
      // The grammar put my cursor at caretEnd; the subscriber moves the caret to my cursor.
      const caret = caretAfterSuggest(edit, selection, { from, to });
      if (caret !== edit.caretEnd) grammar.changeSelection(caret, 0);
    });
    if (!edit) return;
    // slice.change is synchronous, so docState already holds the edit.
    this._suggestHistory.record(edit, get(this.slice.docState));
    this.emitHistoryState();
  }

  onTextInserted(from: number, text: string) {
    this.slice.change((state, eph) =>
      textEditorGrammar
        .changes(this.slice.myPubKey, state, eph)
        .insert(from, text)
    );
  }

  onTextDeleted(from: number, characterCount: number) {
    this.slice.change((state, eph) =>
      textEditorGrammar
        .changes(this.slice.myPubKey, state, eph)
        .delete(from, characterCount)
    );
  }

  onSelectionChanged(ranges: Array<{ from: number; to: number }>) {
    console.log("selectionChanged")
    this.slice.change((state, eph) =>
      textEditorGrammar
        .changes(this.slice.myPubKey, state, eph)
        .changeSelection(ranges[0].from, ranges[0].to - ranges[0].from)
    );
  }

  renderCursor(agent: AgentPubKey, agentSelection: AgentSelection) {
    const position = cursorToPosition(this._state.value, agentSelection.cursor);
    if (position === undefined) return html``;
    if (!this.editor) return html``;

    if (this.editorEl.value.length < position) return html``;

    const coords = this.editor.cursorCoords(
      this.editor.posFromIndex(position),
      'local'
    );

    if (!coords) return html``;

    return html`<agent-cursor
      style=${styleMap({
        left: `${coords.left + 30}px`,
        top: `${coords.top}px`,
      })}
      class="cursor"
      .agent=${agent}
    ></agent-cursor>`;
  }

  render() {
    if (this._state.value === undefined) return html``;

    return html`
      <div class="nb-row">
      <div class="nb-text"
        style="position: relative; overflow: auto; flex: 1; background-color: var(--sl-color-neutral-0);"
      >
        <wc-codemirror
          id="editor"
          mode="markdown"
          style="height: auto;"
          viewport-margin="infinity"
          @pointerdown=${() => this.onPress()}
        >
        </wc-codemirror>

        ${Object.entries(this._cursors.value)
          .filter(
            ([pubKeyB64, _]) =>
              pubKeyB64 !== encodeHashToBase64(this.slice.myPubKey)
          )
          .map(([pubKeyB64, position]) =>
            this.renderCursor(decodeHashFromBase64(pubKeyB64), position)
          )}
        ${this._addButton ? html`<sl-button class="nb-add-comment" size="small" variant="primary" circle
            style=${styleMap({ left: `${this._addButton.left}px`, top: `${this._addButton.top}px` })}
            title="Add comment"
            @mousedown=${(e: MouseEvent) => e.preventDefault()}
            @click=${() => this.addCommentFromSelection()}>
            <sl-icon .src=${wrapPathInSvg(mdiCommentPlusOutline)}></sl-icon>
          </sl-button>` : ''}
      </div>
      ${this.renderMargin()}
      </div>
    `;
  }

  static styles = [
    sharedStyles,
    commentStyles,
    css`
      :host {
        display: flex;
        flex: 1;
        position: relative;
        min-height: 100%;
        box-sizing: border-box;
      }
      .cursor {
        position: absolute;
      }
    `,
  ];
}
