import type { Transaction } from 'prosemirror-state';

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
