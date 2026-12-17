import { CSSResult, css } from 'lit';
import { CommentView } from './model';
import { Quote, compact, findQuote, stripInlineMarkdown } from './selector';

/**
 * Best-effort comment highlights over rendered markdown (where offsets into
 * the source no longer apply). Each anchored comment's quote, stripped of
 * inline syntax, is searched for in the container's text and painted with
 * the CSS Custom Highlight API, which handles overlaps without touching the
 * DOM. A quote that cannot be found exactly is simply not highlighted.
 *
 * All owners share one registry entry, so each keeps its own ranges here and
 * the union is re-registered on every paint.
 */
const HIGHLIGHT_NAME = 'nb-comment';
const rangesByOwner = new Map<object, Range[]>();

/** Include in the styles of any element whose shadow tree is painted. */
export const renderedHighlightStyles: CSSResult = css`
  ::highlight(nb-comment) {
    background-color: var(--nb-mark-rendered, rgba(255, 213, 79, 0.45));
  }
`;

function registry(): any | null {
  const cssAny = (globalThis as any).CSS;
  return cssAny && cssAny.highlights ? cssAny.highlights : null;
}

function register() {
  const reg = registry();
  if (!reg) return;
  const all: Range[] = [];
  for (const ranges of rangesByOwner.values()) all.push(...ranges);
  if (all.length === 0) reg.delete(HIGHLIGHT_NAME);
  else reg.set(HIGHLIGHT_NAME, new (globalThis as any).Highlight(...all));
}

/** Map a [start, end) offset range over `container.textContent` to a DOM Range. */
function textRange(container: HTMLElement, start: number, end: number): Range | null {
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const range = container.ownerDocument.createRange();
  let pos = 0;
  let haveStart = false;
  let node = walker.nextNode() as Text | null;
  while (node) {
    const len = node.data.length;
    if (!haveStart && start <= pos + len) {
      range.setStart(node, start - pos);
      haveStart = true;
    }
    if (haveStart && end <= pos + len) {
      range.setEnd(node, end - pos);
      return range;
    }
    pos += len;
    node = walker.nextNode() as Text | null;
  }
  return null;
}

const CONTEXT = 32;

/** Source markdown as the compact text its rendering has. */
const compactSource = (markdown: string) => compact(stripInlineMarkdown(markdown)).text;

/**
 * The quotes to search for in the rendered text, in document order, as compact
 * text (see `compact`). `start` is where the quote is expected in the compact
 * rendered text: it picks the right one of several equal passages. Ranges are
 * raw offsets, so `body` must be the raw body. Suggestions are not comments and
 * are not painted, and the text they insert is not in the rendered note.
 */
export function renderedQuotes(body: string, comments: CommentView[]): Quote[] {
  const inserted = comments
    .flatMap(c => (c.kind === 'suggestion' ? c.suggestion ?? [] : []))
    .filter(r => r.kind === 'ins')
    .sort((a, b) => a.start - b.start);
  let original = '';
  let pos = 0;
  for (const r of inserted) {
    original += body.slice(pos, Math.max(pos, r.start));
    pos = Math.max(pos, r.end);
  }
  original += body.slice(pos);
  const toOriginal = (offset: number) =>
    offset - inserted.reduce((n, r) => n + Math.max(0, Math.min(offset, r.end) - r.start), 0);

  const lineStart = (offset: number) => (offset <= 0 ? 0 : original.lastIndexOf('\n', offset - 1) + 1);
  // Counted line by line from the previous comment, so the note is read once.
  let counted = 0;
  let countedTo = 0;
  return comments
    .filter(c => c.range && c.kind !== 'suggestion')
    .map(c => ({ start: toOriginal(c.range!.start), end: toOriginal(c.range!.end) }))
    .sort((a, b) => a.start - b.start)
    .map(({ start, end }) => {
      const line = lineStart(start);
      counted += compactSource(original.slice(countedTo, line)).length;
      countedTo = line;
      return {
        exact: compactSource(original.slice(start, end)),
        prefix: compactSource(original.slice(lineStart(start - CONTEXT * 2), start)).slice(-CONTEXT),
        suffix: compactSource(original.slice(end, end + CONTEXT * 2).replace(/^\]\([^)]*\)/, '')).slice(0, CONTEXT),
        start: counted + compactSource(original.slice(line, start)).length,
      };
    });
}

/** Finds each comment in the rendered text; a comment that is not found is left out. */
export function findRendered(rendered: string, body: string, comments: CommentView[]): Array<{ start: number; end: number }> {
  const { text, offsets } = compact(rendered);
  return renderedQuotes(body, comments)
    .map(q => findQuote(text, q))
    .filter((hit): hit is { start: number; end: number } => !!hit)
    .map(hit => ({ start: offsets[hit.start], end: offsets[hit.end - 1] + 1 }));
}

/** `body` is the raw body (`textOf(doc)`), the text the comment ranges index. */
export function paintRendered(owner: object, container: HTMLElement | null, body: string, comments: CommentView[]): void {
  if (!registry()) return;
  const ranges: Range[] = [];
  if (container) {
    for (const hit of findRendered(container.textContent ?? '', body, comments)) {
      const r = textRange(container, hit.start, hit.end);
      if (r) ranges.push(r);
    }
  }
  rangesByOwner.set(owner, ranges);
  register();
}

export function clearRendered(owner: object): void {
  if (rangesByOwner.delete(owner)) register();
}
