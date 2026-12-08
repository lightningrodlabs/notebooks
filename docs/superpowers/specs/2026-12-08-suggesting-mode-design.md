# Suggesting mode: design

## 1. Goal

A participant switches a note from Editing to Suggesting. Their edits then become suggestions: added text shows in their color, removed text shows struck through. Each suggestion has a card in the margin with its author, Accept and Reject buttons, and replies. Other participants see suggestions in real time and anyone can accept or reject them. This matches the "Suggesting" mode in Google Docs.

Scope of this design:

- Stage 1: create suggestions in the markdown editor. Show, accept and reject them in both editors.
- Stage 2: create text suggestions (insert, delete, replace) in the rich text editor.

Non-goals:

- Suggestions for formatting changes in the rich text editor (bold, heading, list type). These come later.
- Roles or permissions. Every participant can suggest, accept and reject.
- A DNA change. The data lives in the note's Syn/Automerge document.

Anti-goals:

- Markup written into the markdown. The body stays pure markdown.
- Any accept or reject that inserts text. Two people who act on the same suggestion at the same time must never duplicate text.

## 2. Approaches

Four designs exist in open source software.

| Design | Examples | Deleted text | Why not here |
|---|---|---|---|
| A. Marks in the document | prosemirror-suggest-changes, Fidus Writer, Tiptap, manuscripts track-changes-plugin | stays in the text, marked | chosen |
| B. Markup in the text | CriticMarkup, Obsidian Commentator | stays in the text, wrapped in `{-- --}` | Breaks the pure markdown rule. Concurrent edits can split a delimiter. |
| C. Side list of ranges | Overleaf `ranges-tracker` | removed, copy kept in a record | Reject reinserts text. Two concurrent rejects insert it twice. Overleaf avoids this with a server that orders operations. |
| D. Branch plus diff | Yjs v14 attribution, Patchwork, `@codemirror/merge` | not in main, drawn from the diff | Workspaces and the diff viewer already give this. A diff hunk has no stable id for a card, an author or a reply thread. |

Design A is chosen. Accept and reject only unmark characters or delete characters that exist. If two people apply the same operation concurrently, the result is the same. Design A also reuses the machinery that comments use: Automerge marks on `body`, records beside the text, margin cards.

## 3. Data model (`ui/src/grammar.ts`, `ui/src/comments/types.ts`)

A suggestion is one record plus marks on `body`.

- Mark name: `suggest:<id>`. Mark value: `'ins'` or `'del'`. `expand: 'none'`.
- One id can have `ins` ranges and `del` ranges. A replacement is one suggestion with both.
- The record is a `Comment` in `doc.comments` with two new optional fields:

```ts
interface Comment {
  // existing fields
  /** Absent for an ordinary comment. */
  kind?: 'suggestion';
  /** Set when a suggestion is accepted or rejected. `resolved` is set to true at the same time. */
  outcome?: 'accepted' | 'rejected';
  /** The suggested texts at the time the suggestion was closed. The closed card shows them. */
  closed?: { ins?: string; del?: string };
}
```

A suggestion record has `text: ''` and `quote` set to a summary made at creation. Its replies, mentions and notifications work as they do for a comment. A closed suggestion stays in the list of resolved cards, as a resolved comment does. (My call: this reuses the reply thread, mentions, notifications and filters. A separate `doc.suggestions` map copies all of that.)

Two comment modules need changes for this reuse. `comments/counts.ts` must count suggestions apart from comments. `comments/model.ts` must read the range of a suggestion from its `suggest:` marks, so that the record does not show as a detached comment.

A `suggest:` mark counts only while its record exists and is not resolved. Painting and the `textOf` views treat any other `suggest:` mark as absent. This covers one case: a person accepts a suggestion while another person, offline, extends it. The late text then shows as plain text.

The ranges of a suggestion are never stored in the record. Read them from `Automerge.marks(doc, ['body'])`.

## 4. Editing rules in Suggesting mode

The mode is local UI state for each participant and each open note. It is not stored in the document. The default is Editing.

The grammar gets two new operations. Both take the id of the suggestion to extend, or create a new record.

`suggestInsert(from, text, id)`:

1. Splice the text into `body`.
2. Mark the inserted range `suggest:<id>` = `'ins'`.

`suggestDelete(from, count, id)` handles each piece of the range by what covers it:

| The piece is | Action |
|---|---|
| inside a pending `ins` of the same author | Delete the text. The suggestion shrinks. |
| already marked `del` by anyone | No change. |
| anything else, including another author's pending `ins` | Mark it `suggest:<id>` = `'del'`. |

If a suggestion has no marks left after `suggestDelete`, delete its record.

Choosing the id:

- If the edit touches or is adjacent to a pending suggestion of the same author, reuse that id.
- A selection that is typed over uses one id for the `del` and the `ins`.
- Otherwise, create a new id with `crypto.randomUUID()`.

Caret after a suggested delete: Backspace leaves the caret at the start of the struck text. The Delete key moves it to the end. Without this, repeated presses of Delete stop at the first struck character.

Inserts inside a marked range, in both modes. Automerge gives text that is typed inside a marked range the same mark.

- Inside a pending `ins` of any author: the text joins that suggestion. Suggesting mode adds no second mark.
- Inside a `del` range: without a fix, the new text is struck through and accept deletes it. `grammar.insert` and `suggestInsert` must unmark that `del` mark over the inserted text. This splits the deletion in two. In Suggesting mode the inserted text then gets a new id.

A delete made in Editing mode is unchanged. Deleting text that is marked `del` removes it, which is the same as accepting that part.

## 5. Accept and reject

Both are grammar operations that read the current ranges of `suggest:<id>` and work from the last range to the first.

| | `ins` ranges | `del` ranges | Record |
|---|---|---|---|
| `acceptSuggestion(id)` | unmark | delete the text | `resolved = true`, `outcome = 'accepted'`, `closed` = the texts |
| `rejectSuggestion(id)` | delete the text | unmark | `resolved = true`, `outcome = 'rejected'`, `closed` = the texts |

Before the operation changes the text, it copies the current `ins` and `del` texts into `closed`. The closed card shows a summary from `closed`, because no marks remain to read.

Concurrent cases all converge without duplicated text:

- Accept and accept, or reject and reject: the same unmarks and the same deletes.
- Accept and reject of a lone `ins`, or of a lone `del`: the text is deleted in both cases.
- Accept and reject of a replacement: accept deletes the old text and reject deletes the new text, so the merge deletes both. Nothing is duplicated, but neither text is left in the note. The closed card holds both texts in `closed`, so a person can put the right one back. The owner accepted this rare case on 2026-12-08.
- Undo and accept of a replacement: if the author undoes a replacement while another person accepts it, the merge deletes the old text, the new text and the record. Unlike accept and reject, no closed card keeps the texts.

A closed suggestion card has no Reopen button. Its Delete button stays.

A pending suggestion whose marks are all gone (another person deleted the text in Editing mode) shows a detached card with a Dismiss button. Dismiss sets `resolved = true` with no `outcome`.

## 6. Which text each reader uses

`body` holds pending inserts and text marked for deletion. `textOf` in `ui/src/text.ts` gets a second argument:

```ts
textOf(doc, view?: 'raw' | 'original' | 'accepted')  // default 'raw'
```

- `raw`: `body` as stored.
- `original`: `body` without the `ins` ranges. The note with every suggestion rejected.
- `accepted`: `body` without the `del` ranges.

| Reader | View | Reason |
|---|---|---|
| Both editors, comment ranges, the search index text (`note-index.ts`), the JSON export | `raw` | Offsets must match what the editor shows and what the marks point at. |
| Rendered preview, note title, markdown export, diff viewer, commit history, the Weave asset text | `original` | A suggestion is not part of the note until it is accepted. |

The JSON export carries the `raw` text, the suggestion records, and each range with its `ins` or `del` value. An import restores the marks. This is the same lossless form that comments use in `comments/export.ts`. The CriticMarkup copy writes suggestions as `{++ ++}`, `{-- --}` and `{~~ ~> ~~}`.

The note index stores one plain string and derives the title from it. Keep that string `raw` for search. Derive the title from the `original` text at index time, store it beside the string, and bump `DERIVE_VERSION`.

`accepted` has no reader in this design. Do not build it until a reader needs it.

Known limit: a client older than this change shows `raw` text with no marking. State this in the release notes.

## 7. Display

In both editors:

- `ins` text: the author's color, underlined.
- `del` text: the author's color, struck through.
- A marked line break has no visible character. Draw a `¶` widget at the break with the same style.
- The margin card shows the author, a summary built from the current ranges ("Add: …", "Delete: …", "Replace: … with …", "Add: paragraph"), Accept and Reject buttons, and the reply thread.
- A click in suggested text activates its card, as for a comment.

The mode switch is a control in the note toolbar with two states, Editing and Suggesting.

The painting follows the comment code: `segments()` over the suggestion ranges, CodeMirror text markers in `syn-md-editor.ts`, ProseMirror decorations through the markdown-to-ProseMirror position map in `syn-pm-editor.ts`.

## 8. Markdown editor (stage 1)

`syn-md-editor.ts` cancels every CodeMirror change in `beforeChange` and applies it through `grammar.insert` and `grammar.delete`. In Suggesting mode it calls `suggestDelete` and `suggestInsert` instead. Paste, cut and drag go through the same handler.

Undo and redo: the editor keeps its own history of patches (`LocalHistoryEntry`). A patch made in Suggesting mode must record suggestion operations, not text. The undo of a suggested delete is "unmark the ranges this edit marked". It is not "insert the deleted text", which adds a second copy as a new suggestion. The undo of a suggested insert is "delete the inserted range". Hold the ranges as Automerge cursors, as the history anchors do now.

Put the suggestion history in a shared module, not inside the `syn-md-editor` element, because the rich text editor uses it in stage 2.

## 9. Rich text editor (stage 2)

`syn-pm-editor.ts` serializes the old and the new ProseMirror document to markdown, takes one prefix/suffix diff, and applies it to `body`. In Suggesting mode:

1. Send the diff through `suggestDelete` and `suggestInsert`.
2. After a suggested delete, `body` still holds the text but the ProseMirror document does not. Rebuild the view from `body` so the text comes back struck through. The state subscriber does not do this: it returns early because `body` did not change. Add an explicit rebuild, and run it after the current transaction ends, not inside `appendTransaction`.
3. Reject formatting transactions with `filterTransaction`: any step that is not a `ReplaceStep` (mark steps, node type changes, wrap and lift). Disable the matching toolbar buttons and shortcuts.
4. Typing, delete, paste, Enter and joining two paragraphs are `ReplaceStep`s and stay allowed.
5. The editor has two undo stacks. In Editing mode, undo and redo use `prosemirror-history` as now. In Suggesting mode, they use the shared suggestion history from section 8.

Risk to test first: the diff assumes `docToText(createDocFromText(body)) === body`. If the round trip rewrites any markdown, Suggesting mode turns the rewrite into suggestions on text the user did not touch. Write a round-trip test over the fixtures before the stage 2 work. If the test fails, fix the serializer first.

## 10. Left to the builder

- Module layout. A `ui/src/suggestions/` folder beside `comments/` for the pure functions (ranges by kind, summary text, `textOf` views) is the expected shape.
- Colors for each author. If each agent has a cursor color, reuse it.
- The exact form of the suggestion history entries.
- The CSS class names.

## 11. Tests

Pure functions get unit tests in the style of `ui/src/comments/*.test.ts`:

- `suggestInsert` and `suggestDelete` for each row of the table in section 4, and id reuse.
- Accept and reject, each followed by an Automerge merge of two concurrent actors for every pair in section 5.
- `textOf` views.
- Export and import round trip with suggestions.
- The rich text round-trip test from section 9.
