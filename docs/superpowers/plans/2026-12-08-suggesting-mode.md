# Suggesting Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Google-Docs-style Suggesting mode to notes: edits become attributed suggestions that anyone can accept or reject.

**Architecture:** A suggestion is an Automerge mark `suggest:<id>` with value `'ins'` or `'del'` on `body`, plus a `Comment` record with `kind: 'suggestion'`. Pure functions in `ui/src/suggestions/` hold all the rules. The grammar calls them, and both editors route their edits through the grammar. Accept and reject only unmark or delete existing characters.

**Tech Stack:** TypeScript, Lit, Automerge 3 marks and cursors, CodeMirror 5 (markdown editor), ProseMirror (rich text editor), vitest.

**Spec:** `docs/superpowers/specs/2026-12-08-suggesting-mode-design.md`. Read it before any task.

## Global Constraints

- No DNA change. All data lives in the note's Syn/Automerge document.
- `body` stays pure markdown. Write no markup into it.
- Accept, reject and dismiss never insert text.
- Mark name `suggest:<id>`, value `'ins'` or `'del'`, `expand: 'none'`.
- A `suggest:` mark counts only while its record exists, has `kind: 'suggestion'`, and is not resolved.
- The mode (Editing or Suggesting) is local UI state. Do not store it in the document. The default is Editing.
- Every participant can suggest, accept and reject.
- Ids come from `crypto.randomUUID()`.
- Wrap user-facing strings in `msg()` from `@lit/localize`, as the existing elements do.
- Run tests from the repository root: `npx vitest run <path>`. Run all UI tests: `npm run test:ui`.
- Type check: `cd ui && npx tsc --noEmit`.
- Commit messages: plain sentences in the style of `git log`. Add no co-author or tool footer.

## Review Focus

1. A suggested delete or insert that spans a line break. Expected: one suggestion, a `¶` widget at the break, accept and reject work. Test in Task 2 and Task 3.
2. A paste of many lines in Suggesting mode. Expected: one suggestion, not one for each line. Test in Task 2.
3. Typing inside text that another person struck through. Expected: the new text is not struck and survives accept. Test in Task 2.
4. Undo after another person accepted or rejected the suggestion. Expected: the undo does nothing and does not throw. Test in Task 7.
5. A note with pending suggestions opened in the preview, the note list and the markdown export. Expected: all three show the text without the suggestions. Test in Task 5 and Task 6.

## File Structure

| File | Responsibility |
|---|---|
| Create `ui/src/suggestions/types.ts` | Mark names, `SuggestKind` |
| Create `ui/src/suggestions/ranges.ts` | Read pending suggestion ranges from a doc. Build the `original` text. |
| Create `ui/src/suggestions/ops.ts` | The edit rules and accept, reject, dismiss, as functions on the mutable Automerge state |
| Create `ui/src/suggestions/summary.ts` | Card summary text |
| Create `ui/src/suggestions/history.ts` | Undo and redo of suggestion edits |
| Create `ui/src/pm-markdown.ts` | The rich text editor's markdown parser and serializer, moved out of the element |
| Modify `ui/src/comments/types.ts`, `counts.ts`, `model.ts`, `export.ts`, `criticmarkup.ts`, `controller.ts`, `margin-template.ts`, `styles.ts` | Suggestion records beside comments |
| Modify `ui/src/grammar.ts`, `ui/src/text.ts`, `ui/src/note-index.ts` | New operations, text views, title |
| Modify `ui/src/elements/comment-margin.ts`, `syn-md-editor.ts`, `syn-pm-editor.ts`, `markdown-note.ts`, `richtext-note.ts`, `rendered-note.ts`, `diff-viewer.ts`, `ui/src/notebooks-app.ts` | UI and readers |

Each test file sits beside its module as `<name>.test.ts`.

---

## Stage 1

### Task 1: Types, ranges and the `original` text

**Files:**
- Create: `ui/src/suggestions/types.ts`, `ui/src/suggestions/ranges.ts`, `ui/src/suggestions/ranges.test.ts`
- Modify: `ui/src/comments/types.ts`, `ui/src/text.ts`, `ui/src/text.test.ts`

**Interfaces:**
- Produces:

```ts
// suggestions/types.ts
export type SuggestKind = 'ins' | 'del';
export const SUGGEST_PREFIX = 'suggest:';
export const suggestMarkName: (id: string) => string;
export const idOfSuggestMark: (name: string) => string | null;

// comments/types.ts, added to Comment
kind?: 'suggestion';
outcome?: 'accepted' | 'rejected';
closed?: { ins?: string; del?: string };

// suggestions/ranges.ts
export interface SuggestionRange { id: string; kind: SuggestKind; start: number; end: number; author: string }
type DocLike = { body?: string; comments?: Record<string, Comment> };
/** Pending suggestions only, sorted by start then end. Works on a frozen doc and inside Automerge.change. */
export function suggestionRanges(doc: DocLike): SuggestionRange[];
/** `body` without the pending `ins` ranges. */
export function originalText(doc: DocLike): string;

// text.ts
export type TextView = 'raw' | 'original';
export function textOf(state: DocLike | undefined, view: TextView = 'raw'): string;
```

- [ ] **Step 1: Write the failing tests** in `ranges.test.ts`. Build docs with `Automerge.from` and `Automerge.mark`, as `ui/src/comments/model.test.ts` does.

```ts
// body 'hello brave world', record s1 {kind:'suggestion', author:'a', resolved:false}
// mark suggest:s1 = 'ins' over [6,12), mark suggest:s2 = 'del' over [0,5) with a pending record s2
it('reads pending ranges in order', () => expect(suggestionRanges(d)).toEqual([
  { id: 's2', kind: 'del', start: 0, end: 5, author: 'a' },
  { id: 's1', kind: 'ins', start: 6, end: 12, author: 'a' },
]));
it('ignores a mark whose record is resolved', ...);   // set s1.resolved = true → only s2
it('ignores a mark with no record', ...);             // mark suggest:ghost → not returned
it('ignores a comment: mark', ...);
it('original text drops pending ins only', () => expect(originalText(d)).toBe('hello world'));
it('returns [] for a plain object that is not an Automerge doc', ...);
```

In `text.test.ts`: `textOf(d)` is the raw body, `textOf(d, 'original')` is `'hello world'`, `textOf(undefined, 'original')` is `''`.

- [ ] **Step 2: Run** `npx vitest run ui/src/suggestions ui/src/text.test.ts`. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement.** Guard with `Automerge.isAutomerge` as `comments/ranges.ts` does. Inside `Automerge.change` the state is a proxy, and `Automerge.marks(state, ['body'])` works there (see `deleteComment` in `grammar.ts`). Make sure that `suggestionRanges` works on that proxy too.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** "Suggestions: mark names, pending ranges and the original text view".

### Task 2: Edit rules

**Files:**
- Create: `ui/src/suggestions/ops.ts`, `ui/src/suggestions/ops.test.ts`
- Modify: `ui/src/grammar.ts`, `ui/src/grammar.test.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces:

```ts
// suggestions/ops.ts. `state` is the mutable proxy inside Automerge.change. `me` is AgentPubKeyB64.
export interface Span { start: number; end: number }
export interface SuggestEdit {
  /** The suggestion this edit belongs to. Null when the edit only removed the author's own pending text. */
  id: string | null;
  /** Where the inserted text is now, raw offsets after the edit. */
  inserted?: Span;
  /** Ranges this edit newly marked `del`, raw offsets after the edit. */
  marked: Span[];
  /** Own pending `ins` text this edit really deleted. `at` is the raw offset after the edit. */
  removed: Array<{ at: number; text: string; id: string }>;
  /** Raw offset for the caret after a Backspace. */
  caretStart: number;
  /** Raw offset for the caret after the Delete key or an insert. */
  caretEnd: number;
}
export function plainInsert(state, from: number, text: string): void;
export function suggestInsert(state, me: string, from: number, text: string, id?: string): SuggestEdit;
export function suggestDelete(state, me: string, from: number, count: number, id?: string): SuggestEdit;
export function suggestReplace(state, me: string, from: number, count: number, text: string): SuggestEdit;

// grammar.ts: `insert` calls plainInsert. New operations with the same names and arguments
// minus `state` and `me`. Each sets the author's cursor to `caretEnd` and returns the SuggestEdit.
```

Rules that the signatures do not show:

- Id choice for an insert at `from`: reuse the id of the author's own pending range with `start <= from <= end`. Otherwise, create a new id.
- Id choice for a delete of `[from, to)`: reuse the id of the first own pending range with `start <= to && end >= from`. Otherwise, create a new id.
- If an insert is strictly inside a pending `ins` of any author (`start < from < end`), add no mark and no record. Return that id.
- If an insert is strictly inside any `del` range, unmark that mark over the inserted text. `plainInsert` does this too, and does nothing else special.
- `suggestDelete` handles each piece by the table in spec section 4. If a suggestion has no marks left, delete its record.
- `suggestReplace` uses one id. It puts the new text after the last character of the struck range.
- A new record is `{ id, author: me, created: Date.now(), text: '', quote: <summary of this edit>, resolved: false, replies: [], kind: 'suggestion' }`. Call `ensureComments` logic so that `state.comments` exists.

- [ ] **Step 1: Write the failing tests** in `ops.test.ts`. Helper: `run(doc, fn)` wraps `Automerge.change`. Helper: `marksOf(doc)` returns `suggestionRanges(doc)` without `author`.

```ts
it('insert adds text and an ins mark', ...);           // 'ab', insert(1,'X') → body 'aXb', [{kind:'ins',start:1,end:2}]
it('typing on reuses the id', ...);                    // insert(1,'X') then insert(2,'Y') → one id, ins [1,3)
it('insert inside another author ins adds no mark', ...);   // author b types inside a's ins → still one range, one record
it('insert inside a del range is not struck', ...);    // del [0,4) on 'abcd', insert(2,'X') → del [0,2) and [3,5), ins [2,3) with a new id
it('plainInsert inside a del range is not struck', ...);    // same doc → del [0,2) and [3,5), no ins
it('delete marks text and keeps it', ...);             // 'abcd', delete(1,2) → body 'abcd', del [1,3)
it('delete of own pending ins really deletes', ...);   // insert(1,'XY') then delete(1,2) → body back to 'ab', no marks, no record
it('delete of another author ins marks it del', ...);
it('delete over already struck text changes nothing', ...);
it('delete across own ins and plain text does both', ...);  // 'ab' + own ins 'X' at 1, delete(0,3) → body 'ab', del [0,2), removed has 'X'
it('delete across a line break marks the break', ...); // 'a\nb', delete(0,3) → del [0,3)
it('multi-line insert is one suggestion', ...);        // insert(0,'x\ny\nz') → one ins range, one record
it('replace uses one id and puts new text after the old', ...);  // 'abcd', replace(1,2,'X') → body 'abcXd', del [1,3), ins [3,4), same id
it('caretStart and caretEnd bracket a suggested delete', ...);   // delete(1,2) → caretStart 1, caretEnd 3
```

In `grammar.test.ts`: `suggestInsert` through `textEditorGrammar.changes` sets `author` to the caller's key and moves the caller's cursor to the end of the inserted text.

- [ ] **Step 2: Run** `npx vitest run ui/src/suggestions/ops.test.ts ui/src/grammar.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `ops.ts`, then wire the grammar. Work on pieces from the last to the first so that offsets stay valid. Use `Automerge.unmark(state, ['body'], { start, end, expand: 'none' }, name)`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** "Suggestions: insert, delete and replace rules in the grammar".

### Task 3: Accept, reject, dismiss

**Files:**
- Modify: `ui/src/suggestions/ops.ts`, `ui/src/suggestions/ops.test.ts`, `ui/src/grammar.ts`

**Interfaces:**
- Produces:

```ts
export function acceptSuggestion(state, id: string): void;
export function rejectSuggestion(state, id: string): void;
/** For a pending suggestion with no marks left. Sets resolved, no outcome. */
export function dismissSuggestion(state, id: string): void;
// grammar.ts: acceptSuggestion(id), rejectSuggestion(id), dismissSuggestion(id)
```

If the record is missing, is not a suggestion, or is already resolved, all three do nothing. Accept and reject do three steps in order:

1. Copy the current texts into `closed`. Join several ranges of one kind with `' … '`.
2. Change the text from the last range to the first.
3. Set `resolved = true` and `outcome`.
 `deleteComment` in the grammar must also unmark `suggest:<id>`.

- [ ] **Step 1: Write the failing tests.** Helper for concurrency: `const [a, b] = fork(doc)` uses `Automerge.clone` with different actor ids. `merge(a, b)` uses `Automerge.merge` both ways and asserts that both results have equal `body` and equal `suggestionRanges`.

```ts
it('accept keeps ins text and removes del text', ...);   // replace 'abcd' → 'abcXd', accept → body 'aXd', no marks, outcome 'accepted', closed {ins:'X', del:'bc'}
it('reject removes ins text and keeps del text', ...);   // → body 'abcd', outcome 'rejected', same closed
it('accept across a line break joins the lines', ...);   // del over '\n' in 'a\nb' → 'ab'
it('accept twice changes nothing more', ...);
it('dismiss resolves a suggestion with no marks', ...);
describe('concurrent', () => {
  it('accept + accept of a replacement: new text once', ...);      // 'aXd'
  it('reject + reject of a replacement: old text once', ...);      // 'abcd'
  it('accept + reject of a lone ins: text gone', ...);
  it('accept + reject of a lone del: text gone', ...);
  it('accept + reject of a replacement: both gone, closed holds both', ...);  // body 'ad', record.closed = {ins:'X', del:'bc'}
  it('accept while the author extends the ins: late text is plain', ...);     // b adds 'Y' after 'X' offline; merged suggestionRanges is []; body contains 'XY'
});
```

- [ ] **Step 2: Run** `npx vitest run ui/src/suggestions/ops.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** "Suggestions: accept, reject and dismiss, safe under concurrent use".

### Task 4: Suggestions in the comment model, counts and summaries

**Files:**
- Create: `ui/src/suggestions/summary.ts`, `ui/src/suggestions/summary.test.ts`
- Modify: `ui/src/comments/model.ts`, `model.test.ts`, `counts.ts`, `counts.test.ts`

**Interfaces:**
- Produces:

```ts
// summary.ts
/** 'Add: “X”', 'Delete: “bc”', 'Replace: “bc” with “X”'. A text of only line breaks reads 'paragraph'. Each text is cut at 60 characters with '…'. */
export function suggestionSummary(parts: { ins?: string; del?: string }): string;

// model.ts
export interface CommentView extends Comment {
  range: CommentRange | null;
  /** Suggestions only: the pending ranges, in order. Empty for a closed or detached one. */
  suggestion?: SuggestionRange[];
  /** Suggestions only: suggestionSummary of the current ranges, or of `closed` when resolved. */
  summary?: string;
}
// For a suggestion, `range` spans from its first range start to its last range end.

// counts.ts
export interface CommentCounts { open: number; resolved: number; suggestions: number }
// `open` and `resolved` count ordinary comments only. `suggestions` counts pending suggestions.
// headerLabel adds ' · N suggestions' (or ' · 1 suggestion') when suggestions > 0.
```

- [ ] **Step 1: Write the failing tests.** `suggestionSummary` for each of the four forms and the cut. `commentsView` gives a pending suggestion its `range`, `suggestion` and `summary`, and sorts it by position among comments. A resolved suggestion has `summary` from `closed`. `countComments` on two comments and one pending suggestion returns `{ open: 2, resolved: 0, suggestions: 1 }`. `visibleRanges` returns no suggestion ranges (they paint separately).
- [ ] **Step 2: Run** `npx vitest run ui/src/suggestions/summary.test.ts ui/src/comments`. Expected: FAIL.
- [ ] **Step 3: Implement.** Fix every caller of `CommentCounts` that `npx tsc --noEmit` reports.
- [ ] **Step 4: Run** tests and the type check. Expected: PASS, no type errors.
- [ ] **Step 5: Commit** "Suggestions: show in the comment list with their own count and summary".

### Task 5: Readers use the `original` text

**Files:**
- Modify: `ui/src/elements/rendered-note.ts:117,163`, `ui/src/elements/markdown-note.ts:390,593,720,769,795`, `ui/src/elements/richtext-note.ts:362,596,644`, `ui/src/elements/diff-viewer.ts:393,396`, `ui/src/note-index.ts`, `ui/src/note-index.test.ts`

**Interfaces:**
- Produces: `NoteDerived.title: string` (the display title source line), `DERIVE_VERSION = 2`.

- [ ] **Step 1: Write the failing test** in `note-index.test.ts`: a doc with body `'# Old New\ntext'`, where `'New'` (and its space) is a pending `ins`. `deriveNote(doc).text` is the raw body. `entryDisplayTitle` for that entry returns `'Old'`.
- [ ] **Step 2: Run** `npx vitest run ui/src/note-index.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `deriveNote`, keep `text: textOf(state)` and add `title: displayTitleOf(textOf(state, 'original'), '')`. `entryDisplayTitle` uses `e.derived?.title || e.doc?.title`. Bump `DERIVE_VERSION` to 2. Check `note-index-storage.ts` and `note-index-backend.ts` for the `NoteDerived` shape.
- [ ] **Step 4: Change each listed `textOf(x)` call to `textOf(x, 'original')`.** Read the lines first. The line numbers are from commit `90a1b1d`. Leave these calls as they are: the two editor elements, the `text` field in `note-index.ts`, `comments/controller.ts`, and `notebooks-app.ts:420`.
- [ ] **Step 5: Run** `npm run test:ui` and the type check. Expected: PASS.
- [ ] **Step 6: Commit** "Suggestions: preview, title, diff and assets read the note without pending suggestions".

### Task 6: Export, import and the CriticMarkup copy

**Files:**
- Modify: `ui/src/comments/export.ts`, `export.test.ts`, `criticmarkup.ts`, `criticmarkup.test.ts`, `ui/src/export.ts`, `ui/src/export.test.ts`, `ui/src/notebooks-app.ts`

**Interfaces:**
- Produces:

```ts
// comments/export.ts
export interface ExportedComment extends Comment {
  start?: number; end?: number;
  /** Suggestions only: every range with its kind, raw offsets. */
  ranges?: Array<{ kind: SuggestKind; start: number; end: number }>;
}
// toCriticMarkup gains a parameter: suggestions: SuggestionRange[]
```

- [ ] **Step 1: Write the failing tests.**
  - Round trip: build a doc with one comment and one pending replacement. `initialStateWithComments(textOf(doc), exportComments(doc))` gives a doc with equal `body`, equal `suggestionRanges` and equal `commentRanges`.
  - A resolved suggestion exports with no `ranges` and imports with no marks.
  - `toCriticMarkup` on `'abcXd'` with del `[1,3)` and ins `[3,4)` of one id gives `'a{~~bc~>X~~}d'`. A lone ins gives `{++X++}`. A lone del gives `{--bc--}`.
  - The markdown file export of that note is `'abcd'`.
- [ ] **Step 2: Run** `npx vitest run ui/src/comments ui/src/export.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The JSON export keeps the raw text (`notebooks-app.ts:420` is unchanged). Find where the markdown file export takes its text (`ui/src/export.ts` and its callers) and give it `textOf(doc, 'original')`. Pass `suggestionRanges(doc)` from `CommentsController` to `toCriticMarkup`.
- [ ] **Step 4: Run** `npm run test:ui`. Expected: PASS.
- [ ] **Step 5: Commit** "Suggestions: lossless JSON export and import, CriticMarkup copy".

### Task 7: Suggestion history

**Files:**
- Create: `ui/src/suggestions/history.ts`, `ui/src/suggestions/history.test.ts`
- Modify: `ui/src/suggestions/ops.ts`, `ui/src/grammar.ts`

**Interfaces:**
- Consumes: `SuggestEdit` from Task 2.
- Produces:

```ts
export class SuggestHistory {
  /** Call after each suggestion edit, with the doc as it is after the edit. Drops the redo tail. */
  record(edit: SuggestEdit, doc: Automerge.Doc<TextEditorState>): void;
  /** Each takes a function that runs one slice.change. Returns false when there is nothing to do. */
  undo(change: (fn: (state: TextEditorState, me: string) => void) => void): boolean;
  redo(change: (fn: (state: TextEditorState, me: string) => void) => void): boolean;
  clear(): void;
}
```

The entry form is the builder's choice. The behavior is fixed:

- Positions are held as Automerge cursors (`Automerge.getCursor`), resolved with `cursorToPosition` from `ui/src/utils.ts`.
- If the inserted text still has the author's pending `ins` mark, undo of a suggested insert deletes that text.
- Undo of a suggested delete unmarks only the ranges that edit marked. It never inserts the struck text again.
- Undo of "own pending text really deleted" inserts it again with `suggestInsert` and the same id.
- If the suggestion is no longer pending, or a cursor does not resolve, the step does nothing.
- If the last mark of a suggestion goes, delete its record. If redo needs a record that is gone, create it again with the same id.

Add to `ops.ts` whatever small functions the history needs (for example `unmarkSuggestion(state, id, start, end)`).

- [ ] **Step 1: Write the failing tests.**

```ts
it('undo of a suggested delete unmarks and adds no text', ...);     // 'abcd' delete(1,2), undo → body 'abcd', no marks, no record
it('redo marks it again with the same id', ...);
it('undo of a suggested insert removes the text', ...);
it('undo of a replace restores the plain text', ...);               // 'abcXd' → 'abcd', no marks
it('undo restores own pending text that a delete removed', ...);    // insert 'XY', delete it, undo → 'XY' pending again
it('undo after another person accepted does nothing', ...);         // no throw, body unchanged
it('undo after another person edited earlier text hits the right place', ...);  // remote insert at 0 between edit and undo
it('a new edit drops the redo tail', ...);
```

- [ ] **Step 2: Run** `npx vitest run ui/src/suggestions/history.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** "Suggestions: undo and redo of suggestion edits".

### Task 8: Controller and margin cards

**Files:**
- Modify: `ui/src/comments/controller.ts`, `controller.test.ts`, `margin-template.ts`, `styles.ts`, `ui/src/elements/comment-margin.ts`

**Interfaces:**
- Produces:

```ts
// controller.ts
export interface CommentsHost {
  // existing members
  /** Draw (or clear) suggestion ranges. `colorOf` is not needed: the host maps `author` to a color. */
  paintSuggestions(ranges: SuggestionRange[], activeId: string | null): void;
}
class CommentsController {
  suggestionRanges: SuggestionRange[];   // recomputed with the rest
  acceptSuggestion(id: string): void;
  rejectSuggestion(id: string): void;
  dismissSuggestion(id: string): void;
}
// comment-margin.ts emits: suggestion-accept {id}, suggestion-reject {id}, suggestion-dismiss {id}
// styles.ts adds: .nb-suggest-ins, .nb-suggest-del, .nb-suggest-break, .nb-suggest-active
```

Card for a suggestion (`c.kind === 'suggestion'`):

- Body text: `c.summary`. No text input for the first message. Replies work as for a comment.
- Pending with ranges: Accept (check icon) and Reject (close icon) buttons. No Resolve button.
- Pending with no ranges: the line "The suggested text no longer exists." and a Dismiss button.
- Resolved: a label "Accepted" or "Rejected" from `outcome`. No Reopen button. The Delete button stays.
- A blank comment card deletes itself on blur. Make sure that rule does not delete a suggestion, whose `text` is always `''`.

`commentAt` activation: a click inside a suggestion range activates its card. Extend the lookup that both editors use so that it also searches `suggestionRanges`.

Styles: `.nb-suggest-ins` is `color: var(--nb-suggest-color); text-decoration: underline`. `.nb-suggest-del` is `color: var(--nb-suggest-color); text-decoration: line-through`. `.nb-suggest-break` is a `¶` in the same color. The host sets `--nb-suggest-color` for each author. If each agent has a cursor color (`ui/src/elements/agent-cursor.ts`), reuse it.

- [ ] **Step 1: Write the failing test** in `controller.test.ts`, in the style of the existing tests: after a doc update with one pending suggestion, the controller calls `host.paintSuggestions` with its ranges, and `acceptSuggestion` sends the grammar operation.
- [ ] **Step 2: Run** `npx vitest run ui/src/comments/controller.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the controller, then the card. Add a no-op `paintSuggestions` to both editor elements so that the type check passes.
- [ ] **Step 4: Run** `npm run test:ui` and the type check. Expected: PASS.
- [ ] **Step 5: Commit** "Suggestions: margin cards with accept, reject and dismiss".

### Task 9: Markdown editor

**Files:**
- Modify: `ui/src/elements/syn-md-editor.ts`, `ui/src/elements/markdown-note.ts`

**Interfaces:**
- Consumes: grammar operations (Tasks 2, 3), `SuggestHistory` (Task 7), `paintSuggestions` (Task 8).
- Produces: `@property({ type: Boolean }) suggesting = false` on `syn-md-editor`. A two-state control "Editing / Suggesting" in the `markdown-note` toolbar beside the comments toggle, bound to a `@state() _suggesting`.

- [ ] **Step 1: Route edits.** Change the `beforeChange` handler in `syn-md-editor.ts`, near line 430. If `this.suggesting` is true, do this:
  - delete only → `suggestDelete`. insert only → `suggestInsert`. both → `suggestReplace`.
  - Record the returned `SuggestEdit` in a `SuggestHistory` field. Do not push a `LocalHistoryEntry`.
  - After the doc update repaints the editor, set the caret. If the caret was at the end of the deleted range before the change, the key was Backspace: use `caretStart`. Otherwise, use `caretEnd`.
- [ ] **Step 2: Undo and redo.** `onUndoShortcut` and the redo handler call `SuggestHistory.undo` and `redo` while `this.suggesting` is true. Clear the `SuggestHistory` where the element clears `_localChanges` on a slice rebind.
- [ ] **Step 3: Paint.** Implement `paintSuggestions` with `markText`, as `paint` does for comments (near line 515). Use `className` `nb-suggest-ins` or `nb-suggest-del`, plus `nb-suggest-active`, and `css: '--nb-suggest-color: <color>'`. For each line break inside a range, add a bookmark widget `<span class="nb-suggest-break">¶</span>` with `editor.setBookmark(pos, { widget })`. Clear all of them on each repaint.
- [ ] **Step 4: Add the toolbar control** in `markdown-note.ts` and pass `.suggesting=${this._suggesting}` to the editor.
- [ ] **Step 5: Test in the app.** Run the app with two agents. Use `npm start` at the root (see `package.json`). Make sure that each line is true:
  - Type in Suggesting mode: colored, underlined text, one card "Add: …".
  - Select a word and type: struck old text, new text after it, one card "Replace: …".
  - Backspace over plain text: struck text, caret moves left. The Delete key: caret moves right.
  - Paste three lines: one card. Delete across two lines: a `¶` shows at the break.
  - The second agent sees all of it, accepts one and rejects one. Both agents end with the same text.
  - Ctrl+Z after a suggested delete removes the strike and adds no text.
  - The preview shows the note without pending suggestions.
- [ ] **Step 6: Run** `npm run test:ui` and the type check. Expected: PASS.
- [ ] **Step 7: Commit** "Suggesting mode in the markdown editor".

### Task 10: Rich text editor shows suggestions

**Files:**
- Modify: `ui/src/elements/syn-pm-editor.ts`

- [ ] **Step 1: Implement `paintSuggestions`.** Follow `buildCommentDecorations` and the `nb-comments` plugin (lines 49 to 88 and `createCommentsPlugin`). Use `Decoration.inline` with class `nb-suggest-ins` or `nb-suggest-del` and a `style` that sets `--nb-suggest-color`. Map offsets with `offsetToPm`. Skip a range that maps to an empty span (markdown syntax characters have no position). For a range that contains a line break, add a `Decoration.widget` with the `¶` span at the end of the block before the break.
- [ ] **Step 2: Test in the app.** A note has one editor type, so a rich text note cannot get suggestions from the markdown editor. Add a temporary button that calls `suggestReplace` on the selection, and remove it before the commit. Make sure that each line is true:
  - The `ins` and `del` texts are styled.
  - The cards show.
  - Accept and Reject work.
  - A click in suggested text activates its card.
- [ ] **Step 3: Run** `npm run test:ui` and the type check. Expected: PASS.
- [ ] **Step 4: Commit** "Rich text editor: show, accept and reject suggestions".

---

## Stage 2

### Task 11: Move the rich text markdown converters out and test the round trip

**Files:**
- Create: `ui/src/pm-markdown.ts`, `ui/src/pm-markdown.test.ts`
- Modify: `ui/src/elements/syn-pm-editor.ts`

**Interfaces:**
- Produces:

```ts
export const richTextSchema: Schema;                       // the schema the element builds near line 275
export function markdownToDoc(text: string): PMNode;       // was createDocFromText + parseInlineFormatting
export interface Serialized { markdown: string; pmToMd: Map<number, number>; mdToPm: Map<number, number> }
export function docToMarkdown(doc: PMNode): Serialized;    // was docToText + buildPositionMaps + mapTextContent
```

This is a move with no behavior change. The element keeps thin methods that call these and store the maps.

- [ ] **Step 1: Move the code.** Run `npm run test:ui` and the type check. Expected: PASS.
- [ ] **Step 2: Write the round-trip test.**

```ts
const samples = [
  '# Title\n\nplain paragraph',
  'a **bold** and *em* and `code` and ***both***',
  'a _em_ with underscores and __strong__',
  '- one\n- two\n\n1. first\n2. second',
  '* star list\n+ plus list',
  '> quote line one\n> quote line two',
  '![alt](http://x/y.png) and [link](http://x)',
  'line one\nline two\n\n\nthree blank lines above',
  '---\ntitle: x\n---\n\n# After front matter',
  'trailing spaces  \nand a tab\tinside',
  '```\ncode block\n```',
];
it.each(samples)('round trips %j', s => expect(docToMarkdown(markdownToDoc(s)).markdown).toBe(s));
```

Also run every note body in `ui/src/fixtures/export-*.json` through the same check.

- [ ] **Step 3: Run** `npx vitest run ui/src/pm-markdown.test.ts`. Record which samples fail.
- [ ] **Step 4: Decide for each failure.** A failure has a cost. Suggesting mode on such a note creates suggestions on text the user did not touch.
  - If the fix is small, fix the converter and keep the sample. An example is a node attribute that keeps the original list marker or emphasis character.
  - If a construct cannot round trip, move the sample to a second list `knownLossy` with `it.fails`. An example is a code block that the schema does not have. Then export `roundTrips(text: string): boolean` from `pm-markdown.ts`. Task 12 uses it to refuse Suggesting mode on such a note.
  - If more than three samples need `knownLossy`, stop and report to the owner.
- [ ] **Step 5: Run** `npm run test:ui`. Expected: PASS.
- [ ] **Step 6: Commit** "Rich text: markdown converters in their own module, with a round-trip test".

### Task 12: Suggesting in the rich text editor

**Files:**
- Modify: `ui/src/elements/syn-pm-editor.ts`, `ui/src/elements/richtext-note.ts`

**Interfaces:**
- Consumes: grammar operations and `SuggestHistory`. If Task 11 produced `roundTrips`, this task uses it too.
- Produces: `@property({ type: Boolean }) suggesting = false` on `syn-pm-editor`. The same toolbar control in `richtext-note`.

- [ ] **Step 1: Route the diff.** Change `syncDocumentToSyn`, near line 1125. If `this.suggesting` is true, turn the one diff into one call: delete only → `suggestDelete`, insert only → `suggestInsert`, both → `suggestReplace`. Record the `SuggestEdit` in a `SuggestHistory` field.
- [ ] **Step 2: Rebuild after the edit.** After a suggested delete, `body` still has the text and the ProseMirror document does not. The state subscriber returns early because `stateText === this.lastStateText` (near line 1224). Move the rebuild part of the subscriber (from "Capture current cursor position" to the dispatch) into a method `rebuildFromBody(caret?: number)`. Call it from the subscriber as now. After the `slice.change` in Step 1, compare `docToMarkdown(view.state.doc).markdown` with `textOf(state)`. If they differ, call `rebuildFromBody` with `queueMicrotask`. Pass the caret: `caretStart` for Backspace, `caretEnd` otherwise. Find the key from the transaction: if the selection before the transaction was at the end of the deleted range, it was Backspace.
- [ ] **Step 3: Block formatting.** Add a plugin with `filterTransaction(tr)`: if `this.suggesting` is true, `tr.docChanged` is true, the transaction has no `remote` meta, and any step is not a `ReplaceStep`, return false. Disable the formatting toolbar buttons in `richtext-note.ts` while suggesting, with the title "Formatting is not available in Suggesting mode".
- [ ] **Step 4: Undo and redo.** Replace the `'Mod-z': undo` binding (near line 310) and the redo bindings with new commands. If `this.suggesting` is true, the commands call `SuggestHistory.undo` and `redo`. Otherwise, they call `prosemirror-history`. Follow each with `rebuildFromBody`. Clear the `SuggestHistory` on a slice rebind.
- [ ] **Step 5: Refuse lossy notes.** If Task 11 did not export `roundTrips`, skip this step. If `roundTrips` returns false for the note's `original` text, disable the Suggesting control. Give it this title: "This note has markdown that the rich text editor rewrites. Use the markdown editor to suggest."
- [ ] **Step 6: Test in the app** with two agents on one rich text note. Make sure that each line is true:
  - Type, Backspace, the Delete key, select and type, paste: same results as Task 9 Step 5.
  - Backspace at the start of a paragraph: the two paragraphs stay apart, a struck `¶` shows, the card reads "Delete: paragraph". Accept joins them.
  - Enter in the middle of a paragraph: a colored `¶`, the card reads "Add: paragraph". Reject joins them.
  - Ctrl+B does nothing and the bold button is disabled.
  - Type a few words fast. No character is lost or doubled and the caret does not jump.
  - Switch to Editing: bold works again and Ctrl+Z uses the normal history.
- [ ] **Step 7: Run** `npm run test:ui` and the type check. Expected: PASS.
- [ ] **Step 8: Commit** "Suggesting mode in the rich text editor for text changes".

### Task 13: Release note

**Files:**
- Modify: `RELEASE.md` (follow its existing form)

- [ ] **Step 1: Add** a note: "Suggesting mode. A client older than this version shows pending suggestions as ordinary text, with no marking."
- [ ] **Step 2: Commit** "Release note for suggesting mode".
