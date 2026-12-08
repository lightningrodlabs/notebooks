import { lineBreaks, suggestClassName } from './editor-change';
import type { SuggestionRange } from './ranges';

/** A ProseMirror decoration, described without the view library so it can be tested. */
export type SuggestDecoSpec =
  | { type: 'inline'; from: number; to: number; class: string; style: string }
  | { type: 'widget'; pos: number; class: string; style: string };

/**
 * Decorations for the suggestion ranges. `toPm` maps a markdown offset to a
 * ProseMirror position; `max` is the document size. A range that maps to an
 * empty span (markdown syntax has no position) gets no inline spec, but its
 * line breaks still get a `¶` widget.
 */
export function suggestDecorationSpecs(
  ranges: SuggestionRange[],
  activeId: string | null,
  body: string,
  toPm: (offset: number) => number,
  max: number,
  colorOf: (author: string) => string,
): SuggestDecoSpec[] {
  const clamp = (p: number) => Math.max(0, Math.min(p, max));
  const specs: SuggestDecoSpec[] = [];
  for (const r of ranges) {
    const style = `--nb-suggest-color: ${colorOf(r.author)}`;
    const cls = suggestClassName(r.kind, r.id === activeId);
    const from = clamp(toPm(r.start));
    const to = clamp(toPm(r.end));
    if (from < to) specs.push({ type: 'inline', from, to, class: cls, style });
    for (const at of lineBreaks(body, r.start, r.end)) {
      specs.push({ type: 'widget', pos: clamp(toPm(at)), class: `nb-suggest-break ${cls}`, style });
    }
  }
  return specs;
}
