import { msg } from '@lit/localize';
import type { Schema } from 'prosemirror-model';
import type { Command } from 'prosemirror-state';
import { buildMenuItems } from 'prosemirror-example-setup';
// A dependency of prosemirror-example-setup, which builds the same menu.
import {
  Dropdown, DropdownSubmenu, MenuElement, MenuItem,
  joinUpItem, liftItem, redoItem, selectParentNodeItem, undoItem,
} from 'prosemirror-menu';

/**
 * The rich text editor's menu bar: prosemirror-example-setup's menu, with
 * undo and redo running the editor's own commands (each mode has its own
 * undo stack). With `formatting` false, as in Suggesting mode, the formatting
 * items are disabled and their title says why.
 */
export function editorMenu(
  schema: Schema,
  history: { undo: Command; redo: Command },
  formatting: boolean,
): MenuElement[][] {
  const r = buildMenuItems(schema);
  const title = msg('Formatting is not available in Suggesting mode');
  const item = (i: MenuItem) => (formatting ? i : new MenuItem({ ...i.spec, title, enable: () => false }));
  const items = (list: Array<MenuItem | undefined>) => list.filter((i): i is MenuItem => !!i).map(item);
  const dropdownTitle = formatting ? {} : { title };

  const headings = items([r.makeHead1, r.makeHead2, r.makeHead3, r.makeHead4, r.makeHead5, r.makeHead6]);
  const insertMenu = new Dropdown(items([r.insertImage, r.insertHorizontalRule]), { label: 'Insert', ...dropdownTitle });
  const typeMenu = new Dropdown([
    ...items([r.makeParagraph, r.makeCodeBlock]),
    ...(headings.length > 0 ? [new DropdownSubmenu(headings, { label: 'Heading' })] : []),
  ], { label: 'Type...', ...dropdownTitle });

  const historyItem = (base: MenuItem, command: Command) =>
    new MenuItem({ ...base.spec, run: command, enable: state => command(state) });

  return [
    items([r.toggleStrong, r.toggleEm, r.toggleCode, r.toggleLink]),
    [insertMenu, typeMenu],
    [historyItem(undoItem, history.undo), historyItem(redoItem, history.redo)],
    [...items([r.wrapBulletList, r.wrapOrderedList, r.wrapBlockQuote, joinUpItem, liftItem]), selectParentNodeItem],
  ];
}
