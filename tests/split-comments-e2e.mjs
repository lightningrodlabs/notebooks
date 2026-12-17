#!/usr/bin/env node
/**
 * End-to-end test of comments in the split view (editor beside preview), on
 * the real stack (see harness.mjs), with real mouse drags. Every section of the
 * note repeats the same words, so a comment on the wrong section shows.
 *
 *   1. A drag in the editor selects the dragged words, also after the comment
 *      margin opens or the divider moves (both wrap the text again).
 *   2. The comment lands on those words, and the preview highlights the same
 *      words in the same section.
 *   3. A drag in the preview does not leave "+ Comment" on an older editor
 *      selection.
 *   4. When the margin opens, the commented words stay in place and the card is
 *      in view, in both editors.
 *   5. A rich text note has one scroll bar, and its menu bar stays in view.
 *   6. Tables in the preview have borders and a shaded header.
 *
 * Usage:  nix develop --command node tests/split-comments-e2e.mjs
 * Env:    HEADFUL=1 KEEP=1 SHOTS=<dir for screenshots>
 */
import { writeFileSync } from 'node:fs';
import { delay, waitUntil } from './cdp.mjs';
import { installCleanup, cleanup, startStack } from './harness.mjs';

const KEEP = !!process.env.KEEP;
installCleanup(KEEP);

const failures = [];
function check(cond, what) {
  console.log(`   ${cond ? 'ok  ' : 'FAIL'} ${what}`);
  if (!cond) failures.push(what);
}

async function shot(page, name) {
  if (!process.env.SHOTS) return;
  const { result } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${process.env.SHOTS}/${name}.png`, Buffer.from(result.data, 'base64'));
}

const WORDS = 'The team will review the budget and the schedule before the meeting, and then the team will send the notes to everyone who asked for them.';
const BODY = `# Plan\n\n${Array.from({ length: 8 }, (_, i) =>
  `## Section ${i}\n\n${WORDS} Marker${i} ends here.\n\n- **Owner**: to be decided\n- Status: open item${i}\n`).join('\n')}
| Family | Size |
|---|--:|
| Lattice | 1,312 |
| Hash | 32 |
`;

/** The same without the table, for the rich text editor. */
const RICH_BODY = BODY.slice(0, BODY.indexOf('| Family')).replace('# Plan', '# Rich');

const SETUP = `
window.__md = () => window.__dq(el => el.tagName === 'SYN-MD-EDITOR');
window.__preview = () => window.__dq(el => el.classList && el.classList.contains('preview') && el.classList.contains('markd'));
/** A DOM Range over the nth occurrence of needle, within one text node, below root. */
window.__find = (root, needle, nth = 0) => {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n;
  while ((n = w.nextNode())) for (let i = n.data.indexOf(needle); i !== -1; i = n.data.indexOf(needle, i + 1))
    if (nth-- === 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + needle.length); return r; }
  return null; };
window.__root = where => where === 'rich' ? window.__dq(el => el.classList && el.classList.contains('ProseMirror')) : where === 'preview' ? window.__preview() : window.__cm().shadowRoot.querySelector('.CodeMirror-code');
window.__pane = el => { for (let e = el; e; e = e.assignedSlot || e.parentElement || e.getRootNode().host)
  if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight) return e; return document.scrollingElement; };
window.__drag = (where, needle, nth, at) => { const r = window.__find(window.__root(where), needle, nth); if (!r) return null;
  // Scroll only the pane, as a person would: scrollIntoView also moves containers that have no scrollbar.
  const pane = window.__pane(r.startContainer.parentElement); const p = pane.getBoundingClientRect();
  pane.scrollTop += r.getBoundingClientRect().top - (p.top + p.height * at);
  const b = [...r.getClientRects()]; const a = b[0], z = b[b.length - 1];
  return JSON.stringify({ x1: a.left + 1, y1: a.top + a.height / 2, x2: z.right - 1, y2: z.top + z.height / 2 }); };
window.__sel = () => window.__cm().editor.getSelection();
window.__button = () => window.__dq(el => el.classList && el.classList.contains('nb-add-comment'));
window.__center = el => { const b = el.getBoundingClientRect(); return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2 }); };
/** Text painted in the preview, each with the number of the section it is in. */
window.__painted = () => { const h = CSS.highlights.get('nb-comment'); return JSON.stringify(h ? [...h].map(r => {
  const before = document.createRange(); before.setStart(window.__preview(), 0); before.setEnd(r.startContainer, r.startOffset);
  return (before.toString().match(/Section \\d/g) || []).length - 1 + ':' + r.toString(); }) : []); };
/** The section and quote of the saved comment with this text, or null. */
window.__saved = text => { const c = window.__md().comments.view.find(c => c.text === text); if (!c || !c.range) return null;
  const before = window.__cm().editor.getValue().slice(0, c.range.start);
  return (before.match(/Section \\d/g) || []).length - 1 + ':' + c.quote; };
window.__split = () => [...window.__dq(el => el.tagName === 'MARKDOWN-NOTE').shadowRoot.querySelectorAll('sl-split-panel')].find(x => x.style.getPropertyValue('--divider-width') === '8px');
/** Vertical distance from the button to the end of the selected words, as drawn. */
window.__buttonGap = (needle, nth) => { const b = window.__button(); if (!b) return null;
  return Math.abs(b.getBoundingClientRect().top - window.__find(window.__root('editor'), needle, nth).getBoundingClientRect().top); };
true`;

const json = async (page, js) => JSON.parse((await page.eval(js)) ?? 'null');

async function drag(page, where, needle, nth, at = 0.5) {
  const p = await json(page, `window.__drag(${JSON.stringify(where)}, ${JSON.stringify(needle)}, ${nth}, ${at})`);
  if (!p) throw new Error(`"${needle}" #${nth} is not in the ${where}`);
  const mouse = (type, x, y, buttons) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x1, y: p.y1 });
  await mouse('mousePressed', p.x1, p.y1, 1);
  await mouse('mouseMoved', (p.x1 + p.x2) / 2, (p.y1 + p.y2) / 2, 1);
  await mouse('mouseMoved', p.x2, p.y2, 1);
  await mouse('mouseReleased', p.x2, p.y2, 0);
  await drawn(page);
}

async function pressAdd(page) {
  if (!(await waitUntil(() => page.eval('!!window.__button()'), 5000, 100, '+ button'))) return false;
  // A change of width can move it out of view.
  await page.eval(`(() => { const b = window.__button(); const pane = window.__pane(b); const p = pane.getBoundingClientRect();
    pane.scrollTop += b.getBoundingClientRect().top - (p.top + p.height / 2); return true; })()`);
  await drawn(page);
  const c = await json(page, 'window.__center(window.__button())');
  await page.click(c.x, c.y);
  return true;
}

/** Drags over the words with the pane scrolled so that they are at `at` (0 top, 1 bottom) of it. */
async function dragAt(page, needle, nth, at, where = 'editor') {
  await drag(page, where, 'Marker', 0); // a press on selected text would drag that text
  await drag(page, where, needle, nth, at);
}

/** Opens the margin with `open` and checks that the words stay in place and the active card is in view. */
async function checkMarginOpens(page, needle, nth, open, how, where = 'editor') {
  const top = () => page.eval(`window.__find(window.__root('${where}'), ${JSON.stringify(needle)}, ${nth}).getBoundingClientRect().top`);
  check(!(await page.eval(`!!window.__dq(el => el.tagName === 'COMMENT-MARGIN')`)), `${how}: the margin starts closed`);
  const before = await top();
  await open();
  const card = () => json(page, `(() => { const m = window.__dq(el => el.tagName === 'COMMENT-MARGIN'); const c = m && m.shadowRoot.querySelector('.card.active'); if (!c) return 'null';
    const b = c.getBoundingClientRect(), p = window.__pane(m).getBoundingClientRect(), h = m.shadowRoot.querySelector('.header').getBoundingClientRect();
    return JSON.stringify({ top: Math.round(b.top), bottom: Math.round(b.bottom), from: Math.round(h.bottom), to: Math.round(p.bottom) }); })()`);
  // The card moves to its place with a transition: wait until two frames agree.
  let last = '';
  await waitUntil(async () => { const now = JSON.stringify([await card(), await top()]); const same = now === last && !now.startsWith('[null'); last = now; return same; }, 5000, 150, 'card at rest');
  const c = await card();
  const moved = Math.round((await top()) - before);
  check(!!c && c.top >= c.from && c.bottom <= c.to, `${how}: the card is in view (${JSON.stringify(c)})`);
  return moved;
}

const cardFocus = async page => {
  const focused = await waitUntil(() => page.eval(`(() => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return !!a && a.tagName === 'TEXTAREA' && a.getRootNode().host.tagName === 'MENTION-BOX'; })()`), 5000, 100, 'card focus');
  if (!focused) throw new Error('the new card did not take focus');
};

/** Waits until a changed layout is drawn. */
const drawn = page => page.eval(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);

/** Types the comment into the focused new card and saves it with Enter. */
async function save(page, text) {
  await cardFocus(page);
  for (const ch of text) await page.typeChar(ch);
  await page.typeChar('\n');
  await waitUntil(() => page.eval(`window.__md().comments.view.some(c => c.text === ${JSON.stringify(text)})`), 5000, 100, 'saved comment');
}

/** Drags over the words in section `nth` of the editor, comments on them, and checks where the comment is. */
async function commentByDrag(page, needle, nth, text) {
  await drag(page, 'editor', needle, nth);
  const sel = await page.eval('window.__sel()');
  check(sel === needle, `dragging over "${needle}" in section ${nth} selects it (${JSON.stringify(sel.slice(0, 40))})`);
  await commentOnSelection(page, needle, nth, text);
}

async function commentOnSelection(page, needle, nth, text) {
  if (!(await pressAdd(page))) return check(false, `"+ Comment" shows for "${needle}"`);
  await save(page, text);
  const want = `${nth}:${needle}`;
  const got = await page.eval(`window.__saved(${JSON.stringify(text)})`);
  check(got === want, `the comment is on "${needle}" in section ${nth} (${JSON.stringify((got ?? 'none').slice(0, 40))})`);
  const inPreview = () => json(page, 'window.__painted()');
  const painted = await waitUntil(async () => (await inPreview()).includes(want), 2000, 100);
  check(painted, `the preview highlights "${needle}" in section ${nth} (${JSON.stringify(await inPreview()).slice(0, 200)})`);
  await shot(page, text);
}

/** Opens the note with this title from the list. */
async function openByTitle(page, title) {
  const row = `window.__dqAll(el => el.classList && el.classList.contains('note-row')).find(el => el.innerText.includes('${title}'))`;
  if (!(await waitUntil(() => page.eval(`!!${row}`), 60000, 300, `${title} in the list`))) throw new Error(`no note ${title}`);
  await page.eval(`${row}.querySelector('.note-title').click()`);
}

async function main() {
  console.log('=== notebooks split view comments e2e ===');
  const [A] = await startStack(['A'], { headful: !!process.env.HEADFUL });
  await A.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await A.eval(SETUP);
  await A.eval(`(async () => { const a = window.__app();
    const author = 'u' + btoa(String.fromCharCode(...a._synStore.client.client.myPubKey)).replace(/\\+/g, '-').replace(/\\//g, '_');
    await a.importNotebooks(JSON.stringify({ version: '1', notes: [{
      meta: { title: 'Plan', author, timestamp: 0, attachedToHrl: undefined, editorType: 'markdown' },
      workspaces: [{ name: 'main', note: ${JSON.stringify(BODY)}, tags: [] }] }, {
      meta: { title: 'Rich', author, timestamp: 0, attachedToHrl: undefined, editorType: 'richtext' },
      workspaces: [{ name: 'main', note: ${JSON.stringify(RICH_BODY)}, tags: [] }] }] })); return true; })()`);
  await openByTitle(A, 'Plan');
  if (!(await waitUntil(() => A.eval(`!!window.__cm() && (window.__text() || '').includes('Section 7')`), 60000, 300, 'editor'))) throw new Error('no editor');
  await delay(1500);
  await shot(A, '0-open');

  console.log('4a. the margin opens beside the commented words');
  const start = async () => { const c = await json(A, 'window.__center(window.__button())'); await A.click(c.x, c.y); await cardFocus(A); };
  const still = moved => check(Math.abs(moved) <= 2, `the commented words stay in place (moved ${moved}px)`);
  await dragAt(A, 'notes', 6, 0.5);
  still(await checkMarginOpens(A, 'notes', 6, start, 'new comment'));
  await shot(A, 'margin-open');
  await dragAt(A, 'budget', 5, 0.95); // near the bottom, where the card does not fit beside them
  await checkMarginOpens(A, 'budget', 5, start, 'new comment at the bottom');
  await dragAt(A, 'Owner', 5, 0.5);
  await start();
  await save(A, 'c0');
  await A.eval(`window.__dq(e => e.classList && e.classList.contains('nb-comments-toggle')).click()`);
  await drawn(A);
  await drag(A, 'editor', 'Marker', 0);
  const p = await json(A, `window.__drag('editor', 'Owner', 5, 0.5)`);
  still(await checkMarginOpens(A, 'Owner', 5, () => A.click((p.x1 + p.x2) / 2, p.y1), 'click on commented text'));
  await A.eval(`window.__dq(e => e.classList && e.classList.contains('nb-comments-toggle')).click()`);
  await drawn(A);

  // CodeMirror measures again at its next update, so only the first drag after a change of width can go wrong.
  console.log('5. the first drag after the margin opens or closes');
  const toggleMargin = async () => {
    await A.eval(`window.__dq(e => e.classList && e.classList.contains('nb-comments-toggle')).click()`);
    await drawn(A);
  };
  await drag(A, 'editor', 'budget', 3);
  await pressAdd(A); // opens the margin; this comment is not saved
  await cardFocus(A);
  await commentByDrag(A, 'schedule', 5, 'c1');
  await toggleMargin();
  await commentByDrag(A, 'budget', 3, 'c2');
  await toggleMargin();
  await drag(A, 'editor', 'meeting', 0); // a press on selected text would drag that text
  await drag(A, 'editor', 'budget', 3); // a press on commented text opens the margin
  const commented = await A.eval('window.__sel()');
  check(commented === 'budget', `dragging over commented text selects it (${JSON.stringify(commented.slice(0, 40))})`);
  check(await A.eval(`!!window.__dq(el => el.tagName === 'COMMENT-MARGIN')`), 'the margin is open after the release');
  await commentByDrag(A, 'notes', 6, 'c7');

  console.log('6. words beside markdown syntax');
  await commentByDrag(A, 'Owner', 6, 'c3');
  await commentByDrag(A, 'to be decided', 1, 'c4');

  console.log('7. the first drag after the divider moves, and a move while words are selected');
  await A.eval('window.__split().position = 30');
  await drawn(A);
  await commentByDrag(A, 'schedule', 4, 'c8');
  await drag(A, 'editor', 'everyone', 4);
  await A.eval('window.__split().position = 65');
  await drawn(A);
  const gap = await A.eval(`window.__buttonGap('everyone', 4)`);
  check(gap !== null && gap < 50, `"+ Comment" stays beside the selected words (${gap}px)`);
  await commentOnSelection(A, 'everyone', 4, 'c5');
  await commentByDrag(A, 'meeting', 2, 'c6');

  console.log('8. highlight in the preview while the editor has a selection');
  await drag(A, 'editor', 'budget', 1);
  check(await waitUntil(() => A.eval('!!window.__button()'), 5000, 100), '"+ Comment" shows for the editor selection');
  await drag(A, 'preview', 'meeting', 0);
  check((await A.eval('getSelection().toString()')) === 'meeting', 'the drag selects the words in the preview');
  check(!(await A.eval('!!window.__button()')), '"+ Comment" is not left on the older editor selection');
  // A press on selected text drags that text, so select other words in between.
  await drag(A, 'editor', 'schedule', 0);
  await drag(A, 'editor', 'budget', 1);
  check(await waitUntil(() => A.eval('!!window.__button()'), 5000, 100), 'selecting in the editor again brings "+ Comment" back');

  console.log('9. tables in the preview');
  const table = await json(A, `(() => { const p = window.__preview(); const look = sel => { const s = getComputedStyle(p.querySelector(sel));
    return { border: s.borderTopWidth + ' ' + s.borderTopStyle, bg: s.backgroundColor, align: s.textAlign }; };
    p.querySelector('table').scrollIntoView({ block: 'center' });
    return JSON.stringify({ th: look('th'), td: look('td'), right: look('td:last-child') }); })()`);
  check(table.th.border === '1px solid' && table.td.border === '1px solid', `cells have borders (${table.td.border})`);
  check(table.th.bg !== table.td.bg, `the header has its own shade (${table.th.bg})`);
  check(table.th.align === 'left' && table.right.align === 'right', 'a column keeps its own alignment');
  await shot(A, 'table');

  console.log('10. the margin opens beside the commented words in a rich text note');
  await A.eval(`window.__app().view = { type: 'main' }`);
  await openByTitle(A, 'Rich');
  if (!(await waitUntil(() => A.eval(`(window.__root('rich')?.textContent ?? '').includes('Section 7')`), 60000, 300, 'rich text editor'))) throw new Error('no rich text editor');
  await delay(1000);
  // This editor is as wide as the window: make that narrow, so that the margin wraps the text again.
  await A.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
  await drawn(A);
  const bars = () => json(A, `JSON.stringify(window.__dqAll(e => e.clientHeight > 0 && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight).map(e => e.tagName + '.' + e.className + ' ' + e.scrollHeight + '/' + e.clientHeight))`);
  const long = await bars();
  check(long.length === 1, `a long rich text note has one scroll bar (${long.join(', ')})`);
  await dragAt(A, 'notes', 6, 0.5, 'rich');
  check(await waitUntil(() => A.eval('!!window.__button()'), 5000, 100), '"+ Comment" shows in the rich text editor');
  still(await checkMarginOpens(A, 'notes', 6, start, 'new comment in rich text', 'rich'));
  await shot(A, 'rich');
  const open = await bars();
  check(open.length === 1, `it has one scroll bar with the margin open (${open.join(', ')})`);

  console.log('11. the menu bar stays above the text, and the caret stays below it');
  const word = await json(A, `window.__drag('rich', 'Owner', 5, 0.4)`);
  await A.click(word.x1, word.y1);
  for (let i = 0; i < 25; i += 1) for (const type of ['rawKeyDown', 'keyUp'])
    await A.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 38, key: 'ArrowUp', code: 'ArrowUp' });
  await drawn(A);
  const bar = await json(A, `(() => { const ed = window.__dq(e => e.tagName === 'SYN-PM-EDITOR'); const m = ed.shadowRoot.querySelector('.ProseMirror-menubar').getBoundingClientRect();
    const p = window.__pane(ed).getBoundingClientRect(); const c = ed.view.coordsAtPos(ed.view.state.selection.head);
    return JSON.stringify({ pane: Math.round(p.top), top: Math.round(m.top), bottom: Math.round(m.bottom), caret: Math.round(c.top), scrolled: window.__pane(ed).scrollTop }); })()`);
  check(bar.scrolled > 0 && Math.abs(bar.top - bar.pane) <= 2, `the menu bar is at the top of the scrolled pane (${JSON.stringify(bar)})`);
  check(bar.caret >= bar.bottom, 'the caret is not behind the menu bar');
  // A window taller than the note stands in for a short note.
  await A.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 3000, deviceScaleFactor: 1, mobile: false });
  await drawn(A);
  const short = await bars();
  check(short.length === 0, `a note that fits has no scroll bar (${short.join(', ')})`);
  const fills = await A.eval(`(() => { const ed = window.__dq(e => e.tagName === 'SYN-PM-EDITOR'); return Math.round(ed.getBoundingClientRect().bottom - window.__root('rich').getBoundingClientRect().bottom); })()`);
  check(fills <= 2, `the editor fills the pane (${fills}px left)`);

  check(A.errors.length === 0, `no page errors (${A.errors.join('; ')})`);

  console.log(failures.length ? `\nFAILED: ${failures.length}\n - ${failures.join('\n - ')}` : '\nALL PASSED');
  if (!KEEP) cleanup();
  process.exit(failures.length ? 1 : 0);
}

main().catch(e => { console.error(e); if (!KEEP) cleanup(); process.exit(1); });
