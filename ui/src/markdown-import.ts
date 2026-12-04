import { CORE_SCHEMA, dump, load } from "js-yaml";
import { unzipSync, strFromU8 } from "fflate";
import { normalizeTags, parseTags } from "./tags";

/**
 * Import of plain markdown files: picked one by one, as a folder, or in a
 * zip. A HackMD export is one of these and needs nothing special. YAML front
 * matter is read for `title` and `tags`.
 */

/** One markdown file, before it is parsed. */
export interface MarkdownFile {
  /** Path inside the zip, the picked folder, or the bare file name. */
  name: string;
  text: string;
}

/** A markdown file ready to become a note. */
export interface MarkdownNote {
  name: string;
  title: string;
  tags: string[];
  /** The markdown to store as the note's text. */
  text: string;
  /** Titled "Untitled" with nothing written in it. */
  empty: boolean;
}

/**
 * YAML front matter at the very start of the file. HackMD writes
 * `---\ntitle: X\n\n---\n\n` ahead of the note, so a blank line before the
 * closing fence is normal.
 */
const FENCE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Front matter keys that become the note's title and tags. */
const CONSUMED = ["title", "tags"];

const baseName = (path: string) => path.split("/").pop() ?? path;
const isMarkdown = (name: string) => /\.(md|markdown)$/i.test(name);
export const isZip = (name: string) => /\.zip$/i.test(name);

/**
 * Turn one file into a note. The title comes from the front matter, else
 * from the file name; tags come from a `tags` list or "a, b" string. A
 * HackMD export puts its own block in front of any front matter the author
 * wrote, so consecutive blocks are read as one: the first title wins and the
 * tags of all of them are kept. Front matter with no other keys is removed.
 * Other keys stay at the top of the text in one smaller block, so nothing is
 * lost. The core YAML schema keeps dates as written rather than as times.
 */
export function parseMarkdownNote(file: MarkdownFile): MarkdownNote {
  const metas: Record<string, unknown>[] = [];
  let rest = file.text;
  for (let match = FENCE.exec(rest); match; match = FENCE.exec(rest)) {
    let parsed: unknown;
    try {
      parsed = load(match[1], { schema: CORE_SCHEMA });
    } catch {
      parsed = undefined;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) break;
    metas.push(parsed as Record<string, unknown>);
    rest = rest.slice(match[0].length).replace(/^(\s*\r?\n)+/, "");
  }

  const titled = metas.find((m) => m.title !== undefined && m.title !== null && String(m.title).trim());
  let title = titled ? String(titled.title).trim() : "";
  const tags = normalizeTags(metas.flatMap((m) => parseTags(m.tags)));
  // Earlier blocks win, as with the title.
  const others: Record<string, unknown> = {};
  for (const m of [...metas].reverse()) {
    for (const [k, v] of Object.entries(m)) if (!CONSUMED.includes(k)) others[k] = v;
  }
  const text =
    Object.keys(others).length === 0
      ? rest
      : `---\n${dump(others, { schema: CORE_SCHEMA, lineWidth: -1 }).trimEnd()}\n---\n\n${rest}`;

  if (!title) title = baseName(file.name).replace(/\.(md|markdown)$/i, "").trim() || "Untitled";
  return { name: file.name, title, tags, text, empty: !text.trim() && /^untitled$/i.test(title) };
}

/** Every markdown file in a zip archive, in archive order. */
export function markdownFromZip(bytes: Uint8Array): MarkdownFile[] {
  const entries = unzipSync(bytes, {
    filter: (f) => isMarkdown(f.name) && !f.name.startsWith("__MACOSX/") && !baseName(f.name).startsWith("._"),
  });
  return Object.entries(entries).map(([name, data]) => ({ name, text: strFromU8(data) }));
}

export interface MarkdownPlanOptions {
  ignoreEmptyUntitled: boolean;
  skipExistingTitles: boolean;
}

export interface MarkdownPlan {
  create: MarkdownNote[];
  /** Empty "Untitled" notes, listed whether or not they are left out. */
  emptyUntitled: MarkdownNote[];
  /** Notes whose title an existing note already has, listed whether or not they are skipped. */
  existing: MarkdownNote[];
}

/**
 * Decide which notes to create. Matching on title is the only way to spot a
 * repeat import, because notebooks keep no import id. Notes with the same
 * title inside one export are all kept, because HackMD allows that.
 */
export function planMarkdownImport(
  notes: MarkdownNote[],
  existingTitles: Set<string>,
  { ignoreEmptyUntitled, skipExistingTitles }: MarkdownPlanOptions,
): MarkdownPlan {
  const plan: MarkdownPlan = { create: [], emptyUntitled: [], existing: [] };
  for (const note of notes) {
    const exists = existingTitles.has(note.title);
    if (note.empty) plan.emptyUntitled.push(note);
    if (exists) plan.existing.push(note);
    if (!(note.empty && ignoreEmptyUntitled) && !(exists && skipExistingTitles)) plan.create.push(note);
  }
  plan.create.sort((a, b) => a.title.localeCompare(b.title));
  return plan;
}

/** A picked file that could not be read, and why. */
export interface ReadFailure {
  name: string;
  error: string;
}

/** The parts of a browser File this module uses. */
export interface PickedFile {
  name: string;
  webkitRelativePath?: string;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

const READ_CONCURRENCY = 8;

/**
 * Read what the user picked: zip archives are opened, markdown files read,
 * everything else ignored. Reads run a few at a time, because starting a
 * thousand at once makes some environments refuse them. A file that fails
 * is reported and the rest go on.
 */
export async function readPicked(
  picked: readonly PickedFile[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ files: MarkdownFile[]; failed: ReadFailure[]; ignored: number }> {
  const wanted = picked.filter((f) => isZip(f.name) || isMarkdown(f.name));
  const results: MarkdownFile[][] = new Array(wanted.length);
  const failed: ReadFailure[] = [];
  let next = 0;
  let done = 0;
  onProgress?.(0, wanted.length);
  const worker = async () => {
    while (next < wanted.length) {
      const i = next;
      next += 1;
      const f = wanted[i];
      const name = f.webkitRelativePath || f.name;
      try {
        results[i] = isZip(f.name)
          ? markdownFromZip(new Uint8Array(await f.arrayBuffer()))
          : [{ name, text: await f.text() }];
      } catch (e) {
        failed.push({ name, error: String(e) });
        results[i] = [];
      } finally {
        done += 1;
        onProgress?.(done, wanted.length);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, wanted.length) }, worker));
  return { files: results.flat(), failed, ignored: picked.length - wanted.length };
}
