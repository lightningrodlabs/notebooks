import { ReactiveController, ReactiveControllerHost } from 'lit';
import * as Automerge from '@automerge/automerge';
import { encodeHashToBase64 } from '@holochain/client';
import { SliceStore } from '@holochain-syn/core';
import { TextEditorEphemeralState, TextEditorState, textEditorGrammar } from '../grammar';
import { textOf } from '../text';
import { CommentRange, Segment, segments } from './ranges';
import { commentAt, commentsView, CommentView, visibleRanges } from './model';
import { cursorToPosition } from '../utils';
import { CommentFilter } from './filters';
import { toCriticMarkup } from './criticmarkup';
import { SuggestionRange, suggestionRanges } from '../suggestions/ranges';
import { CommentCounts, countComments } from './counts';
import { scrollPane } from '../scroll';

export interface MarginCard extends CommentView {
  /** px from the top of the editor row, or null for a comment whose text was deleted. */
  anchorTop: number | null;
  /** A new comment only this agent sees until it is saved. */
  pending?: boolean;
}

/**
 * A comment being written: kept out of the shared doc until it is saved. The
 * range is held as cursors so it follows other people's edits: `start` on the
 * first selected character, `end` on the character after the selection.
 */
interface PendingComment {
  id: string;
  start: Automerge.Cursor;
  end: Automerge.Cursor;
  quote: string;
  created: number;
}

/** What an editor element provides so the controller can paint and anchor comments. */
export interface CommentsHost extends ReactiveControllerHost {
  slice: SliceStore<TextEditorState, TextEditorEphemeralState>;
  /** Top of the character at `offset`, relative to the editor row; null when unknown. */
  anchorTop(offset: number): number | null;
  /** Draw (or clear) the highlight segments. */
  paint(segs: Segment[], activeId: string | null): void;
  /** The current selection in markdown offsets, or null when collapsed. */
  commentSelection(): { from: number; to: number } | null;
  /** Draw (or clear) suggestion ranges. No color is passed: the host maps `author` to one. */
  paintSuggestions(ranges: SuggestionRange[], activeId: string | null): void;
}

type Ops = ReturnType<typeof textEditorGrammar.changes>;

const WIDTH_KEY = 'nb-comment-margin-width';
const MIN_WIDTH = 200;
const MAX_WIDTH = 640;
const DEFAULT_WIDTH = 280;

function storedWidth(): number {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY));
    if (n >= MIN_WIDTH && n <= MAX_WIDTH) return n;
  } catch (e) {
    // storage unavailable: use the default
  }
  return DEFAULT_WIDTH;
}

/**
 * Shared by both editors: derives comments, ranges and segments from the live
 * Automerge doc, tracks the active comment, and funnels every mutation through
 * the grammar.
 */
export class CommentsController implements ReactiveController {
  activeId: string | null = null;

  showResolved = false;

  filter: CommentFilter = 'all';

  view: CommentView[] = [];

  ranges: CommentRange[] = [];

  segs: Segment[] = [];

  /** Pending suggestion ranges, by position. */
  suggestionRanges: SuggestionRange[] = [];

  /** Total including resolved ones: whether there is anything to show at all. */
  total = 0;

  /** Open and resolved counts, for the header. */
  counts: CommentCounts = { open: 0, resolved: 0, suggestions: 0 };

  /** Width of the margin column in px; dragged with the divider, remembered per browser. */
  marginWidth = storedWidth();

  private doc: Automerge.Doc<TextEditorState> | undefined;

  private pending: PendingComment | null = null;

  private unsubscribe: (() => void) | undefined;

  /** Whether the host last rendered the margin. */
  private marginShown = false;

  /** The active comment's text and where it was on screen before the margin opened or closed. */
  private held: { offset: number; y: number } | null = null;

  /** The margin opened or closed in the render that is being applied. */
  private marginToggled = false;

  constructor(private host: CommentsHost) {
    host.addController(this);
  }

  hostConnected() {
    this.bind();
  }

  hostDisconnected() {
    this.pending = null;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  /** (Re)subscribe to the host's current slice; call again when the host's `slice` property changes. */
  bind() {
    this.pending = null;
    this.unsubscribe?.();
    this.unsubscribe = this.host.slice.docState.subscribe(doc => {
      this.doc = doc;
      this.recompute();
    });
  }

  get myPubKeyB64(): string {
    return encodeHashToBase64(this.host.slice.myPubKey);
  }

  /** Re-derive from the doc and repaint; also used after the host re-renders its text. */
  recompute() {
    if (!this.doc) return;
    const filter = { filter: this.filter, me: this.myPubKeyB64 };
    this.view = commentsView(this.doc, this.showResolved, filter);
    this.ranges = visibleRanges(this.doc, this.showResolved, filter);
    // Saved: the doc now has it.
    if (this.pending && this.doc.comments?.[this.pending.id]) this.pending = null;
    if (this.pending) {
      const range = this.pendingRange();
      const p = this.pending;
      const card: CommentView = {
        id: p.id, author: this.myPubKeyB64, created: p.created, text: '', quote: p.quote, resolved: false, replies: [], range,
      };
      const at = range ? this.view.findIndex(v => !v.range || v.range.start > range.start) : -1;
      this.view.splice(at === -1 ? this.view.length : at, 0, card);
      if (range) this.ranges = [...this.ranges, range].sort((a, b) => a.start - b.start || a.end - b.end);
    }
    this.segs = segments(this.ranges);
    this.suggestionRanges = suggestionRanges(this.doc);
    this.counts = countComments(this.doc.comments);
    this.total = this.counts.open + this.counts.resolved + this.counts.suggestions + (this.pending ? 1 : 0);
    this.host.paint(this.segs, this.activeId);
    this.host.paintSuggestions(this.suggestionRanges, this.activeId);
    this.host.requestUpdate();
  }

  /** Repaint only (the host rebuilt its view and lost its decorations). */
  repaint() {
    this.host.paint(this.segs, this.activeId);
    this.host.paintSuggestions(this.suggestionRanges, this.activeId);
  }

  /** The comment or suggestion whose text is at `offset` (innermost wins), or null. */
  idAt(offset: number): string | null {
    return commentAt([...this.ranges, ...this.suggestionRanges], offset);
  }

  activate(id: string | null) {
    if (this.activeId === id) return;
    this.activeId = id;
    this.host.paint(this.segs, id);
    this.host.paintSuggestions(this.suggestionRanges, id);
    this.host.requestUpdate();
  }

  /**
   * Call while rendering, with whether the margin is shown. The margin takes
   * width from the text, which wraps again: note where the active comment's
   * text is now, so that `marginRendered` can put it back there. `text` is the
   * element with the text: its scroll container may be inside `row`.
   */
  marginWillRender(shown: boolean, row: HTMLElement | null, text: HTMLElement | null) {
    if (shown === this.marginShown) return;
    this.marginShown = shown;
    this.marginToggled = true;
    this.held = null;
    const range = [...this.ranges, ...this.suggestionRanges].find(r => r.id === this.activeId);
    const pane = text && range ? scrollPane(text) : null;
    const top = range ? this.host.anchorTop(range.start) : null;
    if (!row || !range || !pane || top === null) return;
    const y = row.getBoundingClientRect().top + top;
    const { top: from, bottom: to } = pane.getBoundingClientRect();
    if (y >= from && y <= to) this.held = { offset: range.start, y };
  }

  /**
   * Call after the render. If the margin opened or closed, scrolls the active
   * comment's text back to its place and returns true: the cards' anchors are
   * then out of date. `measure` makes the editor measure its text again.
   */
  marginRendered(row: HTMLElement | null, text: HTMLElement | null, measure?: () => void): boolean {
    if (!this.marginToggled) return false;
    this.marginToggled = false;
    measure?.();
    const { held } = this;
    this.held = null;
    const pane = text && held ? scrollPane(text) : null;
    const top = held ? this.host.anchorTop(held.offset) : null;
    if (row && held && pane && top !== null) pane.scrollTop += row.getBoundingClientRect().top + top - held.y;
    return true;
  }

  setShowResolved(show: boolean) {
    this.showResolved = show;
    this.recompute();
  }

  /**
   * Starts a comment over the editor's selection and makes it active. It stays
   * local (see `PendingComment`) until `setText` saves it; starting another
   * drops an unsaved one.
   */
  createFromSelection(): string | null {
    const sel = this.host.commentSelection();
    const doc = this.doc;
    if (!sel || sel.from === sel.to || !doc || typeof doc.body !== 'string') return null;
    const from = Math.max(0, Math.min(sel.from, doc.body.length));
    const to = Math.max(from, Math.min(sel.to, doc.body.length));
    if (from === to) return null;
    const id = crypto.randomUUID();
    this.pending = {
      id,
      start: Automerge.getCursor(doc, ['body'], from),
      end: Automerge.getCursor(doc, ['body'], to),
      quote: doc.body.slice(from, to),
      created: Date.now(),
    };
    this.activeId = id;
    this.recompute();
    return id;
  }

  /** Where the unsaved comment's text is now, or null when all of it was deleted. */
  private pendingRange(): CommentRange | null {
    if (!this.pending || !this.doc) return null;
    const start = cursorToPosition(this.doc, this.pending.start);
    const end = cursorToPosition(this.doc, this.pending.end);
    if (start === undefined || end === undefined || start >= end) return null;
    return { id: this.pending.id, start, end };
  }

  setFilter(filter: CommentFilter) {
    this.filter = filter;
    this.recompute();
  }

  /** `agent` null unassigns. */
  assign(id: string, agent: string | null) {
    this.change(g => g.setAssignee(id, agent));
  }

  /** Saves a comment's text; for the unsaved comment, adds it to the doc over its current range. */
  setText(id: string, text: string, mentions?: string[]) {
    if (this.pending?.id === id) {
      const range = this.pendingRange();
      if (!range) return; // its text was deleted: the margin says so and keeps the draft
      if (this.doc?.comments?.[id]) return; // already saved
      // `pending` is dropped by recompute once the doc has the comment.
      this.change(g => {
        g.addComment({ id, from: range.start, to: range.end, text });
        if (mentions) g.setCommentText(id, text, mentions);
      });
      return;
    }
    this.change(g => g.setCommentText(id, text, mentions));
  }

  remove(id: string) {
    if (this.pending?.id === id) {
      this.pending = null;
      if (this.activeId === id) this.activeId = null;
      this.recompute();
      return;
    }
    // A pending suggestion is closed with Accept, Reject or Dismiss; deleting it would resolve it silently.
    const rec = this.doc?.comments?.[id];
    if (rec?.kind === 'suggestion' && !rec.resolved) return;
    this.change(g => g.deleteComment(id));
    if (this.activeId === id) this.activeId = null;
  }

  resolve(id: string, resolved: boolean) {
    this.change(g => g.setResolved(id, resolved));
  }

  acceptSuggestion(id: string) {
    this.change(g => g.acceptSuggestion(id));
  }

  rejectSuggestion(id: string) {
    this.change(g => g.rejectSuggestion(id));
  }

  /** Closes a suggestion whose text no longer exists. */
  dismissSuggestion(id: string) {
    this.change(g => g.dismissSuggestion(id));
  }

  reply(id: string, text: string, mentions?: string[]) {
    this.change(g => g.addReply(id, { id: crypto.randomUUID(), text, mentions }));
  }

  setReplyText(id: string, replyId: string, text: string, mentions?: string[]) {
    this.change(g => g.setReplyText(id, replyId, text, mentions));
  }

  removeReply(id: string, replyId: string) {
    this.change(g => g.deleteReply(id, replyId));
  }

  /** Every author key in the document (comments and replies). */
  authors(): string[] {
    const out = new Set<string>();
    for (const c of Object.values(this.doc?.comments ?? {})) {
      out.add(c.author);
      for (const r of c.replies) out.add(r.author);
    }
    return [...out];
  }

  criticMarkup(names: Map<string, string> = new Map()): string {
    if (!this.doc) return '';
    return toCriticMarkup(textOf(this.doc), Object.values(this.doc.comments ?? {}), this.ranges, suggestionRanges(this.doc), names);
  }

  /** Copy the markdown with comments; `nameOf` turns an author key into a display name. */
  async copyCriticMarkup(nameOf?: (author: string) => Promise<string | undefined>): Promise<void> {
    const names = new Map<string, string>();
    if (nameOf) {
      for (const a of this.authors()) {
        try {
          const n = await nameOf(a);
          if (n) names.set(a, n);
        } catch (e) {
          // no profile: the key is shown instead
        }
      }
    }
    await navigator.clipboard.writeText(this.criticMarkup(names));
  }

  /** Pointer-down on the divider between text and margin: drag left to widen the margin. */
  startResize(e: PointerEvent) {
    const divider = e.currentTarget as HTMLElement;
    const startX = e.clientX;
    const startWidth = this.marginWidth;
    const move = (ev: PointerEvent) => {
      this.marginWidth = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, startWidth + (startX - ev.clientX)));
      this.host.requestUpdate();
    };
    const up = () => {
      divider.removeEventListener('pointermove', move);
      divider.removeEventListener('pointerup', up);
      divider.removeEventListener('pointercancel', up);
      try {
        localStorage.setItem(WIDTH_KEY, String(this.marginWidth));
      } catch (err) {
        // storage unavailable: the width lasts for this session
      }
    };
    divider.setPointerCapture(e.pointerId);
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', up);
    divider.addEventListener('pointercancel', up);
    e.preventDefault();
  }

  /** The margin's cards, anchored through the host's geometry. Call after the host has rendered. */
  cards(): MarginCard[] {
    return this.view.map(c => ({
      ...c,
      anchorTop: c.range ? this.host.anchorTop(c.range.start) : null,
      ...(c.id === this.pending?.id ? { pending: true } : {}),
    }));
  }

  private change(fn: (g: Ops) => void) {
    const { slice } = this.host;
    slice.change((state, eph) => fn(textEditorGrammar.changes(slice.myPubKey, state, eph)));
  }
}
