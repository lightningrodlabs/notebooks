/** 'ins' marks text a suggestion adds; 'del' marks text it would remove. */
export type SuggestKind = 'ins' | 'del';

/** A suggestion's range is the Automerge mark `suggest:<id>` on the body. */
export const SUGGEST_PREFIX = 'suggest:';
export const suggestMarkName = (id: string) => `${SUGGEST_PREFIX}${id}`;
export const idOfSuggestMark = (name: string): string | null =>
  name.startsWith(SUGGEST_PREFIX) ? name.slice(SUGGEST_PREFIX.length) : null;
