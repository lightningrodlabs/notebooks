import { LitElement, html, css } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { getFolkColors, SliceStore } from '@holochain-syn/core';
import {
  AgentPubKey,
  decodeHashFromBase64,
  encodeHashToBase64,
} from '@holochain/client';
import { derived, get, StoreSubscriber } from '@holochain-open-dev/stores';
import { consume } from '@lit/context';
import { ProfilesStore, profilesStoreContext } from '@holochain-open-dev/profiles';
import { toPromise } from '@holochain-open-dev/stores';
import { wrapPathInSvg } from '@holochain-open-dev/elements';
import { mdiCommentPlusOutline } from '@mdi/js';
import '@shoelace-style/shoelace/dist/components/button/button.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import { styleMap } from 'lit/directives/style-map.js';
import './agent-cursor.js';

// ProseMirror imports
import { EditorView, Decoration, DecorationSet } from 'prosemirror-view';
import { EditorState, Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Schema, Node as PMNode } from 'prosemirror-model';
import { schema as basicSchema } from 'prosemirror-schema-basic';
import { addListNodes, sinkListItem, liftListItem } from 'prosemirror-schema-list';
import { history, undo, redo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { exampleSetup } from 'prosemirror-example-setup';

import {
  AgentSelection,
  TextEditorEphemeralState,
  TextEditorState,
  textEditorGrammar,
} from '../grammar.js';
import { cursorToPosition } from '../utils.js';
import { textOf } from '../text.js';
import { findHits, Reveal } from '../search.js';
import { CommentsController, CommentsHost } from '../comments/controller.js';
import { Segment } from '../comments/ranges.js';
import { SuggestionRange } from '../suggestions/ranges.js';
import { SuggestDecoSpec, suggestDecorationSpecs } from '../suggestions/pm-decorations.js';
import { placeAddButton } from '../comments/add-button.js';
import { commentStyles } from '../comments/styles.js';
import './comment-margin.js';
import { CommentMargin } from './comment-margin.js';
import { commentMarginTemplate } from '../comments/margin-template.js';
import { Person } from '../comments/people.js';

const commentsKey = new PluginKey<DecorationSet>('nb-comments');
const suggestKey = new PluginKey<DecorationSet>('nb-suggestions');
/** The revealed search hit: set by a transaction carrying [from, to], cleared by the next selection the user makes. */
const searchHitKey = new PluginKey<DecorationSet>('nb-search-hit');

const searchHitPlugin = new Plugin<DecorationSet>({
  key: searchHitKey,
  state: {
    init: () => DecorationSet.empty,
    apply(tr, prev) {
      const hit = tr.getMeta(searchHitKey) as [number, number] | undefined;
      if (hit) return DecorationSet.create(tr.doc, [Decoration.inline(hit[0], hit[1], { class: 'nb-search-hit' })]);
      if (tr.selectionSet && !tr.getMeta('remote')) return DecorationSet.empty;
      return tr.docChanged ? prev.map(tr.mapping, tr.doc) : prev;
    },
  },
  props: {
    decorations: state => searchHitKey.getState(state),
  },
});

interface CommentsMeta {
  segs: Segment[];
  activeId: string | null;
  /** markdown offset → ProseMirror position, valid for the doc being decorated */
  toPm: (offset: number) => number;
}

function buildCommentDecorations(doc: PMNode, meta: CommentsMeta): DecorationSet {
  const max = doc.content.size;
  const decos: Decoration[] = [];
  for (const seg of meta.segs) {
    const from = Math.max(0, Math.min(meta.toPm(seg.start), max));
    const to = Math.max(0, Math.min(meta.toPm(seg.end), max));
    if (from < to) {
      const active = meta.activeId !== null && seg.ids.includes(meta.activeId);
      const cls = `nb-comment nb-depth-${Math.min(seg.ids.length, 3)}${active ? ' nb-comment-active' : ''}`;
      decos.push(Decoration.inline(from, to, { class: cls, 'data-comment-ids': seg.ids.join(' ') }));
    }
  }
  return DecorationSet.create(doc, decos);
}

function buildSuggestDecorations(doc: PMNode, specs: SuggestDecoSpec[]): DecorationSet {
  return DecorationSet.create(
    doc,
    specs.map(s => {
      if (s.type === 'inline') return Decoration.inline(s.from, s.to, { class: s.class, style: s.style });
      return Decoration.widget(
        s.pos,
        () => {
          const el = document.createElement('span');
          el.className = s.class;
          el.setAttribute('style', s.style);
          el.textContent = '¶';
          return el;
        },
        { side: -1 },
      );
    }),
  );
}

/**
 * <syn-pm-editor>
 * A ProseMirror-based collaborative editor that integrates directly with Holochain Syn.
 * Works like syn-md-editor but uses ProseMirror for rich text editing.
 */
@customElement('syn-pm-editor')
export class SynPmEditor extends LitElement implements CommentsHost {
  @property({ type: Object })
  slice!: SliceStore<TextEditorState, TextEditorEphemeralState>;

  @property({ type: Function})
  doSet = (val: string) => {
    this.setPlainTextContent(val);
  }

  // docState (the live automerge doc), not state: cursor positions resolve
  // element ids via Automerge.getObjectId, which needs a real document — on
  // the materialized toJS snapshot it throws "must be the document root"
  _state = new StoreSubscriber(
    this,
    () => this.slice.docState,
    () => [this.slice]
  );

  _cursors = new StoreSubscriber(
    this,
    () => this.slice.ephemeral,
    () => [this.slice]
  );

  private view: EditorView | null = null;

  private schema: Schema;

  @query('#editor') private editorEl!: HTMLDivElement;

  @query('.nb-row') private rowEl!: HTMLDivElement;

  @query('comment-margin') private marginEl!: CommentMargin | null;

  /** Comments: derived state, mutations and margin cards (see comments/controller.ts). */
  comments = new CommentsController(this);

  @consume({ context: profilesStoreContext, subscribe: true })
  profilesStore!: ProfilesStore;

  /** Everyone with a profile in the group, for mentions and assignment. */
  private _people = new StoreSubscriber(
    this,
    () => this.profilesStore.allProfiles,
    () => [this.profilesStore]
  );

  private people(): Person[] {
    const v = this._people.value;
    if (!v || v.status !== 'complete') return [];
    return Array.from(v.value.entries())
      .filter(([, profile]) => !!profile?.entry) // a profile still loading
      .map(([key, profile]) => ({ key: encodeHashToBase64(key), name: profile.entry.nickname }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Nickname for an author key, for the markdown copy. */
  private nameOf = async (author: string): Promise<string | undefined> => {
    if (!this.profilesStore) return undefined;
    const store = this.profilesStore.profiles.get(decodeHashFromBase64(author));
    if (!store) return undefined;
    const profile = await toPromise(store);
    return profile?.entry.nickname;
  };

  /** Whether the margin is shown; the note shell owns it and listens for `show-comments`. */
  @property({ type: Boolean })
  showComments = false;

  /** Card to focus once the margin is on screen (it may only appear after the shell re-renders). */
  private _pendingFocus: string | null = null;

  /** A search hit to select and scroll to once the note's text is in the editor. */
  @property({ type: Object })
  reveal: Reveal | undefined;

  private _revealed: Reveal | undefined;

  /**
   * A hit in the document's displayed text, as ProseMirror positions [from, to).
   * The displayed text has no markdown syntax, so markdown offsets only map
   * approximately: when the displayed text has as many occurrences of `query`
   * as the markdown, take the same one by count (`ordinal`, of `count`);
   * otherwise take the one closest to `near`.
   */
  private findInDoc(query: string, ordinal: number, count: number, near: number): [number, number] | undefined {
    const plain: string[] = [];
    const posOf: number[] = [];
    this.view!.state.doc.descendants((node, pos) => {
      if (node.isText) {
        for (let i = 0; i < node.text!.length; i += 1) {
          plain.push(node.text![i]);
          posOf.push(pos + i);
        }
      } else if (node.isBlock && plain.length > 0) {
        plain.push('\n');
        posOf.push(pos);
      }
      return true;
    });
    const q = query.toLowerCase();
    if (!q) return undefined;
    const found = findHits(plain.join(''), q, Infinity).hits.map(h => h.offset);
    if (found.length === 0) return undefined;
    const best = found.length === count
      ? found[ordinal]
      : found.reduce((a, b) => (Math.abs(posOf[b] - near) < Math.abs(posOf[a] - near) ? b : a));
    return [posOf[best], posOf[best + q.length - 1] + 1];
  }

  private applyReveal() {
    const r = this.reveal;
    if (!r || r === this._revealed || !this.view) return;
    // offsetToPm maps against what docToText last built, so build it for the current doc.
    if (!this.docToText(this.view.state.doc)) return; // the note's text has not arrived yet
    this._revealed = r;
    const inMarkdown = findHits(textOf(this._state.value), r.query, Infinity).hits.map(h => h.offset);
    const ordinal = inMarkdown.filter(o => o < r.offset).length;
    const range = this.findInDoc(r.query, ordinal, inMarkdown.length, this.offsetToPm(r.offset));
    if (!range) return;
    const [from, to] = range;
    if (r.focus !== false) this.view.focus();
    this.view.dispatch(this.view.state.tr.setSelection(TextSelection.create(this.view.state.doc, from, to)).setMeta(searchHitKey, [from, to]));
    requestAnimationFrame(() => {
      if (!this.view) return;
      const { node } = this.view.domAtPos(from);
      (node instanceof Element ? node : node.parentElement)?.scrollIntoView({ block: 'center' });
    });
  }

  private requestShowComments() {
    this.dispatchEvent(new CustomEvent('show-comments', { bubbles: true, composed: true }));
  }

  /** Where the floating "+ Comment" button sits while there is a selection, relative to the editor container. */
  @state() private _addButton: { left: number; top: number } | null = null;

  private isUpdatingFromSyn = false;

  // Cache for the last state text to avoid unnecessary rebuilds
  private lastStateText: string = '';

  // Cache for position mapping between ProseMirror and markdown
  private pmToMarkdownMap: Map<number, number> = new Map();

  private markdownToPmMap: Map<number, number> = new Map();

  @state()
  private _ctrlPressCount = 0;

  @state()
  private _showSecretButton = false;

  @state()
  private _isAutoTyping = false;

  @state()
  private _delayedCursors: TextEditorEphemeralState = {};

  @state()
  private _showCursors = true;

  private _ctrlPressTimer: any = null;

  private _cursorUpdateTimer: any = null;

  private _autoTypeInterval: any = null;

  private _loremIpsum = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur. Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum. ';

  private _loremIndex = 0;

  private _boundHandleKeyDown = this._handleKeyDown.bind(this);

  private _boundHandleKeyUp = this._handleKeyUp.bind(this);

  constructor() {
    super();
    // Create schema with lists
    const mySchema = new Schema({
      nodes: addListNodes(basicSchema.spec.nodes, 'paragraph block*', 'block'),
      marks: basicSchema.spec.marks,
    });
    this.schema = mySchema;
    
    // Debug: log schema nodes
    console.log('[Schema] Available nodes:', Object.keys(this.schema.nodes));
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('keydown', this._boundHandleKeyDown);
    window.addEventListener('keyup', this._boundHandleKeyUp);
  }

  firstUpdated() {
    this.initializeEditor();
  }

  private initializeEditor() {
    const synState = this._state.value;
    const initialText = textOf(synState);

    // Create initial doc
    const doc = this.createDocFromText(initialText);

    // Create editor state
    const state = EditorState.create({
      schema: this.schema,
      doc,
      plugins: [
        ...exampleSetup({ schema: this.schema }),
        keymap({
          'Mod-z': undo,
          'Mod-y': redo,
          'Tab': (state, dispatch) => {
            // Try to sink list item first
            if (sinkListItem(this.schema.nodes.list_item)(state, dispatch)) return true;
            // Otherwise insert two spaces
            if (dispatch) dispatch(state.tr.insertText('  ').scrollIntoView());
            return true;
          },
          'Shift-Tab': (state, dispatch) =>
            liftListItem(this.schema.nodes.list_item)(state, dispatch),
        }),
        this.createSynPlugin(),
        this.createCommentsPlugin(),
        this.createSuggestionsPlugin(),
        searchHitPlugin,
      ],
    });

    // Create view
    this.view = new EditorView(this.editorEl, { state });

    // Subscribe to Syn changes
    this.subscribeToSynChanges();
    
    // Listen for scroll events on the ProseMirror DOM to update cursor positions
    this.view.dom.addEventListener('scroll', () => {
      this.requestUpdate();
    });
    // Also listen on the editor container in case scroll happens there
    this.editorEl.addEventListener('scroll', () => {
      this.requestUpdate();
    });

    setTimeout(() => this.view?.focus(), 100);
  }

  private createDocFromText(text: string): PMNode {
    // console.log('createDocFromText input:', JSON.stringify(text));
    if (!text) {
      return this.schema.node('doc', null, [this.schema.node('paragraph')]);
    }

    // Parse lines and group consecutive list items
    const lines = text.split('\n');
    const nodes: PMNode[] = [];
    let i = 0;
    
    while (i < lines.length) {
      const line = lines[i];
      let handled = false;
      
      if (!line) {
        // Empty line = empty paragraph
        nodes.push(this.schema.node('paragraph'));
        i += 1;
      } else {
        // Check for heading
        const headingMatch = line.match(/^(#{1,6})\s(.+)$/);
        if (headingMatch) {
          const level = headingMatch[1].length;
          const content = this.schema.text(headingMatch[2]);
          nodes.push(this.schema.node('heading', { level }, content));
          i += 1;
          handled = true;
        }
        
        // Check for blockquote - group consecutive lines
        if (!handled) {
          const quoteMatch = line.match(/^>\s?(.*)$/);
          if (quoteMatch) {
            const paragraphs: PMNode[] = [];
            while (i < lines.length) {
              const itemMatch = lines[i].match(/^>\s?(.*)$/);
              if (!itemMatch) break;
              const content = this.parseInlineFormatting(itemMatch[1]);
              paragraphs.push(this.schema.node('paragraph', null, content));
              i += 1;
            }
            nodes.push(this.schema.node('blockquote', null, paragraphs));
            handled = true;
          }
        }
        
        // Check for bullet list - group consecutive items
        if (!handled) {
          const bulletMatch = line.match(/^[-*]\s(.+)$/);
          if (bulletMatch) {
            const listItems: PMNode[] = [];
            while (i < lines.length) {
              const itemMatch = lines[i].match(/^[-*]\s(.+)$/);
              if (!itemMatch) break;
              const content = this.parseInlineFormatting(itemMatch[1]);
              listItems.push(this.schema.node('list_item', null, [
                this.schema.node('paragraph', null, content)
              ]));
              i += 1;
            }
            nodes.push(this.schema.node('bullet_list', null, listItems));
            handled = true;
          }
        }
        
        // Check for ordered list - group consecutive items
        if (!handled) {
          const orderedMatch = line.match(/^(\d+)\.\s(.+)$/);
          if (orderedMatch) {
            const listItems: PMNode[] = [];
            const startOrder = parseInt(orderedMatch[1], 10);
            while (i < lines.length) {
              const itemMatch = lines[i].match(/^\d+\.\s(.+)$/);
              if (!itemMatch) break;
              const content = this.parseInlineFormatting(itemMatch[1]);
              listItems.push(this.schema.node('list_item', null, [
                this.schema.node('paragraph', null, content)
              ]));
              i += 1;
            }
            nodes.push(this.schema.node('ordered_list', { order: startOrder }, listItems));
            handled = true;
          }
        }
        
        // Check for standalone image on its own line
        if (!handled) {
          const imageMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
          if (imageMatch) {
            const alt = imageMatch[1];
            const src = imageMatch[2];
            console.log('[createDocFromText] Parsing standalone image:', { alt, src });
            // Images are inline nodes, so wrap them in a paragraph
            const imageNode = this.schema.node('image', { src, alt, title: alt });
            nodes.push(this.schema.node('paragraph', null, [imageNode]));
            i += 1;
            handled = true;
          }
        }
        
        // Regular paragraph
        if (!handled) {
          const content = this.parseInlineFormatting(line);
          nodes.push(this.schema.node('paragraph', null, content));
          i += 1;
        }
      }
    }

    return this.schema.node('doc', null, nodes);
  }

  private parseInlineFormatting(text: string): PMNode[] | undefined {
    if (!text) return undefined;
    
    const nodes: PMNode[] = [];
    let i = 0;
    
    while (i < text.length) {
      let handled = false;
      
      // Check for images ![alt](src)
      if (!handled && text[i] === '!' && text[i + 1] === '[') {
        const closeBracket = text.indexOf(']', i + 2);
        if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
          const closeParen = text.indexOf(')', closeBracket + 2);
          if (closeParen !== -1) {
            const alt = text.substring(i + 2, closeBracket);
            const src = text.substring(closeBracket + 2, closeParen);
            console.log('[parseInlineFormatting] Parsing inline image:', { alt, src });
            nodes.push(this.schema.node('image', { src, alt, title: alt }));
            i = closeParen + 1;
            handled = true;
          }
        }
      }
      
      // Check for links [text](url)
      if (!handled && text[i] === '[') {
        const closeBracket = text.indexOf(']', i + 1);
        if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
          const closeParen = text.indexOf(')', closeBracket + 2);
          if (closeParen !== -1) {
            const linkText = text.substring(i + 1, closeBracket);
            const href = text.substring(closeBracket + 2, closeParen);
            const mark = this.schema.marks.link.create({ href });
            nodes.push(this.schema.text(linkText, [mark]));
            i = closeParen + 1;
            handled = true;
          }
        }
      }
      
      // Check for bold+italic (*** or ***)
      if (!handled && text.substring(i, i + 3) === '***') {
        const end = text.indexOf('***', i + 3);
        if (end !== -1) {
          const content = text.substring(i + 3, end);
          const marks = [this.schema.marks.strong.create(), this.schema.marks.em.create()];
          nodes.push(this.schema.text(content, marks));
          i = end + 3;
          handled = true;
        }
      }
      
      // Check for bold (** or **)
      if (!handled && text.substring(i, i + 2) === '**') {
        const end = text.indexOf('**', i + 2);
        if (end !== -1) {
          const content = text.substring(i + 2, end);
          const mark = this.schema.marks.strong.create();
          nodes.push(this.schema.text(content, [mark]));
          i = end + 2;
          handled = true;
        }
      }
      
      // Check for italic (* or *)
      if (!handled && text[i] === '*') {
        const end = text.indexOf('*', i + 1);
        if (end !== -1 && text[end - 1] !== '*' && (end === i + 1 || text[i + 1] !== '*')) {
          const content = text.substring(i + 1, end);
          const mark = this.schema.marks.em.create();
          nodes.push(this.schema.text(content, [mark]));
          i = end + 1;
          handled = true;
        }
      }
      
      // Check for code (` or `)
      if (!handled && text[i] === '`') {
        const end = text.indexOf('`', i + 1);
        if (end !== -1) {
          const content = text.substring(i + 1, end);
          const mark = this.schema.marks.code.create();
          nodes.push(this.schema.text(content, [mark]));
          i = end + 1;
          handled = true;
        }
      }
      
      // Plain text - collect until next special character
      if (!handled) {
        let plainEnd = i + 1;
        while (plainEnd < text.length && text[plainEnd] !== '*' && text[plainEnd] !== '`' && text[plainEnd] !== '[') {
          plainEnd += 1;
        }
        nodes.push(this.schema.text(text.substring(i, plainEnd)));
        i = plainEnd;
      }
    }
    
    return nodes.length > 0 ? nodes : undefined;
  }

  private docToText(doc: PMNode): string {
    // Custom serialization: use single newlines between paragraphs, not double
    const lines: string[] = [];
    
    doc.forEach((node) => {
      if (node.type.name === 'paragraph') {
        // Serialize the paragraph content to markdown (for bold, italic, etc.)
        let text = '';
        node.forEach((child) => {
          if (child.type.name === 'image') {
            // Handle images within paragraphs
            const alt = child.attrs.alt || '';
            const src = child.attrs.src || '';
            console.log('[docToText] Serializing image:', { alt, src });
            text += `![${alt}](${src})`;
          } else if (child.isText) {
            let prefix = '';
            let suffix = '';
            
            // Check for link mark first
            const linkMark = child.marks.find(m => m.type.name === 'link');
            if (linkMark) {
              // Link format: [text](url)
              prefix = '[';
              suffix = `](${linkMark.attrs.href})`;
            }
            
            // Check for both strong and em marks (bold + italic)
            const hasStrong = child.marks.some(m => m.type.name === 'strong');
            const hasEm = child.marks.some(m => m.type.name === 'em');
            const hasCode = child.marks.some(m => m.type.name === 'code');
            
            if (hasStrong && hasEm) {
              // Both bold and italic = ***
              prefix += '***';
              suffix = '***' + suffix;
            } else if (hasStrong) {
              // Just bold = **
              prefix += '**';
              suffix = '**' + suffix;
            } else if (hasEm) {
              // Just italic = *
              prefix += '*';
              suffix = '*' + suffix;
            } else if (hasCode) {
              // Code = `
              prefix += '`';
              suffix = '`' + suffix;
            }
            
            text += prefix + (child.text || '') + suffix;
          }
        });
        lines.push(text); // Empty string for empty paragraphs
      } else if (node.type.name === 'heading') {
        const level = node.attrs.level || 1;
        const hashes = '#'.repeat(level);
        // Serialize heading content with inline formatting
        let text = '';
        node.forEach((child) => {
          if (child.isText) {
            let prefix = '';
            let suffix = '';
            
            // Check for link mark first
            const linkMark = child.marks.find(m => m.type.name === 'link');
            if (linkMark) {
              prefix = '[';
              suffix = `](${linkMark.attrs.href})`;
            }
            
            const hasStrong = child.marks.some(m => m.type.name === 'strong');
            const hasEm = child.marks.some(m => m.type.name === 'em');
            const hasCode = child.marks.some(m => m.type.name === 'code');
            
            if (hasStrong && hasEm) {
              prefix += '***';
              suffix = '***' + suffix;
            } else if (hasStrong) {
              prefix += '**';
              suffix = '**' + suffix;
            } else if (hasEm) {
              prefix += '*';
              suffix = '*' + suffix;
            } else if (hasCode) {
              prefix += '`';
              suffix = '`' + suffix;
            }
            
            text += prefix + (child.text || '') + suffix;
          }
        });
        lines.push(`${hashes} ${text}`);
      } else if (node.type.name === 'blockquote') {
        // Blockquote: serialize each paragraph on its own line with >
        node.forEach((child) => {
          if (child.type.name === 'paragraph') {
            let text = '';
            child.forEach((textNode) => {
              if (textNode.isText) {
                let prefix = '';
                let suffix = '';
                
                // Check for link mark first
                const linkMark = textNode.marks.find(m => m.type.name === 'link');
                if (linkMark) {
                  prefix = '[';
                  suffix = `](${linkMark.attrs.href})`;
                }
                
                const hasStrong = textNode.marks.some(m => m.type.name === 'strong');
                const hasEm = textNode.marks.some(m => m.type.name === 'em');
                const hasCode = textNode.marks.some(m => m.type.name === 'code');
                
                if (hasStrong && hasEm) {
                  prefix += '***';
                  suffix = '***' + suffix;
                } else if (hasStrong) {
                  prefix += '**';
                  suffix = '**' + suffix;
                } else if (hasEm) {
                  prefix += '*';
                  suffix = '*' + suffix;
                } else if (hasCode) {
                  prefix += '`';
                  suffix = '`' + suffix;
                }
                
                text += prefix + (textNode.text || '') + suffix;
              }
            });
            lines.push(`> ${text}`);
          }
        });
      } else if (node.type.name === 'bullet_list') {
        // Bullet list: each item on its own line with -
        node.forEach((listItem) => {
          if (listItem.type.name === 'list_item') {
            // Serialize the paragraph content inside the list item
            let itemText = '';
            listItem.descendants((child) => {
              if (child.isText) {
                let prefix = '';
                let suffix = '';
                
                // Check for link mark first
                const linkMark = child.marks.find(m => m.type.name === 'link');
                if (linkMark) {
                  prefix = '[';
                  suffix = `](${linkMark.attrs.href})`;
                }
                
                const hasStrong = child.marks.some(m => m.type.name === 'strong');
                const hasEm = child.marks.some(m => m.type.name === 'em');
                const hasCode = child.marks.some(m => m.type.name === 'code');
                
                if (hasStrong && hasEm) {
                  prefix += '***';
                  suffix = '***' + suffix;
                } else if (hasStrong) {
                  prefix += '**';
                  suffix = '**' + suffix;
                } else if (hasEm) {
                  prefix += '*';
                  suffix = '*' + suffix;
                } else if (hasCode) {
                  prefix += '`';
                  suffix = '`' + suffix;
                }
                
                itemText += prefix + (child.text || '') + suffix;
              }
            });
            lines.push(`- ${itemText}`);
          }
        });
      } else if (node.type.name === 'ordered_list') {
        // Ordered list: each item on its own line with number
        const order = node.attrs.order || 1;
        let itemNum = order;
        node.forEach((listItem) => {
          if (listItem.type.name === 'list_item') {
            // Serialize the paragraph content inside the list item
            let itemText = '';
            listItem.descendants((child) => {
              if (child.isText) {
                let prefix = '';
                let suffix = '';
                
                // Check for link mark first
                const linkMark = child.marks.find(m => m.type.name === 'link');
                if (linkMark) {
                  prefix = '[';
                  suffix = `](${linkMark.attrs.href})`;
                }
                
                child.marks.forEach((mark) => {
                  if (mark.type.name === 'strong') {
                    prefix += '**';
                    suffix = '**' + suffix;
                  } else if (mark.type.name === 'em') {
                    prefix += '*';
                    suffix = '*' + suffix;
                  } else if (mark.type.name === 'code') {
                    prefix += '`';
                    suffix = '`' + suffix;
                  }
                });
                itemText += prefix + (child.text || '') + suffix;
              }
            });
            lines.push(`${itemNum}. ${itemText}`);
            itemNum += 1;
          }
        });
      } else {
        // Fallback for other node types
        lines.push(node.textContent);
      }
    });
    
    const markdown = lines.join('\n');
    // console.log('docToText serialized:', JSON.stringify(markdown));
    
    // Build position mapping by walking the doc and the markdown in parallel
    this.buildPositionMaps(doc, markdown);
    
    return markdown;
  }

  private buildPositionMaps(doc: PMNode, markdown: string) {
    this.pmToMarkdownMap.clear();
    this.markdownToPmMap.clear();
    
    // Walk through the document and match it to the markdown string
    let markdownIndex = 0;
    
    doc.forEach((node, offset) => {
      const nodeStart = offset;
      
      if (node.type.name === 'heading') {
        const level = node.attrs.level || 1;
        const prefix = '#'.repeat(level) + ' ';
        markdownIndex += prefix.length; // Skip "# " or "## " etc.
        
        this.mapTextContent(node, nodeStart + 1, markdown, markdownIndex);
        markdownIndex += node.textContent.length;
        
      } else if (node.type.name === 'blockquote') {
        markdownIndex += 2; // Skip "> "
        
        // Blockquote contains a paragraph, so we need to go deeper
        node.forEach((child, childOffset) => {
          if (child.type.name === 'paragraph') {
            this.mapTextContent(child, nodeStart + childOffset + 2, markdown, markdownIndex);
            markdownIndex += child.textContent.length;
          }
        });
        
      } else if (node.type.name === 'bullet_list') {
        node.forEach((listItem, listItemOffset) => {
          if (listItem.type.name === 'list_item') {
            markdownIndex += 2; // Skip "- "
            
            // List item contains a paragraph
            listItem.forEach((child, childOffset) => {
              if (child.type.name === 'paragraph') {
                // PM position = nodeStart (bullet_list) + listItemOffset (list_item) + childOffset (paragraph) + 3
                // +1 for bullet_list open, +1 for list_item open, +1 for paragraph open
                const pmPos = nodeStart + listItemOffset + childOffset + 3;
                this.mapTextContent(child, pmPos, markdown, markdownIndex);
                markdownIndex += child.textContent.length;
              }
            });
            
            // Account for newline after list item
            if (markdownIndex < markdown.length && markdown[markdownIndex] === '\n') {
              markdownIndex += 1;
            }
          }
        });
        return; // Already handled newline
        
      } else if (node.type.name === 'ordered_list') {
        let itemNum = 1;
        node.forEach((listItem, listItemOffset) => {
          if (listItem.type.name === 'list_item') {
            const prefix = `${itemNum}. `;
            markdownIndex += prefix.length; // Skip "1. " or "2. " etc.
            
            // List item contains a paragraph
            listItem.forEach((child, childOffset) => {
              if (child.type.name === 'paragraph') {
                const pmPos = nodeStart + listItemOffset + childOffset + 3;
                this.mapTextContent(child, pmPos, markdown, markdownIndex);
                markdownIndex += child.textContent.length;
              }
            });
            
            // Account for newline after list item
            if (markdownIndex < markdown.length && markdown[markdownIndex] === '\n') {
              markdownIndex += 1;
            }
            
            itemNum += 1;
          }
        });
        return; // Already handled newline
        
      } else if (node.type.name === 'paragraph') {
        const startIndex = markdownIndex;
        this.mapTextContent(node, nodeStart + 1, markdown, markdownIndex);
        // Find how much markdown we consumed by looking at the next newline or end
        const lineEnd = markdown.indexOf('\n', startIndex);
        if (lineEnd !== -1) {
          markdownIndex = lineEnd;
        } else {
          markdownIndex = markdown.length;
        }
      }
      
      // Account for newline after this node
      if (markdownIndex < markdown.length && markdown[markdownIndex] === '\n') {
        markdownIndex += 1;
      }
    });
    
    // console.log('Built position maps:', {
    //   totalMappings: this.pmToMarkdownMap.size,
    //   pmToMd: Array.from(this.pmToMarkdownMap.entries()).slice(0, 20),
    //   mdToPm: Array.from(this.markdownToPmMap.entries()).slice(0, 20),
    //   markdown: JSON.stringify(markdown.substring(0, 100)),
    // });
  }

  private mapTextContent(node: PMNode, pmStart: number, markdown: string, mdStart: number) {
    let markdownIndex = mdStart;
    
    node.descendants((child, pos) => {
      if (child.type.name === 'image') {
        // Handle inline images within paragraphs
        const pmPos = pmStart + pos;
        const alt = child.attrs.alt || '';
        const src = child.attrs.src || '';
        const imageMarkdown = `![${alt}](${src})`;
        
        // Map the image node to its markdown position
        this.pmToMarkdownMap.set(pmPos, markdownIndex);
        this.markdownToPmMap.set(markdownIndex, pmPos);
        
        // Skip the entire image markdown
        markdownIndex += imageMarkdown.length;
        
        return false; // Don't descend into image node
      }
      
      if (child.isText && child.text) {
        const pmPos = pmStart + pos;
        
        // Check for link mark to skip link syntax
        const linkMark = child.marks.find(m => m.type.name === 'link');
        if (linkMark) {
          // Skip opening bracket [
          while (markdownIndex < markdown.length && markdown[markdownIndex] === '[') {
            markdownIndex += 1;
          }
        }
        
        // Determine how many formatting characters to skip based on marks
        let openingChars = 0;
        const hasStrong = child.marks.some(m => m.type.name === 'strong');
        const hasEm = child.marks.some(m => m.type.name === 'em');
        const hasCode = child.marks.some(m => m.type.name === 'code');
        
        if (hasCode) {
          openingChars += 1; // `
        }
        if (hasStrong && hasEm) {
          openingChars += 3; // ***
        } else if (hasStrong) {
          openingChars += 2; // **
        } else if (hasEm) {
          openingChars += 1; // *
        }
        
        // Skip opening formatting characters
        markdownIndex += openingChars;
        
        // Map each content character
        for (let i = 0; i < child.text.length; i += 1) {
          const charPmPos = pmPos + i;
          const char = child.text[i];
          
          // Find this character in the markdown
          if (markdownIndex < markdown.length && markdown[markdownIndex] === char) {
            this.pmToMarkdownMap.set(charPmPos, markdownIndex);
            this.markdownToPmMap.set(markdownIndex, charPmPos);
            markdownIndex += 1;
          } else {
            // Character mismatch - position mapping is broken, stop mapping this node
            console.warn('Position mapping mismatch at PM pos', charPmPos, 'expected', char, 'found', markdown[markdownIndex]);
            break;
          }
        }
        
        // Skip closing formatting characters
        markdownIndex += openingChars;
        
        // Skip closing link syntax if present
        if (linkMark) {
          // Skip ](url)
          while (markdownIndex < markdown.length && 
                 (markdown[markdownIndex] === ']' || markdown[markdownIndex] === '(' ||
                  markdown[markdownIndex] === ')' || 
                  (markdownIndex > 0 && markdown[markdownIndex - 1] === ']' && markdown[markdownIndex] !== '('))) {
            if (markdown[markdownIndex] === ')') {
              markdownIndex += 1;
              break;
            }
            markdownIndex += 1;
          }
        }
      }
      return true;
    });
  }

  // ---- comments (CommentsHost) ----

  private createCommentsPlugin(): Plugin<DecorationSet> {
    const self = this;
    return new Plugin<DecorationSet>({
      key: commentsKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, prev) {
          const meta = tr.getMeta(commentsKey) as CommentsMeta | undefined;
          if (meta) return buildCommentDecorations(tr.doc, meta);
          if (tr.docChanged) return prev.map(tr.mapping, tr.doc);
          return prev;
        },
      },
      props: {
        decorations(state) {
          return commentsKey.getState(state) ?? DecorationSet.empty;
        },
        handleClick(_view, pos) {
          self.docToText(self.view!.state.doc);
          const offset = self.proseMirrorPosToMarkdownPos(pos);
          const id = self.comments.idAt(offset);
          self.comments.activate(id);
          if (id) self.requestShowComments();
          return false;
        },
      },
    });
  }

  /** Pending suggestions, painted as decorations. Each paint replaces the whole set. */
  private createSuggestionsPlugin(): Plugin<DecorationSet> {
    return new Plugin<DecorationSet>({
      key: suggestKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, prev) {
          const specs = tr.getMeta(suggestKey) as SuggestDecoSpec[] | undefined;
          if (specs) return buildSuggestDecorations(tr.doc, specs);
          if (tr.docChanged) return prev.map(tr.mapping, tr.doc);
          return prev;
        },
      },
      props: {
        decorations(state) {
          return suggestKey.getState(state) ?? DecorationSet.empty;
        },
      },
    });
  }

  /** Markdown offset → ProseMirror position against the maps `docToText` last built. */
  private offsetToPm(offset: number): number {
    const pm = this.markdownPosToProseMirrorPos(offset);
    return Math.max(0, Math.min(pm, this.view ? this.view.state.doc.content.size : 0));
  }

  paintSuggestions(ranges: SuggestionRange[], activeId: string | null) {
    if (!this.view) return;
    // Same guard as `paint`: the position map only describes the doc it was
    // built from. Read the store, which a change updates at once; the sync
    // subscriber repaints once it has replaced the doc.
    const shown = this.docToText(this.view.state.doc);
    const synDoc = this.slice ? get(this.slice.docState) : undefined;
    const body = synDoc ? textOf(synDoc) : undefined;
    if (body === undefined || shown !== body) return;
    const colorOf = (author: string) => {
      const { r, g, b } = getFolkColors(author);
      return `rgb(${r},${g},${b})`;
    };
    const specs = suggestDecorationSpecs(
      ranges, activeId, body, o => this.offsetToPm(o), this.view.state.doc.content.size, colorOf,
    );
    this.view.dispatch(this.view.state.tr.setMeta(suggestKey, specs).setMeta('remote', true));
  }

  paint(segs: Segment[], activeId: string | null) {
    if (!this.view) return;
    // The maps only describe the doc they were built from: refresh them, and
    // skip painting while the editor still shows older text than Syn (the
    // sync subscriber repaints once it has replaced the doc).
    const shown = this.docToText(this.view.state.doc);
    if (this._state.value && shown !== textOf(this._state.value)) return;
    const meta: CommentsMeta = { segs, activeId, toPm: o => this.offsetToPm(o) };
    this.view.dispatch(this.view.state.tr.setMeta(commentsKey, meta).setMeta('remote', true));
  }

  anchorTop(offset: number): number | null {
    if (!this.view || !this.rowEl) return null;
    this.docToText(this.view.state.doc);
    try {
      const coords = this.view.coordsAtPos(this.offsetToPm(offset));
      return coords.top - this.rowEl.getBoundingClientRect().top;
    } catch (e) {
      return null;
    }
  }

  commentSelection(): { from: number; to: number } | null {
    if (!this.view) return null;
    const { from, to, empty } = this.view.state.selection;
    if (empty) return null;
    this.docToText(this.view.state.doc);
    const a = this.proseMirrorPosToMarkdownPos(from);
    const b = this.proseMirrorPosToMarkdownPos(to);
    return a < b ? { from: a, to: b } : null;
  }

  private updateAddButton() {
    if (!this.view || this.view.state.selection.empty) {
      if (this._addButton) this._addButton = null;
      return;
    }
    try {
      const coords = this.view.coordsAtPos(this.view.state.selection.to);
      const container = this.editorEl.parentElement as HTMLElement; // .editor-container, the scrolling box the button is positioned in
      this._addButton = placeAddButton(coords, container.getBoundingClientRect(), container.scrollTop, container.scrollLeft);
    } catch (e) {
      this._addButton = null;
    }
  }

  private addCommentFromSelection() {
    const id = this.comments.createFromSelection();
    this._addButton = null;
    if (!id) return;
    this._pendingFocus = id;
    this.requestShowComments();
    this.requestUpdate();
  }

  updated(changed: Map<string | number | symbol, unknown>) {
    if (changed.has('slice') && this.view) this.subscribeToSynChanges();
    this.applyReveal();
    if (this._pendingFocus && this.marginEl) {
      this.marginEl.focusCard(this._pendingFocus);
      this._pendingFocus = null;
    }
  }

  private renderMargin() {
    const c = this.comments;
    if (!this.showComments || c.total === 0) return html``;
    return commentMarginTemplate(c, this.people(), this.nameOf);
  }

  private createSynPlugin(): Plugin {
    const self = this;

    return new Plugin({
      key: new PluginKey('syn-sync'),
      
      appendTransaction(transactions, oldState, newState) {
        if (self.isUpdatingFromSyn) return null;

        const docChanged = transactions.some(tr => tr.docChanged);
        if (docChanged) {
          self.syncDocumentToSyn(oldState.doc, newState.doc);
        }

        // Sync selection changes
        const selectionChanged = transactions.some(tr => tr.selectionSet);
        const isRemote = transactions.some(tr => tr.getMeta('remote'));
        
        // Only broadcast cursor position if it's a user-initiated change, not a remote adjustment
        if ((selectionChanged || docChanged) && !isRemote) {
          const { from, to } = newState.selection;
          self.onSelectionChanged([{ from, to }]);
        }

        return null;
      },
    });
  }

  private syncDocumentToSyn(oldDoc: PMNode, newDoc: PMNode) {
    const oldText = this.docToText(oldDoc);
    const newText = this.docToText(newDoc);

    console.log('[syncDocumentToSyn] old:', oldText);
    console.log('[syncDocumentToSyn] new:', newText);

    if (oldText === newText) return;

    const changes = this.diffTexts(oldText, newText);
    
    this.slice.change((state, eph) => {
      const grammar = textEditorGrammar.changes(this.slice.myPubKey, state, eph);
      
      for (const change of changes) {
        if (change.type === 'delete') {
          grammar.delete(change.position, change.length!);
        } else if (change.type === 'insert') {
          grammar.insert(change.position, change.text!);
        }
      }
      
      // Grammar methods mutate state, don't need to return anything
    });
  }

  private diffTexts(oldText: string, newText: string): Array<{type: 'insert' | 'delete', position: number, text?: string, length?: number}> {
    // Find common prefix
    let prefixLen = 0;
    while (prefixLen < oldText.length && prefixLen < newText.length && 
           oldText[prefixLen] === newText[prefixLen]) {
      prefixLen += 1;
    }

    // Find common suffix
    let suffixLen = 0;
    while (suffixLen < oldText.length - prefixLen && 
           suffixLen < newText.length - prefixLen &&
           oldText[oldText.length - 1 - suffixLen] === newText[newText.length - 1 - suffixLen]) {
      suffixLen += 1;
    }

    const changes: Array<{type: 'insert' | 'delete', position: number, text?: string, length?: number}> = [];

    // Deletion
    const deletedLen = oldText.length - prefixLen - suffixLen;
    if (deletedLen > 0) {
      changes.push({ type: 'delete', position: prefixLen, length: deletedLen });
    }

    // Insertion
    const insertedText = newText.substring(prefixLen, newText.length - suffixLen);
    if (insertedText.length > 0) {
      changes.push({ type: 'insert', position: prefixLen, text: insertedText });
    }

    return changes;
  }

  private _sliceUnsubs: Array<() => void> = [];

  /** (Re)subscribe the editor to the slice's state and cursors; re-run whenever `slice` changes. */
  private subscribeToSynChanges() {
    const rebinding = this._sliceUnsubs.length > 0;
    for (const u of this._sliceUnsubs) u();
    this._sliceUnsubs = [];
    this.lastStateText = '';
    if (rebinding && this.view) {
      // A fresh state drops the previous note's undo history; the plugins are reused.
      this.view.updateState(EditorState.create({ schema: this.schema, doc: this.view.state.doc, plugins: this.view.state.plugins }));
    }
    this.comments.bind();
    // Subscribe to ephemeral (cursors) with debounce
    this._sliceUnsubs.push(this.slice.ephemeral.subscribe((cursors) => {
      // Initialize on first call
      if (!this._delayedCursors || Object.keys(this._delayedCursors).length === 0) {
        this._delayedCursors = cursors;
      }
      
      if (this._cursorUpdateTimer) {
        clearTimeout(this._cursorUpdateTimer);
      }
      
      // Delay cursor updates - use shorter delay if cursor is on new line
      this._showCursors = false;
      this._cursorUpdateTimer = setTimeout(() => {
        this._delayedCursors = cursors;
        this._showCursors = true;
      }, 500);
    }));
    
    // Subscribe to state separately from ephemeral (cursors)
    // This way cursor changes don't trigger document rebuilds
    this._sliceUnsubs.push(this.slice.docState.subscribe((state) => {
      if (!this.view) return;

      const stateText = textOf(state);
      
      // Only rebuild if the text actually changed
      if (stateText === this.lastStateText) {
        return; // Text hasn't changed, don't rebuild
      }
      
      this.lastStateText = stateText;
      const currentText = this.docToText(this.view.state.doc);

      if (stateText !== currentText && !this.isUpdatingFromSyn) {
        // console.log('Updating editor from Syn - text changed');
        this.isUpdatingFromSyn = true;
          
          // Capture current cursor position in OLD document
          const currentSelection = this.view.state.selection;
          const currentPmAnchor = currentSelection.anchor;
          const currentPmHead = currentSelection.head;
          
          // Convert to markdown positions in OLD document
          const oldMarkdownAnchor = this.proseMirrorPosToMarkdownPos(currentPmAnchor);
          const oldMarkdownHead = this.proseMirrorPosToMarkdownPos(currentPmHead);
          
          // Calculate text changes
          const changes = this.diffTexts(currentText, stateText);
          
          // Calculate how cursor positions should shift based on changes
          const calculateShift = (oldPos: number): number => {
            let shift = 0;
            for (const change of changes) {
              if (change.position < oldPos) {
                if (change.type === 'insert') {
                  // Text inserted before cursor - shift forward
                  shift += change.text!.length;
                } else if (change.type === 'delete') {
                  // Text deleted before cursor - shift backward
                  const deleteEnd = change.position + change.length!;
                  if (deleteEnd <= oldPos) {
                    // Entire deletion before cursor
                    shift -= change.length!;
                  } else {
                    // Deletion overlaps cursor - place cursor at deletion start
                    shift = change.position - oldPos;
                  }
                }
              }
            }
            return shift;
          };
          
          // Apply shifts to markdown positions
          const newMarkdownAnchor = oldMarkdownAnchor + calculateShift(oldMarkdownAnchor);
          const newMarkdownHead = oldMarkdownHead + calculateShift(oldMarkdownHead);
          
          // Build new document
          const newDoc = this.createDocFromText(stateText);
          
          // Replace entire document
          const tr = this.view.state.tr.replaceWith(
            0, 
            this.view.state.doc.content.size,
            newDoc.content
          );
          
          // Mark this transaction as remote so plugin doesn't broadcast cursor position,
          // and keep it out of the undo history: undo must never revert another person's edit.
          tr.setMeta('remote', true);
          tr.setMeta('addToHistory', false);
          
          // Convert adjusted markdown positions back to ProseMirror positions in NEW document
          const clampedAnchor = Math.max(0, Math.min(newMarkdownAnchor, stateText.length));
          const clampedHead = Math.max(0, Math.min(newMarkdownHead, stateText.length));
          
          const newPmAnchor = this.markdownPosToProseMirrorPos(clampedAnchor);
          const newPmHead = this.markdownPosToProseMirrorPos(clampedHead);
          
          const docSize = tr.doc.content.size;
          const safeAnchor = Math.max(0, Math.min(newPmAnchor, docSize));
          const safeHead = Math.max(0, Math.min(newPmHead, docSize));
          
          try {
            const $anchor = tr.doc.resolve(safeAnchor);
            const $head = tr.doc.resolve(safeHead);
            tr.setSelection(new TextSelection($anchor, $head));
          } catch (e) {
            // Selection might be invalid, fallback
            try {
              tr.setSelection(TextSelection.near(tr.doc.resolve(safeAnchor)));
            } catch (e2) {
              // If that fails too, just let ProseMirror use default selection
            }
          }
          
          this.view.dispatch(tr);
          this.isUpdatingFromSyn = false;
          // The replacement above threw the comment decorations away with the old doc.
          this.comments.repaint();
        }
      }
    ));
  }

  onSelectionChanged(ranges: Array<{ from: number; to: number }>) {
    if (this.isUpdatingFromSyn) return;
    // Called from appendTransaction, where view.state is still the previous
    // state: read the selection once the dispatch has applied the new one.
    queueMicrotask(() => this.updateAddButton());
    
    // Convert ProseMirror positions to markdown positions before storing in Syn
    const markdownFrom = this.proseMirrorPosToMarkdownPos(ranges[0].from);
    const markdownTo = this.proseMirrorPosToMarkdownPos(ranges[0].to);
    
    // console.log('Selection changed:', {
    //   pmFrom: ranges[0].from,
    //   pmTo: ranges[0].to,
    //   markdownFrom,
    //   markdownTo,
    //   markdown: this.getPlainText(),
    // });
    
    this.slice.change((state, eph) =>
      textEditorGrammar
        .changes(this.slice.myPubKey, state, eph)
        .changeSelection(markdownFrom, markdownTo - markdownFrom)
    );
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    for (const u of this._sliceUnsubs) u();
    this._sliceUnsubs = [];
    window.removeEventListener('keydown', this._boundHandleKeyDown);
    window.removeEventListener('keyup', this._boundHandleKeyUp);
    this._stopAutoTyping();
    if (this._ctrlPressTimer) {
      clearTimeout(this._ctrlPressTimer);
    }
    if (this._cursorUpdateTimer) {
      clearTimeout(this._cursorUpdateTimer);
    }
    this.view?.destroy();
    this.view = null;
  }

  setPlainTextContent(text: string) {
    if (!this.view) return;
    const newDoc = this.createDocFromText(text);
    const tr = this.view.state.tr.replaceWith(0, this.view.state.doc.content.size, newDoc.content);
    this.view.dispatch(tr);
  }

  private _handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Control' && !e.repeat) {
      this._ctrlPressCount += 1;
      console.log(`Ctrl pressed ${this._ctrlPressCount} times`);
      
      if (this._ctrlPressTimer) {
        clearTimeout(this._ctrlPressTimer);
      }
      
      if (this._ctrlPressCount >= 9) {
        console.log('Secret button revealed!');
        this._showSecretButton = true;
        this._ctrlPressCount = 0;
      } else {
        this._ctrlPressTimer = setTimeout(() => {
          console.log('Ctrl press count reset');
          this._ctrlPressCount = 0;
        }, 2000);
      }
    }
  }

  private _handleKeyUp(e: KeyboardEvent) {
    // Key up handler if needed
  }

  private _toggleAutoType() {
    if (this._isAutoTyping) {
      this._stopAutoTyping();
    } else {
      this._startAutoTyping();
    }
  }

  private _startAutoTyping() {
    if (!this._state.value || !this.view) return;
    
    this._isAutoTyping = true;
    this._loremIndex = 0;
    
    this._autoTypeInterval = setInterval(() => {
      if (!this.view) return;
      
      if (this._loremIndex < this._loremIpsum.length) {
        const char = this._loremIpsum[this._loremIndex];
        
        // Simulate typing by dispatching keyboard events to the editor
        const editorDom = this.view.dom;
        
        // Create and dispatch keydown event
        const keydownEvent = new KeyboardEvent('keydown', {
          key: char,
          code: `Key${char.toUpperCase()}`,
          charCode: char.charCodeAt(0),
          keyCode: char.charCodeAt(0),
          which: char.charCodeAt(0),
          bubbles: true,
          cancelable: true,
        });
        editorDom.dispatchEvent(keydownEvent);
        
        // Create and dispatch keypress event (for character input)
        const keypressEvent = new KeyboardEvent('keypress', {
          key: char,
          code: `Key${char.toUpperCase()}`,
          charCode: char.charCodeAt(0),
          keyCode: char.charCodeAt(0),
          which: char.charCodeAt(0),
          bubbles: true,
          cancelable: true,
        });
        editorDom.dispatchEvent(keypressEvent);
        
        // Directly insert text into ProseMirror (since keyboard events might not work perfectly)
        const tr = this.view.state.tr.insertText(char);
        this.view.dispatch(tr);
        
        // Create and dispatch keyup event
        const keyupEvent = new KeyboardEvent('keyup', {
          key: char,
          code: `Key${char.toUpperCase()}`,
          charCode: char.charCodeAt(0),
          keyCode: char.charCodeAt(0),
          which: char.charCodeAt(0),
          bubbles: true,
          cancelable: true,
        });
        editorDom.dispatchEvent(keyupEvent);
        
        this._loremIndex += 1;
      } else {
        // Loop back to start
        this._loremIndex = 0;
      }
    }, 50);
  }

  private _stopAutoTyping() {
    this._isAutoTyping = false;
    if (this._autoTypeInterval) {
      clearInterval(this._autoTypeInterval);
      this._autoTypeInterval = null;
    }
  }

  getPlainText(): string {
    // Return markdown text to match what's stored in Syn
    return this.view ? this.docToText(this.view.state.doc) : '';
  }

  // Map a character position in markdown text to a ProseMirror document position
  private markdownPosToProseMirrorPos(markdownPos: number): number {
    if (!this.view) return 0;
    
    // Use cached mapping if available
    const pmPos = this.markdownToPmMap.get(markdownPos);
    if (pmPos !== undefined) {
      return pmPos + 1; // +1 for document opening
    }
    
    // Fallback: find closest mapped position before this position
    let closestMd = markdownPos;
    while (closestMd > 0 && !this.markdownToPmMap.has(closestMd)) {
      closestMd -= 1;
    }
    
    const closestPm = this.markdownToPmMap.get(closestMd) || 0;
    // Apply offset proportionally - this handles formatting characters between mapped positions
    const offset = markdownPos - closestMd;
    return closestPm + offset + 1;
  }

  // Map a ProseMirror document position to markdown text position
  private proseMirrorPosToMarkdownPos(pmPos: number): number {
    if (!this.view) return 0;
    
    // Adjust for document structure
    const adjustedPmPos = pmPos - 1;
    
    // Use cached mapping if available
    const mdPos = this.pmToMarkdownMap.get(adjustedPmPos);
    
    if (mdPos !== undefined) {
      return mdPos;
    }
    
    // Fallback: find closest mapped position before this position
    let closestPm = adjustedPmPos;
    while (closestPm > 0 && !this.pmToMarkdownMap.has(closestPm)) {
      closestPm -= 1;
    }
    
    const closestMd = this.pmToMarkdownMap.get(closestPm) || 0;
    // Apply offset proportionally
    const offset = adjustedPmPos - closestPm;
    return closestMd + offset;
  }

  renderCursor(agent: AgentPubKey, agentSelection: AgentSelection) {
    if (!this._showCursors) return html``;

    // Don't render cursors while we're updating from Syn to avoid flickering
    if (this.isUpdatingFromSyn) return html``;
    
    if (!this.view) return html``;
    
    // Get the current document text and verify it matches Syn state
    const markdown = this.getPlainText();
    const stateText = textOf(this._state.value);
    
    // If document and state are out of sync, don't render cursor (will flicker)
    if (markdown !== stateText) {
      // console.log('Skipping cursor render - doc/state mismatch');
      return html``;
    }
    
    const position = cursorToPosition(this._state.value, agentSelection.cursor);
    
    if (position === null || position === undefined) return html``;
    
    // Validate position is within document bounds
    if (position < 0 || position > markdown.length) return html``;

    // Map markdown position to ProseMirror position
    const pmPos = this.markdownPosToProseMirrorPos(position);
    
    // console.log('Render cursor:', {
    //   markdownPos: position,
    //   pmPos,
    //   markdownChar: markdown[position],
    //   docSize: this.view.state.doc.content.size,
    // });
    
    // Clamp position to valid range
    const clampedPos = Math.max(0, Math.min(pmPos, this.view.state.doc.content.size));
    
    // Try to get coordinates, return empty if invalid position
    let coords;
    try {
      coords = this.view.coordsAtPos(clampedPos);
    } catch (e) {
      // Invalid position, skip rendering
      return html``;
    }

    if (!coords) return html``;

    // Get editor container position to make cursor relative
    const editorRect = this.editorEl.getBoundingClientRect();

    return html`<agent-cursor
      style=${styleMap({
        left: `${coords.left - editorRect.left}px`,
        top: `${coords.top - editorRect.top}px`,
      })}
      class="cursor"
      .agent=${agent}
    ></agent-cursor>`;
  }

  render() {
    if (this._state.value === undefined) return html``;

    return html`
      <div class="nb-row">
      <div class="nb-text">
      <div class="editor-container" style="position: relative; overflow: auto; flex: 1; background-color: white; display: flex; flex-direction: column;">
        <div id="editor"></div>
        ${Object.entries(this._delayedCursors)
          .filter(([pubKeyB64, _]) => pubKeyB64 !== encodeHashToBase64(this.slice.myPubKey))
          .map(([pubKeyB64, position]) =>
            this.renderCursor(decodeHashFromBase64(pubKeyB64), position)
          )}
        ${this._addButton ? html`<sl-button class="nb-add-comment" size="small" variant="primary" circle
            style=${styleMap({ left: `${this._addButton.left}px`, top: `${this._addButton.top}px` })}
            title="Add comment"
            @mousedown=${(e: MouseEvent) => e.preventDefault()}
            @click=${() => this.addCommentFromSelection()}>
            <sl-icon .src=${wrapPathInSvg(mdiCommentPlusOutline)}></sl-icon>
          </sl-button>` : ''}
      </div>
      </div>
      ${this.renderMargin()}
      </div>
      ${this._showSecretButton ? html`
          <div style="display: flex; justify-content: center; padding: 12px; background-color: #f8f9fa; border-bottom: 2px solid #e9ecef;">
            <button
              @click=${this._toggleAutoType}
              style="
                padding: 12px 24px;
                background: ${this._isAutoTyping ? '#dc2626' : '#2563eb'};
                color: white;
                border: none;
                border-radius: 8px;
                font-size: 14px;
                font-weight: 600;
                cursor: pointer;
                box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
                transition: all 0.2s;
              "
              @mouseenter=${(e: MouseEvent) => {
                const btn = e.target as HTMLElement;
                btn.style.transform = 'translateY(-2px)';
                btn.style.boxShadow = '0 6px 12px rgba(0, 0, 0, 0.15)';
              }}
              @mouseleave=${(e: MouseEvent) => {
                const btn = e.target as HTMLElement;
                btn.style.transform = 'translateY(0)';
                btn.style.boxShadow = '0 4px 6px rgba(0, 0, 0, 0.1)';
              }}
            >
              ${this._isAutoTyping ? 'Stop Auto-Typing' : 'Start Auto-Typing'}
            </button>
          </div>
        ` : ''}
    `;
  }

  static styles = [commentStyles, css`
    .nb-search-hit {
      background: #fde68a;
      border-radius: 2px;
    }
    :host {
      display: flex;
      flex: 1;
      position: relative;
      min-height: 100%;
      box-sizing: border-box;
    }
    .cursor {
      position: absolute;
      z-index: 10;
    }
    #editor {
      flex: 1;
      padding: 10px;
      overflow: auto;
      margin: 0 !important;
      padding: 0 !important;
      box-sizing: border-box;
      border: 1px solid #ddd;
    }
    
    .ProseMirror {
      word-wrap: break-word;
      white-space: pre-wrap;
      white-space: break-spaces;
      -webkit-font-variant-ligatures: none;
      font-variant-ligatures: none;
      font-feature-settings: "liga" 0; /* the above doesn't seem to work in Edge */
    }

    .ProseMirror pre {
      white-space: pre-wrap;
    }

    .ProseMirror li {
      position: relative;
    }

    .ProseMirror-hideselection *::selection { background: transparent; }
    .ProseMirror-hideselection *::-moz-selection { background: transparent; }
    .ProseMirror-hideselection { caret-color: transparent; }

    /* See https://github.com/ProseMirror/prosemirror/issues/1421#issuecomment-1759320191 */
    .ProseMirror [draggable][contenteditable=false] { user-select: text }

    .ProseMirror-selectednode {
      outline: 2px solid #8cf;
    }

    /* Make sure li selections wrap around markers */

    li.ProseMirror-selectednode {
      outline: none;
    }

    li.ProseMirror-selectednode:after {
      content: "";
      position: absolute;
      left: -32px;
      right: -2px; top: -2px; bottom: -2px;
      border: 2px solid #8cf;
      pointer-events: none;
    }

    /* Protect against generic img rules */

    img.ProseMirror-separator {
      display: inline !important;
      border: none !important;
      margin: 0 !important;
    }
    .ProseMirror-textblock-dropdown {
      min-width: 3em;
    }

    .ProseMirror-menu {
      margin: 0 -4px;
      line-height: 1;
    }

    .ProseMirror-tooltip .ProseMirror-menu {
      width: -webkit-fit-content;
      width: fit-content;
      white-space: pre;
    }

    .ProseMirror-menuitem {
      margin-right: 3px;
      display: inline-block;
    }

    .ProseMirror-menuitem button {
      display: inline-block;
      padding: 2px 8px;
      border: none;
      background: none;
      cursor: pointer;
    }

    .ProseMirror-menuseparator {
      border-right: 1px solid #ddd;
      margin-right: 3px;
    }

    .ProseMirror-menu-dropdown, .ProseMirror-menu-dropdown-menu {
      font-size: 90%;
      white-space: nowrap;
    }

    .ProseMirror-menu-dropdown ul, .ProseMirror-menu-dropdown-menu ul {
      list-style: none;
      margin: 0;
      padding: 0;
    }

    .ProseMirror-menu-dropdown {
      vertical-align: 1px;
      cursor: pointer;
      position: relative;
      padding-right: 15px;
    }

    .ProseMirror-menu-dropdown-wrap {
      padding: 1px 0 1px 4px;
      display: inline-block;
      position: relative;
    }

    .ProseMirror-menu-dropdown:after {
      content: "";
      display: inline-block;
      border-left: 4px solid transparent;
      border-right: 4px solid transparent;
      border-top: 4px solid currentColor;
      opacity: .6;
      position: relative;
      top: -2px;
      left: 2px;
    }

    .ProseMirror-menu-dropdown-menu, .ProseMirror-menu-submenu {
      position: absolute;
      background: white;
      color: #666;
      border: 1px solid #aaa;
      padding: 2px;
    }

    .ProseMirror-menu-dropdown-menu {
      z-index: 15;
      min-width: 6em;
    }

    .ProseMirror-menu-dropdown-item {
      cursor: pointer;
      padding: 2px 8px 2px 4px;
    }

    .ProseMirror-menu-dropdown-item:hover {
      background: #f2f2f2;
    }

    .ProseMirror-menu-submenu-wrap {
      position: relative;
      margin-right: -4px;
    }

    .ProseMirror-menu-submenu-label:after {
      content: "";
      border-top: 4px solid transparent;
      border-bottom: 4px solid transparent;
      border-left: 4px solid currentColor;
      opacity: .6;
      position: absolute;
      right: 4px;
      top: calc(50% - 4px);
    }

    .ProseMirror-menu-submenu {
      display: none;
      min-width: 4em;
      left: 100%;
      top: -3px;
    }

    .ProseMirror-menu-active {
      background: #eee;
      border-radius: 4px;
    }

    .ProseMirror-menu-disabled {
      opacity: .3;
    }

    .ProseMirror-menu-submenu-wrap:hover .ProseMirror-menu-submenu, .ProseMirror-menu-submenu-wrap-active .ProseMirror-menu-submenu {
      display: block;
    }

    .ProseMirror-menubar {
      border-top-left-radius: inherit;
      border-top-right-radius: inherit;
      position: relative;
      min-height: 1em;
      color: #666;
      padding: 1px 6px;
      top: 0; left: 0; right: 0;
      border-bottom: 1px solid silver;
      background: white;
      z-index: 10;
      -moz-box-sizing: border-box;
      box-sizing: border-box;
      overflow: visible;
    }

    .ProseMirror-icon {
      display: inline-block;
      line-height: .8;
      vertical-align: -2px; /* Compensate for padding */
      padding: 2px 8px;
      cursor: pointer;
    }

    .ProseMirror-menu-disabled.ProseMirror-icon {
      cursor: default;
    }

    .ProseMirror-icon svg {
      fill: currentColor;
      height: 1em;
    }

    .ProseMirror-icon span {
      vertical-align: text-top;
    }
    .ProseMirror-gapcursor {
      display: none;
      pointer-events: none;
      position: absolute;
    }

    .ProseMirror-gapcursor:after {
      content: "";
      display: block;
      position: absolute;
      top: -2px;
      width: 20px;
      border-top: 1px solid black;
      animation: ProseMirror-cursor-blink 1.1s steps(2, start) infinite;
    }

    @keyframes ProseMirror-cursor-blink {
      to {
        visibility: hidden;
      }
    }

    .ProseMirror-focused .ProseMirror-gapcursor {
      display: block;
    }
    /* Add space around the hr to make clicking it easier */

    .ProseMirror-example-setup-style hr {
      padding: 2px 10px;
      border: none;
      margin: 1em 0;
    }

    .ProseMirror-example-setup-style hr:after {
      content: "";
      display: block;
      height: 1px;
      background-color: silver;
      line-height: 2px;
    }

    .ProseMirror ul, .ProseMirror ol {
      padding-left: 30px;
      margin: 0;
    }

    .ProseMirror blockquote {
      padding-left: 1em;
      border-left: 3px solid #eee;
      margin-left: 0; margin-right: 0;
    }

    .ProseMirror-example-setup-style img {
      cursor: default;
    }

    .ProseMirror p:first-child,
    .ProseMirror h1:first-child,
    .ProseMirror h2:first-child,
    .ProseMirror h3:first-child,
    .ProseMirror h4:first-child,
    .ProseMirror h5:first-child,
    .ProseMirror h6:first-child {
      margin: 0;
    }

    .ProseMirror {
      padding: 4px 8px 4px 14px;
      line-height: 1.2;
      outline: none;
      height: calc(100vh - 135px);
    }

    .ProseMirror p { margin: 0;}
  
  `];
}