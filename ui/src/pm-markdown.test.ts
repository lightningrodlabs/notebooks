import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { docToMarkdown, markdownToDoc, roundTrips } from './pm-markdown.js';

const samples = [
  '# Title\n\nplain paragraph',
  'a **bold** and *em* and `code` and ***both***',
  'a _em_ with underscores and __strong__',
  '- one\n- two\n\n1. first\n2. second',
  '* star list\n+ plus list',
  '> quote line one\n> quote line two',
  '![alt](http://x/y.png) and [link](http://x)',
  'line one\nline two\n\n\nthree blank lines above',
  '---\ntitle: x\n---\n\n# After front matter',
  'trailing spaces  \nand a tab\tinside',
  '```\ncode block\n```',
];

/** Markdown the converters rewrite; found by probing beyond `samples`. */
const knownLossy = [
  '1. a\n1. b',        // items are renumbered from the list's start: 1. a\n2. b
  '3. a\n7. b',        // likewise: 3. a\n4. b
  '>no space',         // the space after > is always written: > no space
  '>\tx',              // likewise: > x
  '*a **b** c*',       // strong nested in em is lost: *a b c*
];

const roundTrip = (s: string) => docToMarkdown(markdownToDoc(s)).markdown;

describe('markdown round trip', () => {
  it.each(samples)('round trips %j', s => expect(roundTrip(s)).toBe(s));

  it.each([
    '``', 'a `` b', '****', '******', '[](http://x)',  // empty spans once made empty text nodes and threw
    '- a\n* b', '-\ttab',                              // each item keeps its bullet
    '0. zero', '#\tx', '1.\tx',
  ])('round trips %j', s => expect(roundTrip(s)).toBe(s));

  it.fails.each(knownLossy)('does not round trip %j', s => expect(roundTrip(s)).toBe(s));

  it('roundTrips tells the two apart', () => {
    expect(samples.every(roundTrips)).toBe(true);
    expect(knownLossy.some(roundTrips)).toBe(false);
  });
});

describe('position maps', () => {
  it('skip an ordered item marker of any width', () => {
    // pm 3 is the first character inside ordered_list > list_item > paragraph
    expect(docToMarkdown(markdownToDoc('10. ten')).mdToPm.get(4)).toBe(3);
  });

  it('skip a kept bullet marker', () => {
    expect(docToMarkdown(markdownToDoc('* x')).mdToPm.get(2)).toBe(3);
  });

  /** Each character of `text` that maps, as [character, the text at its position]. */
  const mapped = (text: string) => {
    const doc = markdownToDoc(text);
    return [...docToMarkdown(doc).mdToPm].map(([md, pm]) => [text[md], doc.textBetween(pm, pm + 1)]);
  };

  it.each([
    ['> a\n> b', 'ab'],
    ['- **a**\n- b', 'ab'],
    ['1. `a`\n2. b', 'ab'],
    ['# h\n**a**\nb', 'hab'],
    ['> [a](u)\n> b', 'ab'],
  ])('map every line of %j', (text, chars) => {
    const pairs = mapped(text);
    expect(pairs.map(([md]) => md).join('')).toBe(chars);
    for (const [md, pm] of pairs) expect(pm).toBe(md);
  });
});

/** Every note body in the export fixtures; each export version stores it differently. */
function fixtureBodies(): [string, string][] {
  const dir = join(__dirname, 'fixtures');
  const bodies: [string, string][] = [];
  for (const file of readdirSync(dir).filter(f => /^export-.*\.json$/.test(f))) {
    const exported = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    for (const note of exported.notes) {
      for (const ws of note.workspaces) {
        const body = typeof ws.note === 'string' ? ws.note : ws.note.text;
        bodies.push([`${file} ${note.meta.title}/${ws.name}`, body]);
      }
    }
  }
  return bodies;
}

describe('fixture bodies round trip', () => {
  it.each(fixtureBodies())('%s', (_name, body) => expect(roundTrip(body)).toBe(body));
});
