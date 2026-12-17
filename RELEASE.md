# Releasing Notebooks

Notebooks is distributed as a `.webhapp` referenced by the
[weave-tool-curation](https://github.com/lightningrodlabs/weave-tool-curation)
list. A release is **UI-only**: it bundles the current UI with the *exact same*
frozen happ as every previous release on the same line, so all installs stay on
the same DNA / network and existing users' data is preserved.

## The 0.7 line is a new network

This branch targets Holochain 0.7, which has no data migration path from 0.6:
the DNA hash changed, 0.6 and 0.7 conductors cannot read each other's databases,
and 0.6 and 0.7 agents form disjoint networks. Notes written on the 0.6 line do
not carry over — use the Export/Import buttons in Settings to move them.

DNA version 0.8.0 (Holochain 0.7.1, syn 0.701.1, profiles 0.702.0) is again a
new network: 0.7.1 changed the capability-grant format, so these zomes cannot
start on a 0.7.0 conductor, and the 0.7.0 line (`happ-v0.7.0`) cannot see it.
It needs Moss 0.16.0-rc.1 or later. Move notes from 0.7.x with Export/Import.

DNA version 0.9.0 adds the `notebooks` coordinator zome, which reads the note
list in batches for the note index. The happ was rebuilt for it, so 0.9.0 is a
new network and the 0.8.0 line (`happ-v0.8.0`) cannot see it. The Holochain,
syn and profiles versions and the Moss requirement are the same as 0.8.0. Move
notes from 0.8.0 with Export/Import. The 0.8.0 export leaves out archived
notes and every workspace but the first, so restore the archived notes you want
to keep before you export.

## Why the happ is frozen (never rebuilt)

The zome wasm embeds the builder's absolute paths (`~/.cargo/...` and source
paths via the HDK macros). That makes the happ **non-reproducible** on a
different machine/user or in CI — a rebuild produces a different DNA hash, i.e. a
different network. The happ is built once and those exact bytes are reused
forever.

The canonical bytes live as the `happ-v<dnaVersion>` GitHub release (tag in
`.happ-version`); their sha256 is recorded in `.happ-sha256` and checked by both
`scripts/release-happ.sh` and the release workflow.

> ⚠️ Do **not** release by uploading the output of `npm run package`. That
> rebuilds the happ locally (your paths → wrong DNA → a forked network).
> Releases must go through the tag-triggered workflow below.

## One-time per DNA version: publish the canonical happ

```bash
nix develop --command bash -c "npm run build:happ"
nix develop --command bash scripts/release-happ.sh
```

The script verifies `workdir/notebooks.happ` against `.happ-sha256` and
creates/updates the `happ-v<dnaVersion>` release. It also accepts the URL of an
already-published `.webhapp` as its first argument, to recover the exact bytes of
a line that is already live.

This must be done **before the first 0.7 webhapp release**. If the local build
does not match `.happ-sha256` (a different machine, a `cargo clean`, a dependency
bump), the script refuses and tells you what to do: that mismatch is the tripwire
that stops a silent network fork. Deliberately starting a new DNA line means
bumping `dnaVersion` in `ui/package.json`, updating `.happ-version`, and writing
the new sha into `.happ-sha256`.

## Suggesting mode

Version 0.9.1 adds Suggesting mode. It needs no DNA change, because
suggestions are stored in each note's document. It ships as a UI-only release
on the 0.9.0 line.

A client older than this version shows pending suggestions as ordinary text,
with no marking. Suggested additions look like normal text, and text suggested
for deletion is still shown.

An older client shows each suggestion as a comment card with empty text. It
can resolve that card: the suggestion then stops counting, and both the
suggested text and the text marked for deletion stay in the note. It can also
reopen a closed suggestion. On the suggestion author's own older client, the
card looks like a new blank comment. Leaving it (blur or Escape) deletes the
suggestion, with the same effect as resolving it.

A JSON export from this version, imported into an older version, loses the
suggestion marks. Suggested additions and text marked for deletion both arrive
as plain text.

The rich text editor's position mapping is now correct by one character.
Comments created in the rich text editor before this version now highlight one
character to the left. Comments created in the markdown editor now highlight
the correct text in the rich text editor. If people use old and new versions
together, their cursors in rich text notes appear one character apart.

Limits of Suggesting mode in the rich text editor:

- Formatting (bold, headings, lists, links and so on) is blocked.
- Suggesting is disabled on a note whose markdown the rich text editor
  rewrites. Use the markdown editor to suggest there. If a note becomes like
  this while you suggest, the editor switches to Editing mode and tells you.
- Adding or removing a numbered list item is refused, because it would
  renumber the items after it.
- Backspace at the start of a list item does nothing.
- `- `, `1. `, `# ` or `> ` typed at the start of a line goes in as text. Once
  accepted, the markdown makes it a list, heading or quote.

The note index is rebuilt once after the update, because its stored format
version changed.

Other changes in 0.9.1:

- Suggested additions show in green and suggested deletions in red.
- Text that another person has selected shows in a light version of their
  color, in both editors.
- Undo and redo in the markdown editor work again in Editing mode.
- The add-comment button no longer stays after the selection is gone or after
  the comment is saved.
- The "Copy rendered view to pocket" button shows only while the rendered view
  is open.

## Search in Moss

Version 0.9.2 gives Moss's search the text of notes, not only their titles.
It ships as a UI-only release on the 0.9.0 line.

In a Moss that calls `searchAssets` (the Weave API 0.7.0-rc.6 and later), a
result shows the note's name and the lines where the text matched. Opening a
match opens the note with that match selected. An earlier Moss calls `search`,
which now also finds notes by their text but shows only the note's name.

The search reads the note index. A note that the index did not read yet
matches by its title only.

Version 0.9.3 tells Moss when each note last changed, so that Moss can sort the
results of all Tools by time. It ships as a UI-only release on the 0.9.0 line.
Moss reads the time from the Weave API 0.7.0-rc.7 and later. The results from
Notebooks are now in order of time, with the most recent first. Before, notes
with a match in the title came first.

## Moss theme and diagrams

Version 0.9.4 ships as a UI-only release on the 0.9.0 line.

- Notebooks follows the Moss theme: light or dark, and the colors of the theme.
  Outside Moss it stays light.
- A `mermaid` code block in a markdown note is drawn as a diagram, in the
  preview and in the rendered view. An earlier version, and the rich text
  editor, show the block as code. The library adds about 1.5 MB to the
  compressed app. It loads only when a note has a diagram.
- Tables in rendered markdown have borders and a shaded header.
- The bar at the bottom is gone, so an open note has the full height. Create
  Note is at the top left of the list, About and Settings at the top right.
- The archive and restore buttons are larger. Archive shows a box, and restore
  shows an arrow out of a tray, in the accent color.
- An archived note opens from the list to read only. It shows the last saved
  text of the note's main workspace and does not join the note's session.

Fixes:

- In the split view, a comment or suggestion goes to the text that was selected.
  Before, it could go to a different section.
- The preview highlights the right passage when a note repeats the same words.
- The first comment opens the comment margin without scrolling its card out of
  view.
- The rich text editor has one scroll bar.

## Each release: cut a webhapp

1. Bump `version` in `ui/package.json` (must be higher than the installed
   version for Moss to offer it as an upgrade).
2. Commit, then:

   ```bash
   npm run release:webhapp        # tags v<version> and pushes
   ```

3. The [`release-webhapp`](.github/workflows/release-webhapp.yaml) workflow then:
   - downloads the frozen happ from `happ-v<dnaVersion>` and checks its sha256
     against `.happ-sha256`,
   - builds the UI and packs `notebooks.webhapp` (no `--recursive`, so the happ
     is embedded verbatim — never rebuilt),
   - re-verifies the embedded happ still equals the frozen DNA,
   - prints the three curation hashes to the run summary,
   - publishes a **prerelease** GitHub release with `notebooks.webhapp` attached.
      It is deliberately not a draft: draft assets are not served at the public
      `releases/download/<tag>/...` URL Moss fetches, so they 404.
4. Nothing is live yet — updating the curation list below is the go-live gate.

## Update the curation list

The workflow run summary (and the release body) contains:

```json
"hashes": {
  "happSha256": "3939d930...",      // always the frozen DNA
  "webhappSha256": "<new>",
  "uiSha256": "<new>"
}
```

Add a new `versions[]` entry for `notebooks` in the 0.16 curation list with the
new `version`, the release's `notebooks.webhapp` `url`, and these hashes. Because
`happSha256` is unchanged, Moss treats it as an in-place upgrade on the same
network. To get the hashes for an artifact locally: `npm run weave-hash`.
