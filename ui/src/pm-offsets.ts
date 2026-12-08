import type { Node as PMNode } from 'prosemirror-model';
import type { Serialized } from './pm-markdown.js';

/**
 * Lookups between markdown offsets and ProseMirror positions, for a doc and
 * its serialization. The maps hold one entry per character of text; markup
 * (`**`, `- `, `](url)`) and line breaks have none. Those go to the nearest
 * text position on the same line, so a line break lands at the end of the
 * block before it. The serializer writes each textblock as a line, which
 * places a line with no text (an empty paragraph) in its block.
 */
export class PmOffsets {
  constructor(private doc: PMNode, private ser: Serialized) {}

  /** Built on the first lookup that needs it: the editor makes one of these for every serialization. */
  private _layout: { lineStarts: number[]; blockStarts: number[] } | undefined;

  private get lineStarts(): number[] {
    return this.layout().lineStarts;
  }

  /** Content start of each textblock, in order. */
  private get blockStarts(): number[] {
    return this.layout().blockStarts;
  }

  private layout() {
    if (!this._layout) {
      const md = this.ser.markdown;
      const lineStarts = [0];
      for (let i = md.indexOf('\n'); i !== -1; i = md.indexOf('\n', i + 1)) lineStarts.push(i + 1);
      const blockStarts: number[] = [];
      this.doc.descendants((node, pos) => {
        if (!node.isTextblock) return true;
        blockStarts.push(pos + 1);
        return false;
      });
      this._layout = { lineStarts, blockStarts };
    }
    return this._layout;
  }

  /** Whether line i is textblock i: not so when a nested list puts two blocks on one line. */
  private get linesAreBlocks(): boolean {
    return this.blockStarts.length === this.lineStarts.length;
  }

  private lineOf(offset: number): number {
    let line = 0;
    while (line + 1 < this.lineStarts.length && this.lineStarts[line + 1] <= offset) line += 1;
    return line;
  }

  private lineEnd(line: number): number {
    return line + 1 < this.lineStarts.length ? this.lineStarts[line + 1] - 1 : this.ser.markdown.length;
  }

  /** The ProseMirror position before the character at markdown `offset`. */
  toPos(offset: number): number {
    const { mdToPm } = this.ser;
    const at = Math.max(0, Math.min(offset, this.ser.markdown.length));
    const exact = mdToPm.get(at);
    if (exact !== undefined) return exact;
    const line = this.lineOf(at);
    // After the last character before it on its line: past closing markup, at a line end.
    for (let j = at - 1; j >= this.lineStarts[line]; j -= 1) {
      const pm = mdToPm.get(j);
      if (pm !== undefined) return pm + 1;
    }
    // No text before it on the line: an empty line, or inside a line's prefix.
    if (this.linesAreBlocks) return this.blockStarts[line];
    for (let j = at - 1; j >= 0; j -= 1) {
      const pm = mdToPm.get(j);
      if (pm !== undefined) return pm + 1;
    }
    return this.blockStarts[0] ?? 0;
  }

  /** The markdown offset for the ProseMirror position `pos`, read as a caret. */
  toOffset(pos: number): number {
    const { pmToMd } = this.ser;
    const at = Math.max(0, Math.min(pos, this.doc.content.size));
    const $pos = this.doc.resolve(at);
    if ($pos.parent.isTextblock) {
      // After the text before it, as ProseMirror's marks extend: `**cd|** ef` is
      // inside the closing `**`, not past it at the space.
      const start = $pos.start();
      for (let p = at - 1; p >= start; p -= 1) {
        const md = pmToMd.get(p);
        if (md === undefined) continue;
        if (this.doc.nodeAt(p)?.isText) return md + (at - p);
        break; // after an image: its markdown has no inside to stop in
      }
    }
    const exact = pmToMd.get(at);
    if (exact !== undefined) return exact;
    if ($pos.parent.isTextblock) {
      const start = $pos.start();
      // No mapped text before it in the block: an empty block is its whole line.
      const index = this.blockStarts.indexOf(start);
      if (this.linesAreBlocks && index !== -1 && $pos.parent.content.size === 0) return this.lineEnd(index);
    }
    for (let p = at - 1; p >= 0; p -= 1) {
      const md = pmToMd.get(p);
      if (md !== undefined) return md + 1;
    }
    return 0;
  }
}
