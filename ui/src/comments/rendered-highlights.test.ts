import { describe, it, expect } from 'vitest';
import * as Automerge from '@automerge/automerge';
import { renderedQuotes } from './rendered-highlights';
import { commentsView } from './model';
import { markName } from './types';
import { TextEditorState } from '../grammar';
import { suggestInsert } from '../suggestions/ops';
import { textOf } from '../text';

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
