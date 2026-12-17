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

describe('mermaid blocks', () => {
  it('become the diagram element, with the source escaped', () => {
    const html = Marked.parse('```mermaid\nflowchart LR\n  A[<img src=x onerror=alert(1)>] --> B\n```');
    expect(html).toContain('<nb-mermaid><pre><code>flowchart LR\n  A[&lt;img src=x onerror=alert(1)&gt;] --&gt; B\n</code></pre></nb-mermaid>');
    expect(html).not.toContain('<img');
  });

  it('leave other code blocks alone', () => {
    expect(Marked.parse('```js\nconst a = 1;\n```')).not.toContain('nb-mermaid');
  });
});
