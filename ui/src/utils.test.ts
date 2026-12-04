import { describe, it, expect } from 'vitest';
import { Marked } from '@ts-stack/markdown';
import './utils';

describe('markdown rendering of task lines', () => {
  const doc = [
    '# Title',
    '',
    'A paragraph with an array `[]` and a link [x](http://e.org).',
    '',
    '```javascript',
    'const a = [];',
    '```',
    '',
    'More text.',
    '',
    '- [x] done item',
    '- [ ] open <b>item</b>',
  ].join('\n');

  it('leaves the text above a task list alone', () => {
    const html = Marked.parse(doc);
    expect(html).toContain('A paragraph with an array');
    expect(html).toContain('More text.');
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html.indexOf('More text.')).toBeLessThan(html.indexOf('checkbox'));
  });

  it('renders checked and open tasks, with their text escaped', () => {
    const html = Marked.parse(doc);
    expect(html).toContain('<input type="checkbox" disabled checked> done item');
    expect(html).toContain('<input type="checkbox" disabled> open &lt;b&gt;item&lt;/b&gt;');
  });
});
