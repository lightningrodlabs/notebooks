import { originalText, type DocLike } from './suggestions/ranges';

/**
 * One YAML front matter block: opening fence, lines whose first non-blank
 * one is a `key:`, closing fence. The key check keeps a note that merely
 * opens with a horizontal rule from being read as metadata.
 */
const FRONT_MATTER = /^---[ \t]*\r?\n(?:[ \t]*\r?\n)*[\w-]+[ \t]*:[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/** The text without any front matter blocks at its start. */
export function stripFrontMatter(text: string): string {
  let rest = text.replace(/^(\s*\r?\n)+/, "");
  for (let m = FRONT_MATTER.exec(rest); m; m = FRONT_MATTER.exec(rest)) {
    rest = rest.slice(m[0].length).replace(/^(\s*\r?\n)+/, "");
  }
  return rest;
}

/**
 * The title a note shows: its first line, past any front matter, when that
 * line is a heading (notes start as `# title`). Otherwise, such as an
 * imported note that opens with a paragraph, the title it was created with.
 */
export function displayTitleOf(text: string, fallback: string): string {
  const line = stripFrontMatter(text).split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  const heading = /^#{1,6}\s+(.*)$/.exec(line.trim());
  const title = heading ? heading[1].replace(/\s#+\s*$/, "").trim() : "";
  return title || fallback;
}

export type TextView = 'raw' | 'original';

/**
 * The note's markdown: an Automerge Text under `body` (empty for a missing
 * state). 'original' leaves out text that pending suggestions insert.
 */
export function textOf(state: DocLike | undefined, view: TextView = 'raw'): string {
  if (typeof state?.body !== 'string') return '';
  return view === 'original' ? originalText(state) : state.body;
}
