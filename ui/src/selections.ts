import * as Automerge from '@automerge/automerge';
import type { TextEditorEphemeralState, TextEditorState } from './grammar';
import { cursorToPosition } from './utils';

/** The text another participant has selected, as offsets into `body`. */
export interface AgentRange { agent: string; start: number; end: number }

/** The non-empty selections of everyone but `me`. A selection made backwards has a negative count. */
export function selectionRanges(
  doc: Automerge.Doc<TextEditorState> | undefined,
  cursors: TextEditorEphemeralState | undefined,
  me: string,
): AgentRange[] {
  if (!doc || !cursors) return [];
  const length = (doc.body ?? '').length;
  const clamp = (n: number) => Math.max(0, Math.min(n, length));
  const out: AgentRange[] = [];
  for (const [agent, sel] of Object.entries(cursors)) {
    const count = sel?.characterCount ?? 0;
    const at = agent === me || !count ? undefined : cursorToPosition(doc, sel.cursor);
    if (at !== undefined) {
      const start = clamp(Math.min(at, at + count));
      const end = clamp(Math.max(at, at + count));
      if (start < end) out.push({ agent, start, end });
    }
  }
  return out;
}

/** A light version of the participant's color, for the background of their selection. */
export function selectionStyle({ r, g, b }: { r: number; g: number; b: number }): string {
  return `background-color: rgba(${r},${g},${b},0.3)`;
}
