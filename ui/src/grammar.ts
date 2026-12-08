import { AgentPubKey, encodeHashToBase64 } from '@holochain/client';
import * as Automerge from '@automerge/automerge';
import { Comment, markName } from './comments/types';
import { tagKey } from './tags';
import {
  SuggestEdit, plainInsert, suggestDelete, suggestInsert, suggestReplace,
  acceptSuggestion, rejectSuggestion, dismissSuggestion,
} from './suggestions/ops';
import { suggestMarkName } from './suggestions/types';

/** A participant's selection: an Automerge cursor into `body` plus the selection length. */
export interface AgentSelection {
  cursor: Automerge.Cursor;
  characterCount: number;
}

export type TextEditorState = {
  /** The markdown, as an Automerge Text. */
  body?: string;
  /** Comment records keyed by id; each one's range is the mark `comment:<id>` on `body`. */
  comments?: Record<string, Comment>;
  /** The note's tags; see tags.ts. */
  tags?: string[];
};

export interface AddCommentInput {
  id: string;
  from: number;
  to: number;
  text?: string;
  created?: number;
}
export interface AddReplyInput {
  id: string;
  text: string;
  created?: number;
  mentions?: string[];
}
export type TextEditorEphemeralState = { [agentB64: string]: AgentSelection };

const BODY = ['body'];

function ensureComments(state: TextEditorState): Record<string, Comment> {
  if (!state.comments) state.comments = {};
  return state.comments;
}

export const textEditorGrammar = {
  initialState(): TextEditorState {
    return { body: '' };
  },
  changes(myPubKey: AgentPubKey, state: TextEditorState, cursors: TextEditorEphemeralState) {
    const me = encodeHashToBase64(myPubKey);
    if (typeof state.body !== 'string') state.body = '';
    const len = () => state.body!.length;
    const setCursor = (index: number, characterCount: number) => {
      cursors[me] = { cursor: Automerge.getCursor(state as any, BODY, index), characterCount };
    };

    return {
      insert(from: number, text: string) {
        const safeFrom = Math.max(0, Math.min(from, len()));
        plainInsert(state, safeFrom, text);
        setCursor(safeFrom + text.length, 0);
      },
      delete(position: number, characterCount: number) {
        const safePosition = Math.max(0, Math.min(position, len()));
        const safeCount = Math.max(0, Math.min(characterCount, len() - safePosition));
        if (safeCount > 0) Automerge.splice(state as any, BODY, safePosition, safeCount);
        setCursor(safePosition, 0);
      },
      /** Suggesting mode. Each moves my cursor to the edit's caretEnd. */
      suggestInsert(from: number, text: string, id?: string): SuggestEdit {
        const edit = suggestInsert(state, me, from, text, id);
        setCursor(edit.caretEnd, 0);
        return edit;
      },
      suggestDelete(from: number, count: number, id?: string): SuggestEdit {
        const edit = suggestDelete(state, me, from, count, id);
        setCursor(edit.caretEnd, 0);
        return edit;
      },
      suggestReplace(from: number, count: number, text: string): SuggestEdit {
        const edit = suggestReplace(state, me, from, count, text);
        setCursor(edit.caretEnd, 0);
        return edit;
      },
      acceptSuggestion(id: string) {
        acceptSuggestion(state, id);
      },
      rejectSuggestion(id: string) {
        rejectSuggestion(state, id);
      },
      dismissSuggestion(id: string) {
        dismissSuggestion(state, id);
      },
      changeSelection(from: number, characterCount: number) {
        const safeFrom = Math.max(0, Math.min(from, len()));
        setCursor(safeFrom, characterCount);
      },

      /** Add a tag unless the note has it already, in any case. */
      addTag(tag: string) {
        const t = tag.trim();
        if (!t) return;
        if (!Array.isArray(state.tags)) state.tags = [];
        if (!state.tags.some(x => tagKey(x) === tagKey(t))) state.tags.push(t);
      },
      /** Remove a tag, matched without regard to case. */
      removeTag(tag: string) {
        if (!Array.isArray(state.tags)) return;
        for (let i = state.tags.length - 1; i >= 0; i -= 1) {
          if (tagKey(state.tags[i]) === tagKey(tag)) state.tags.splice(i, 1);
        }
      },

      addComment(input: AddCommentInput) {
        const comments = ensureComments(state);
        const from = Math.max(0, Math.min(input.from, len()));
        const to = Math.max(from, Math.min(input.to, len()));
        Automerge.mark(state as any, BODY, { start: from, end: to, expand: 'none' }, markName(input.id), true);
        comments[input.id] = {
          id: input.id,
          author: me,
          created: input.created ?? Date.now(),
          text: input.text ?? '',
          quote: state.body!.slice(from, to),
          resolved: false,
          replies: [],
        };
      },
      setCommentText(id: string, text: string, mentions?: string[]) {
        const c = state.comments?.[id];
        if (!c) return;
        c.text = text;
        if (mentions) c.mentions = mentions;
      },
      /** `agent` null unassigns. */
      setAssignee(id: string, agent: string | null, at?: number) {
        const c = state.comments?.[id];
        if (!c) return;
        if (agent === null) {
          if (c.assignee) delete c.assignee;
        } else {
          c.assignee = { agent, by: me, at: at ?? Date.now() };
        }
      },
      setResolved(id: string, resolved: boolean) {
        const c = state.comments?.[id];
        if (c) c.resolved = resolved;
      },
      /** Also removes a suggestion's `suggest:` marks. */
      deleteComment(id: string) {
        const names = [markName(id), suggestMarkName(id)];
        for (const m of Automerge.marks(state as any, BODY)) {
          if (names.includes(m.name)) {
            Automerge.unmark(state as any, BODY, { start: m.start, end: m.end, expand: 'none' }, m.name);
          }
        }
        if (state.comments && id in state.comments) delete state.comments[id];
      },
      addReply(id: string, reply: AddReplyInput) {
        const c = state.comments?.[id];
        if (!c) return;
        c.replies.push({
          id: reply.id,
          author: me,
          created: reply.created ?? Date.now(),
          text: reply.text,
          ...(reply.mentions && reply.mentions.length > 0 ? { mentions: reply.mentions } : {}),
        });
      },
      setReplyText(id: string, replyId: string, text: string, mentions?: string[]) {
        const r = state.comments?.[id]?.replies.find(x => x.id === replyId);
        if (!r) return;
        r.text = text;
        if (mentions) r.mentions = mentions;
      },
      deleteReply(id: string, replyId: string) {
        const c = state.comments?.[id];
        if (!c) return;
        const i = c.replies.findIndex(x => x.id === replyId);
        if (i >= 0) c.replies.splice(i, 1);
      },
    };
  },
};
