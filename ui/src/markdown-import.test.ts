import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { markdownFromZip, parseMarkdownNote, planMarkdownImport, readPicked, type PickedFile } from './markdown-import';

const file = (name: string, text: string): PickedFile => ({
  name,
  text: async () => text,
  arrayBuffer: async () => strToU8(text).buffer as ArrayBuffer,
});

describe('parseMarkdownNote', () => {
  it('takes the title from front matter and drops a title-only block', () => {
    const n = parseMarkdownNote({ name: 'Soft DAOs.md', text: '---\ntitle: Soft DAOs\n\n---\n\n# Soft DAOs\n\nbody' });
    expect(n.title).toBe('Soft DAOs');
    expect(n.text).toBe('# Soft DAOs\n\nbody');
    expect(n.empty).toBe(false);
  });

  it('reads quoted titles with characters the file name could not hold', () => {
    const n = parseMarkdownNote({ name: 'Spike_ x.md', text: "---\ntitle: 'Spike: lib3h <-> core'\n\n---\n\nx" });
    expect(n.title).toBe('Spike: lib3h <-> core');
  });

  it('takes tags from a list or a comma string, and drops a block of only title and tags', () => {
    const n = parseMarkdownNote({ name: 'T.md', text: "---\ntitle: 'T: x'\ntags: [a, b, A]\n\n---\n\nbody" });
    expect(n.title).toBe('T: x');
    expect(n.tags).toEqual(['a', 'b']);
    expect(n.text).toBe('body');
    expect(parseMarkdownNote({ name: 'x.md', text: '---\ntags: x, y\n---\nb' }).tags).toEqual(['x', 'y']);
  });

  it('keeps other keys in a smaller block, dates as written', () => {
    const n = parseMarkdownNote({ name: 'T.md', text: '---\ntitle: T\ntags: [a]\ndate: 2021-03-04\ntype: slide\n---\n\nbody' });
    expect(n.text).toBe('---\ndate: 2021-03-04\ntype: slide\n---\n\nbody');
  });

  it('reads the author front matter HackMD wraps in its own block', () => {
    const n = parseMarkdownNote({
      name: 'B.md',
      text: "---\ntitle: 'Blog1: X'\ntags: [a]\n\n---\n\n---\ntitle: \"Inner\"\ntags: b, A\ndate: 2025-12-19\n---\n\n# X\n",
    });
    expect(n.title).toBe('Blog1: X');
    expect(n.tags).toEqual(['a', 'b']);
    expect(n.text).toBe('---\ndate: 2025-12-19\n---\n\n# X\n');
  });

  it('falls back to the file name, and leaves a later --- alone', () => {
    const text = '# hi\n\n---\n\nmore';
    const n = parseMarkdownNote({ name: 'dir/My Note.md', text });
    expect(n.title).toBe('My Note');
    expect(n.text).toBe(text);
  });

  it('keeps the text when the front matter is not valid YAML', () => {
    const text = '---\ntitle: [oops\n---\nbody';
    const n = parseMarkdownNote({ name: 'x.md', text });
    expect(n.title).toBe('x');
    expect(n.text).toBe(text);
  });

  it('marks blank Untitled notes empty', () => {
    expect(parseMarkdownNote({ name: 'Untitled (3).md', text: '---\ntitle: Untitled\n\n---\n\n' }).empty).toBe(true);
    expect(parseMarkdownNote({ name: 'Untitled.md', text: '---\ntitle: Untitled\n\n---\n\nx' }).empty).toBe(false);
  });
});

describe('planMarkdownImport', () => {
  const notes = [
    parseMarkdownNote({ name: 'b.md', text: '---\ntitle: B\n---\nb' }),
    parseMarkdownNote({ name: 'u.md', text: '---\ntitle: Untitled\n---\n' }),
    parseMarkdownNote({ name: 'a.md', text: '---\ntitle: A\n---\na' }),
  ];
  it('leaves out empty Untitled notes and existing titles when asked', () => {
    const p = planMarkdownImport(notes, new Set(['B']), { ignoreEmptyUntitled: true, skipExistingTitles: true });
    expect(p.create.map((n) => n.title)).toEqual(['A']);
    expect(p.emptyUntitled).toHaveLength(1);
    expect(p.existing.map((n) => n.title)).toEqual(['B']);
  });
  it('creates the oldest first, and files with no time before those, by title', () => {
    const dated = [
      { ...notes[0], modified: 300 },
      { ...notes[2], modified: 100 },
      { ...notes[1], title: 'Z' },
      { ...notes[1], title: 'Y' },
      { ...notes[1], title: 'C', modified: 200 },
    ];
    const p = planMarkdownImport(dated, new Set(), { ignoreEmptyUntitled: false, skipExistingTitles: false });
    expect(p.create.map((n) => n.title)).toEqual(['Y', 'Z', 'A', 'C', 'B']);
  });
  it('keeps everything otherwise, sorted by title', () => {
    const p = planMarkdownImport(notes, new Set(['B']), { ignoreEmptyUntitled: false, skipExistingTitles: false });
    expect(p.create.map((n) => n.title)).toEqual(['A', 'B', 'Untitled']);
  });
});

describe('reading picks', () => {
  const zip = zipSync({
    'one.md': strToU8('---\ntitle: One\n---\n1'),
    'sub/two.md': strToU8('2'),
    'image.png': strToU8('x'),
    '__MACOSX/._one.md': strToU8('junk'),
  });

  it('opens a zip and keeps only markdown', () => {
    expect(markdownFromZip(zip).map((f) => f.name).sort()).toEqual(['one.md', 'sub/two.md']);
  });

  it('reads the time of each file in a zip, and of a picked file', async () => {
    const dated = zipSync({
      'new.md': [strToU8('n'), { mtime: new Date(2024, 1, 15, 14, 58, 10) }],
      'old.md': [strToU8('o'), { mtime: new Date(2017, 4, 19, 17, 13, 0) }],
    });
    const byName = Object.fromEntries(markdownFromZip(dated).map((f) => [f.name, f.modified]));
    expect(byName).toEqual({
      'new.md': new Date(2024, 1, 15, 14, 58, 10).getTime(),
      'old.md': new Date(2017, 4, 19, 17, 13, 0).getTime(),
    });
    const { files } = await readPicked([{ ...file('p.md', 'p'), lastModified: 42 }]);
    expect(files[0].modified).toBe(42);
  });

  it('mixes zips and markdown files, ignores the rest, reports failures', async () => {
    const bad: PickedFile = { ...file('bad.md', ''), text: async () => { throw new Error('nope'); } };
    const zipFile: PickedFile = { ...file('export.zip', ''), arrayBuffer: async () => zip.buffer as ArrayBuffer };
    const { files, failed, ignored } = await readPicked([zipFile, file('three.md', '3'), file('x.png', ''), bad]);
    expect(files.map((f) => f.name)).toEqual(['one.md', 'sub/two.md', 'three.md']);
    expect(failed.map((f) => f.name)).toEqual(['bad.md']);
    expect(ignored).toBe(1);
  });
});
