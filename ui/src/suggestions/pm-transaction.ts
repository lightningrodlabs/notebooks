import type { Transaction } from 'prosemirror-state';
import { TextChange, textChange } from './editor-change';

/**
 * Whether a transaction is one Suggesting mode can turn into a suggestion:
 * every step a plain replace (typing, delete, paste, Enter, joining two
 * paragraphs), and no stored mark set on its own (bold with an empty
 * selection, which would format the next typed text; a delete may keep the
 * deleted text's marks, and stays allowed). Mark steps, node type changes,
 * wrapping and lifting are formatting.
 */
export function changesOnlyText(tr: Transaction): boolean {
  if (tr.storedMarksSet && !tr.docChanged) return false;
  // stepType, not instanceof: prosemirror-transform is not a direct dependency.
  return tr.steps.every(step => step.toJSON().stepType === 'replace');
}

/** The one range the transactions changed, in the old doc; undefined unless they hold exactly one step with one range. */
function changedRange(transactions: readonly Transaction[]): { from: number; to: number } | undefined {
  const steps = transactions.flatMap(tr => tr.steps);
  if (steps.length !== 1) return undefined;
  const ranges: Array<{ from: number; to: number }> = [];
  steps[0].getMap().forEach((from, to) => { ranges.push({ from, to }); });
  return ranges.length === 1 ? ranges[0] : undefined;
}

/**
 * What a Suggesting-mode edit changes in the markdown, and whether it was
 * Backspace. Both come from the transaction where it has one range: the
 * serialized texts alone cannot tell which of two equal characters went, nor
 * where a caret next to markup was. Otherwise the texts' diff decides and it
 * is not Backspace. `offsets` maps the old doc's positions.
 */
export function suggestedChange(
  selection: { empty: boolean; head: number },
  transactions: readonly Transaction[],
  oldText: string,
  newText: string,
  offsets: { toOffset(pos: number): number },
): (TextChange & { backspace: boolean }) | null {
  const range = changedRange(transactions);
  const hint = range && { from: offsets.toOffset(range.from), to: offsets.toOffset(range.to) };
  const change = textChange(oldText, newText, hint);
  if (!change) return null;
  const backspace = !!range && selection.empty && range.to > range.from && selection.head === range.to;
  return { ...change, backspace };
}
