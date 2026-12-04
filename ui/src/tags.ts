/**
 * Tags live in the note's Automerge state as `tags: string[]`, next to
 * `comments`, so they sync, merge and version with the note. Tags match
 * without regard to case: "Holochain" and "holochain" are one tag.
 */

export const tagKey = (tag: string) => tag.trim().toLowerCase();

/** A note's tags, as stored (empty for notes made before tags existed). */
export function tagsOf(state: { tags?: unknown } | undefined): string[] {
  const t = state?.tags;
  return Array.isArray(t) ? t.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
}

/** Trimmed, blank and case-insensitive duplicates dropped, first spelling kept. */
export function normalizeTags(tags: Iterable<unknown>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = ["string", "number", "boolean"].includes(typeof raw) ? String(raw).trim() : "";
    if (tag && !seen.has(tagKey(tag))) {
      seen.add(tagKey(tag));
      out.push(tag);
    }
  }
  return out;
}

/** What a user typed or a front matter key held: a list, or "a, b". */
export function parseTags(value: unknown): string[] {
  if (Array.isArray(value)) return normalizeTags(value);
  if (typeof value === "string") return normalizeTags(value.split(","));
  if (typeof value === "number" || typeof value === "boolean") return normalizeTags([value]);
  return [];
}

/** Whether a note's tags include every filter key. */
export function hasAllTags(tags: string[], filterKeys: string[]): boolean {
  const keys = new Set(tags.map(tagKey));
  return filterKeys.every((k) => keys.has(k));
}

export interface TagCount {
  /** Lower-cased; what a filter stores and compares. */
  key: string;
  /** The spelling used most often, for display. */
  label: string;
  count: number;
}

/** Every tag with how many notes carry it, most used first. */
export function tagCounts(tagLists: Iterable<string[]>): TagCount[] {
  const byKey = new Map<string, { count: number; spellings: Map<string, number> }>();
  for (const tags of tagLists) {
    for (const tag of normalizeTags(tags)) {
      const key = tagKey(tag);
      const entry = byKey.get(key) ?? { count: 0, spellings: new Map<string, number>() };
      entry.count += 1;
      entry.spellings.set(tag, (entry.spellings.get(tag) ?? 0) + 1);
      byKey.set(key, entry);
    }
  }
  return [...byKey.entries()]
    .map(([key, { count, spellings }]) => ({
      key,
      label: [...spellings.entries()].sort((a, b) => b[1] - a[1])[0][0],
      count,
    }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}
