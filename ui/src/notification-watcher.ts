import { NoteIndex } from './note-index';
import { NoteComments, PendingNotification, pendingNotifications } from './comments/notifications';

const SEEN_CAP = 2000;
const DEBOUNCE_MS = 1500;

/**
 * Watches the note index for new mentions of this agent and new assignments
 * to it, and hands them to `deliver` once each. What has been delivered is
 * remembered per agent in localStorage. Nothing is marked seen while there
 * is no deliverer (outside Moss), so events wait until there is.
 *
 * The index holds each note's comments as of its last commit, so a mention
 * made in a note this agent does not have open arrives after the author's
 * session commits and the index next refreshes.
 */
export class NotificationWatcher {
  private unsubscribe: (() => void) | undefined;

  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private index: NoteIndex,
    private me: string,
    private deliver: () => ((items: PendingNotification[]) => Promise<void> | void) | undefined,
    /** Off: events are marked seen and not delivered, so turning it on later does not replay them. */
    private enabled: () => boolean = () => true
  ) {}

  private seenKey() {
    return `nb-notified:${this.me}`;
  }

  private loadSeen(): Set<string> {
    try {
      return new Set(JSON.parse(localStorage.getItem(this.seenKey()) ?? '[]'));
    } catch (e) {
      return new Set();
    }
  }

  private saveSeen(seen: Set<string>) {
    try {
      localStorage.setItem(this.seenKey(), JSON.stringify([...seen].slice(-SEEN_CAP)));
    } catch (e) {
      // storage unavailable: events may be reported again next session
    }
  }

  start() {
    this.unsubscribe?.();
    this.unsubscribe = this.index.subscribe(changed => {
      if (changed.size > 0) this.schedule();
    });
    this.schedule();
  }

  /** Re-check now, e.g. after a deliverer became available. */
  schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.check(), DEBOUNCE_MS);
  }

  private async check() {
    const deliver = this.deliver();
    if (!deliver) return;
    const seen = this.loadSeen();
    const notes: NoteComments[] = this.index
      .all()
      .filter(e => e.derived && e.derived.comments.length > 0)
      .map(e => ({ noteHash: e.hash, title: e.doc?.title ?? '', comments: e.derived!.comments }));
    const pending = pendingNotifications(notes, this.me, seen);
    if (pending.length === 0) return;
    for (const p of pending) seen.add(p.key);
    this.saveSeen(seen);
    if (!this.enabled()) return;
    try {
      await deliver(pending);
    } catch (e) {
      console.error('notebooks: could not deliver notifications', e);
    }
  }

  stop() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.timer) clearTimeout(this.timer);
  }
}
