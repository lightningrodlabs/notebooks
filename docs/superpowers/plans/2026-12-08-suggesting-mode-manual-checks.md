# Suggesting mode: checks to do by hand

No one ran either editor during the build, because the app cannot start in the build sandbox. All checks below are still open. Do them before the merge.

## Setup

1. At the repository root, run `npm install prosemirror-menu -w ui`. The file `ui/src/pm-menu.ts` imports this package, and `ui/package.json` does not list it yet.
2. Run the app with two agents. Use `npm start` at the repository root.

Do section A first. It covers what people who never use Suggesting mode see.

## A. Rich text editor in Editing mode (regressions)

The converters, the position mapping and the sync path of this editor changed.

- Type, delete, paste, make text bold, make a heading, make a list. The text and the caret behave as before.
- Type at the end of a paragraph. The other agent sees your caret after the last character, not one character behind.
- Put the caret at the start of a paragraph. The other agent types. Your caret does not jump.
- Make a comment in the markdown editor of a note. Open the same text in a rich text note. The highlight covers the right characters.
- Open a rich text note that has a comment made before this branch. The highlight sits one character to the left. This is the known effect of the position fix.
- Press Enter in a `*` list. The new item keeps `*`.
- Undo and redo work.

## B. Markdown editor in Suggesting mode

- Type. The text is colored and underlined, and one card reads "Add: …".
- Select a word and type. The old text is struck, the new text follows it, and one card reads "Replace: …".
- Press Backspace over plain text. The text is struck and the caret moves left. Press the Delete key. The caret moves right.
- Paste three lines. One card shows. Delete across two lines. A `¶` shows at the break.
- The second agent sees all of it, accepts one suggestion and rejects one. Both agents end with the same text.
- Press Ctrl+Z after a suggested delete. The strike goes and no text is added.
- Switch between Editing and Suggesting. The undo and redo buttons enable and disable correctly.
- The toolbar badge counts open comments plus pending suggestions.
- Drag a selection to a new place. Edit with several selections at once. Type with an input method (IME). None of these loses or doubles text.

## C. Rich text editor in Suggesting mode

- Type, press Backspace, press the Delete key, select and type, paste. The results match section B.
- Hold Backspace through doubled letters ("letter", "all", two spaces). Each press strikes the next character to the left.
- Press Backspace and Delete at the start and at the end of bold, code and link text in the middle of a line. Only the character is struck. The markdown editor shows the markup intact.
- Press Backspace at the start of a paragraph. The two paragraphs stay apart, a struck `¶` shows, and the card reads "Delete: paragraph". Accept joins them.
- Press Enter in the middle of a paragraph. A colored `¶` shows and the card reads "Add: paragraph". Reject joins them.
- The `¶` sits at the end of the line after bold, code and link line ends, after empty lines, and in lists and quotes.
- Press Ctrl+B. Nothing happens, and the formatting menu is disabled.
- Type `- `, `1. `, `# ` and `> ` at the start of a line. The characters go in as text, with the space.
- Press Enter after an item of a numbered list that is not the last item. The edit is refused and a notice shows.
- Type a few words fast. No character is lost or doubled, and the caret does not jump.
- Type with an input method (IME).
- Switch to Editing. Bold works again, input rules work again, and Ctrl+Z uses the normal history.
- A collaborator adds `1. a` and `1. b` on two lines while you are suggesting. You go back to Editing, a notice shows once, and the button is disabled with its title.

## D. Cards and readers, in both editors

- A click in suggested text activates its card.
- A pending suggestion card has Accept and Reject, and no Delete or Resolve. A closed card reads "Accepted" or "Rejected" and has Delete.
- Accept every suggestion in a note that has no comments. Turn on "Resolved" in the margin. The closed cards show.
- With a pending suggested insert before a commented word, open the preview. The comment highlight is on the right word, and the suggestion is not highlighted.
- The preview, the note list title and the diff viewer show the note without pending suggestions.
- Export to JSON and import. The pending suggestions come back with their marks.
- The author colors of the underline and the strike are readable.
