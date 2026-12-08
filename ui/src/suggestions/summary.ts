import { msg } from '@lit/localize';

const MAX = 60;

const cut = (t: string) => (t.length > MAX ? `${t.slice(0, MAX)}…` : t);

/** A text of only line breaks reads as a paragraph, not as an empty quote. */
const quoted = (t: string) => (/^\n+$/.test(t) ? msg('paragraph') : `“${cut(t)}”`);

/** 'Add: “X”', 'Delete: “bc”', 'Replace: “bc” with “X”'. Empty when there is nothing to show. */
export function suggestionSummary(parts: { ins?: string; del?: string }): string {
  const { ins, del } = parts;
  if (del && ins) return `${msg('Replace:')} ${quoted(del)} ${msg('with')} ${quoted(ins)}`;
  if (ins) return `${msg('Add:')} ${quoted(ins)}`;
  if (del) return `${msg('Delete:')} ${quoted(del)}`;
  return '';
}
