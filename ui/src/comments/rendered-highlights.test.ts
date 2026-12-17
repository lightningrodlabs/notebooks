import { describe, it, expect } from 'vitest';
import * as Automerge from '@automerge/automerge';
import { findRendered, renderedQuotes } from './rendered-highlights';
import { commentsView } from './model';
import { markName } from './types';
import { TextEditorState } from '../grammar';
import { suggestInsert } from '../suggestions/ops';
import { textOf } from '../text';
import { Marked } from '@ts-stack/markdown';

describe('renderedQuotes', () => {
  it('quotes the commented word, not the suggestion, when an insert is pending before it', () => {
    let doc = Automerge.change(Automerge.from<TextEditorState>({ body: 'Hello commented text', comments: {} }), s => {
      s.comments!.c1 = { id: 'c1', author: 'x', created: 1, text: 'note', quote: 'commented', resolved: false, replies: [] };
      Automerge.mark(s, ['body'], { start: 6, end: 15, expand: 'none' }, markName('c1'), true);
    });
    doc = Automerge.change(doc, s => { suggestInsert(s, 'agentA', 0, 'new text '); });
    const quotes = renderedQuotes(textOf(doc), commentsView(doc, false));
    expect(quotes.map(q => q.exact)).toEqual(['commented']);
  });
});

describe('finding a comment in the rendered note', () => {
  /** The rendered note's text content. */
  const rendered = (body: string) => Marked.parse(body).replace(/<[^>]+>/g, '');

  /** Comments on the nth `needle` and returns which occurrence in the rendered text is found, or -1. */
  function occurrenceFound(body: string, needle: string, nth: number): number {
    let at = -1;
    for (let i = 0; i <= nth; i += 1) at = body.indexOf(needle, at + 1);
    const doc = Automerge.change(Automerge.from<TextEditorState>({ body, comments: {} }), s => {
      s.comments!.c1 = { id: 'c1', author: 'x', created: 1, text: 'note', quote: needle, resolved: false, replies: [] };
      Automerge.mark(s, ['body'], { start: at, end: at + needle.length, expand: 'none' }, markName('c1'), true);
    });
    const text = rendered(body);
    const [hit] = findRendered(text, textOf(doc), commentsView(doc, false));
    return hit ? text.slice(0, hit.start).split(needle).length - 1 : -1;
  }

  it('picks the commented repeat when the words around every repeat are the same', () => {
    const body = Array.from({ length: 12 }, () => '## Task\n\n- **Owner**: to be decided by the whole team\n- **Status**: [open](https://example.com/a/long/address)\n').join('\n');
    expect(Array.from({ length: 12 }, (_, i) => occurrenceFound(body, 'Owner', i))).toEqual(Array.from({ length: 12 }, (_, i) => i));
  });

  it('finds a comment that spans blocks and syntax, with its spaces', () => {
    const body = 'one **two** snake_case\n\n- three\n- four';
    const doc = Automerge.change(Automerge.from<TextEditorState>({ body, comments: {} }), s => {
      s.comments!.c1 = { id: 'c1', author: 'x', created: 1, text: 'note', quote: '', resolved: false, replies: [] };
      Automerge.mark(s, ['body'], { start: 4, end: body.indexOf('three') + 5, expand: 'none' }, markName('c1'), true);
    });
    const text = rendered(body);
    const [hit] = findRendered(text, body, commentsView(doc, false));
    expect(text.slice(hit.start, hit.end)).toMatch(/^two snake_case\s+three$/);
  });

  it('does not count text that a pending suggestion inserts', () => {
    const body = 'same words here\n\nsame words here\n\nsame words here\n';
    let doc = Automerge.change(Automerge.from<TextEditorState>({ body, comments: {} }), s => {
      s.comments!.c1 = { id: 'c1', author: 'x', created: 1, text: 'note', quote: 'words', resolved: false, replies: [] };
      Automerge.mark(s, ['body'], { start: 22, end: 27, expand: 'none' }, markName('c1'), true);
    });
    doc = Automerge.change(doc, s => { suggestInsert(s, 'agentA', 0, 'a long suggested passage, '); });
    expect(findRendered(body, textOf(doc), commentsView(doc, false))).toEqual([{ start: 22, end: 27 }]);
  });
});
