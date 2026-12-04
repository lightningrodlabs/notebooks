# Scaling Notebooks to thousands of notes

This document examines how the UI loaded, listed, searched and opened notes, and gives the design that replaced it. The Status section says what is built. The examination came from a reading of the code at `main-0.7`.

## Status

The design below is implemented. The sections after this one describe the old code and the reasoning, and they are kept as the record.

| Part | Where |
|---|---|
| Batch zome functions | `dnas/notebooks/zomes/coordinator/notebooks`: `list_note_heads`, `get_note_documents`, `get_note_states` |
| Note index, refresh loop, live overlay | `ui/src/note-index.ts` |
| Zome backend and Automerge replay | `ui/src/note-index-backend.ts` |
| IndexedDB storage | `ui/src/note-index-storage.ts` |
| List, search, tag filter | `ui/src/elements/all-notes.ts` |
| Notifications | `ui/src/notification-watcher.ts` |
| End-to-end test | `tests/note-index-e2e.mjs` |

### How to index a new metadata field

All fields read from a note's state go through one function, `deriveNote` in `note-index.ts`. Text, tags and comments are there now. To add a field:

1. Add it to the `NoteDerived` interface.
2. Fill it in `deriveNote`.
3. Increase `DERIVE_VERSION` by one.

The version change makes every saved entry stale, so the next refresh derives all notes again with the new field. No other code changes are necessary for the field to reach the list, search and the watcher.

### Differences from the proposal

- The list draws the first 100 rows and adds 100 more each time the end scrolls into view. It is not a full virtual list. Sort, tag filter and search still cover every note.
- An open note reports its session state to the index (`setLive`). The list, search and notifications therefore see open notes live, not as of the last commit.
- A note opens with its indexed text shown read-only while the session joins. The open path still finds the workspace through the syn stores. Warm-on-hover is not done.
- The refresh runs every 30 seconds and after each local link signal. It costs one zome call when nothing changed.
- The zome functions read the local database only. A note whose commits are not all held locally yet stays listed without text until a later refresh finds them.

## What the code does now

### The cost of one note

The list shows title, tags, modified time, created time, style and author. The search box searches the full text. To get these, the UI subscribes to four syn stores for every note:

| Data | Source | Cost |
|---|---|---|
| Title, style, author, created | `Document` record | 1 zome call. The record never changes. |
| Workspace | `DocumentToWorkspaces` links | 1 zome call, then a poll every 20 seconds. |
| Tip, modified time | `WorkspaceToTip` links, then the tip commit | 2 zome calls, then a poll every 20 seconds. |
| Text, tags, comments | `resolveCommitState` | Up to 20 more `get_commit` calls to walk back to a snapshot, then an Automerge load and replay in wasm. |

So one note costs about 4 to 25 zome calls plus a wasm replay to load, and 2 polls every 20 seconds after that. Each zome call is signed and crosses to the conductor separately. The polls read the local database only (`ZomeFnInput.local` defaults to true), so they do not touch the network. They still cost a round trip each.

At 2,000 notes that is roughly 10,000 to 50,000 calls to open the list, and 200 polls per second while it stays open.

### Who pays this cost

- `all-notes.ts`: one subscription set per listed note. It needs the full state of every note because the search box searches text in memory.
- `notification-watcher.ts`: a second consumer of the same stores for every note, joined all at once, for the whole life of the app. It reads only `comments`.
- `markdown-import.ts` (`loadExistingTitles`) and `collectNotebooks`: one pass over every note, on demand.
- `we-applet.ts` `search`: `get_document` for every note on every Moss search, title match only.

Every `liveLinksStore` also registers a signal handler. Each signal is checked by every handler, so signal handling grows with the number of subscribed notes.

### Opening a note

A click mounts `markdown-note`, which loads the workspace links, loads each workspace record to find the one named `main`, then calls `joinSession`. The editor shows nothing until the session joins and produces a state. The time this takes is the first thing to measure.

### Constraint: the happ is frozen

`RELEASE.md` says the happ is built once and never rebuilt, because a rebuild changes the DNA hash. A new zome function is a coordinator change. By design, it does not change the DNA hash. But it needs a new happ built from the frozen integrity wasm. Every installed copy must also receive the new coordinator. Treat zome changes as expensive and optional.

## Proposal

### 1. One note index, kept in the UI and persisted

Create one module, the note index, that every consumer reads. One entry per note:

```
documentHash -> {
  title, style, author, created      // from the Document record, fixed forever
  workspaceHash                      // the "main" workspace, fixed once found
  tipHash, modified                  // from the tip link (the link has a timestamp)
  displayTitle, tags, text, comments // derived from the state at tipHash
}
```

The key fact: a commit is immutable, so everything derived from `tipHash` is valid for as long as the tip is `tipHash`. To find a stale entry, the index compares tip hashes. It never guesses.

Persist the index in IndexedDB, one record per note.

Is that a silly doubling of space? No. The conductor stores Automerge snapshots and deltas for the whole history. The index stores the current plain text and a few fields, a small fraction of that. And the expensive thing is not the bytes. It is the derivation: many zome calls and a wasm replay per note. Without persistence the UI pays that for every note at every launch. With it, a launch costs one read from IndexedDB, and only notes whose tip changed are derived again.

If IndexedDB is not available, the fallback is a memory-only index. Everything still works, but each launch re-derives.

### 2. Refresh by comparing tips, not by subscribing

Replace the per-note live stores with one refresh loop:

1. `get_documents_with_tag("note")` and `("arc")`: 2 calls. This gives the hash list. Entries for unknown hashes are queued. Entries for removed hashes are dropped.
2. For each note, read its tip links: 1 call per note with the current zome, or 1 call in total with a batch function (see section 6).
3. If the tip differs from the index entry, queue the note for derivation.
4. A worker queue derives a few notes at a time: fetch the commit chain, replay, extract text, tags and comments, free the doc, write the entry.

Run the loop at launch and then on a slow timer, for example every 60 seconds. When a signal reports a local link change, run it at once. Order the derivation queue: notes visible in the list first, then most recently modified.

The result for polling: no per-note polls at all. Notes that nobody edits cost nothing after the first derivation, on this launch or any later one. Only an open note keeps live stores, through its session, as now.

### 3. The list reads the index and draws only what is visible

- Rows come from the index, so the list paints from IndexedDB before any zome call returns.
- Use a virtual list: only the rows in view exist in the DOM. Sorting and tag filtering run over index entries in memory, which is fast for thousands of entries.
- A status line shows refresh progress ("checking 400/2000", "indexing 12 changed notes").

### 4. Search reads the index

If search needs live stores, lazy loading and searching all notes pull against each other. With the index, search needs no stores:

- Title, tag and text search run over index entries. A substring scan over a few thousand notes (about 10 MB of text) takes tens of milliseconds. Run it in slices or in a worker to keep typing smooth.
- An inverted index (for example MiniSearch) is not worth it at this size. The value of "an index" here is the extracted text, which the note index already holds. Revisit at tens of thousands of notes.
- While the first build is running, search covers the indexed notes and says so: "searched 800 of 2,000 notes".
- The Moss `search` service and `loadExistingTitles` read the same index.
- Limit: search sees a note as of its last commit. A note someone else is editing right now is up to one commit interval behind (10 seconds or 30 edits). That is already true today.

### 5. Opening a note fast

- Paint first. The index holds the text, so the note view can show the rendered text at once, read-only, while the session joins. When the session is ready, the editor takes over.
- Skip discovery. The index holds `workspaceHash`, so the open path does not need to list workspaces and load each record to find `main`.
- Warm on intent. On row hover or keyboard focus, start loading the workspace and tip stores for that note.
- Keep recent notes warm. Hold the stores of the last few opened notes for a short time after close.

Measure `joinSession` before choosing among these. If the join is most of the delay, paint-first gives the largest gain for the least risk.

### 6. Batching zome calls

Two batch functions can remove most round trips:

- `list_note_heads(tag)`: for every tagged document, its workspace links and tip links. One call replaces 2 calls per note in the refresh loop.
- `get_commit_chains(tips)`: for a list of tip hashes, each commit chain back to its snapshot. One call per group of notes replaces up to 20 calls per note. Cap the group by payload size.

Both are coordinator-only. The happ is frozen, so do them last. If the measurements show that round trips still dominate after the index removes the repeated work, add them. The UI must detect a missing function and fall back to per-note calls, so old and new installs both work.

Without zome changes, the refresh loop still costs 1 call per note per cycle. At 60 seconds and 2,000 notes that is about 33 calls per second during the check. If that is too much, check a slice of the notes per cycle, most recently modified first.

### 7. The notification watcher becomes an index consumer

The watcher needs the comments of notes that changed. The refresh loop already knows which notes changed and derives their state. So the watcher subscribes to index updates and checks only the entries that changed. It holds no stores.

## Plan

0. Measure. Count zome calls and time for: list load at 1,000 notes, one refresh cycle, one note open (split into workspace discovery, `joinSession`, first paint).
1. Build the note index with IndexedDB persistence and the refresh loop. Unit-test the tip comparison and the derivation queue.
2. Move the list to the index with a virtual list. Move search, tag filter, Moss search, `loadExistingTitles` and the notification watcher to it. Remove the per-note subscriptions.
3. Open path: paint from the index, use the stored workspace hash, warm on hover.
4. If the measurements after step 3 call for them, add the batch zome functions.

## Open questions

- Does Moss give each tool its own IndexedDB, and does it survive tool updates? The index is a cache, so losing it is safe, but it costs a rebuild.
- How does a coordinator-only update reach installed copies in Moss? The answer decides the fate of step 4.
- Notes with more than one workspace: the index follows `main`. Is that enough for search and tags?
