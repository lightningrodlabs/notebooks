#!/usr/bin/env node
/**
 * End-to-end test of the Settings and About dialogs on the real stack
 * (see harness.mjs).
 *
 *   1. Preferences are saved and applied: the open view of a note, the
 *      type for a new note, the list order and "show archived".
 *   2. "Rebuild the note index" derives every note again.
 *   3. The About dialog shows the icon and the current year.
 *
 * Usage:  nix develop --command node tests/settings-e2e.mjs
 * Env:    HEADFUL=1 KEEP=1 SHOTS=<dir for screenshots>
 */
import { writeFileSync } from 'node:fs';
import { delay, waitUntil } from './cdp.mjs';
import { installCleanup, cleanup, startStack, bootPage } from './harness.mjs';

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

const SETUP = `
window.__idx = () => window.__app()._noteIndex;
window.__sr = () => window.__app().shadowRoot;
window.__prefs = () => JSON.parse(localStorage.getItem('nb-preferences') || '{}');
window.__pick = (group, value) => { group.value = value; group.dispatchEvent(new CustomEvent('sl-change', { bubbles: true })); };
window.__titles = () => window.__dqAll(el => el.classList && el.classList.contains('note-row')).map(r => r.querySelector('.note-title').innerText.trim());
true`;

async function main() {
  console.log('=== notebooks settings e2e ===');
  const [A] = await startStack(['A'], { headful: !!process.env.HEADFUL });
  await A.eval(SETUP);
  const uiPort = Number(new URL(await A.eval('location.href')).port);

  console.log('5. A makes three notes');
  await A.eval(`(async () => { const a = window.__app();
    const author = 'u' + btoa(String.fromCharCode(...a._synStore.client.client.myPubKey)).replace(/\\+/g, '-').replace(/\\//g, '_');
    const notes = ['Banana', 'Apple', 'Cherry'].map(title => ({
      meta: { title, author, timestamp: 0, attachedToHrl: undefined, editorType: 'markdown' },
      workspaces: [{ name: 'main', note: '# ' + title + '\\n\\nbody', tags: [] }] }));
    await a.importNotebooks(JSON.stringify({ version: '1', notes })); return true; })()`);
  check(await waitUntil(() => A.eval(`window.__titles().length === 3 && window.__idx().status.phase === 'idle'`), 60000, 300, 'rows'), 'the list shows the notes');

  console.log('6. the Settings dialog');
  await A.eval(`window.__sr().getElementById('settings').show()`);
  await delay(600);
  await shot(A, 'settings');
  const groups = await A.eval(`[...window.__sr().querySelectorAll('#settings sl-radio-group')].map(g => g.value).join()`);
  check(groups === 'both,markdown', `the controls show the defaults (${groups})`);
  await A.eval(`(() => { const [view, type] = window.__sr().querySelectorAll('#settings sl-radio-group');
    window.__pick(view, 'view'); window.__pick(type, 'richtext'); return true; })()`);
  const saved = await A.eval('JSON.stringify(window.__prefs())').then(JSON.parse);
  check(saved.openView === 'view' && saved.newNoteType === 'richtext', 'the choices are saved');

  console.log('7. rebuild the note index');
  const before = await A.eval('window.__idx().derivedCount');
  await A.eval(`[...window.__sr().querySelectorAll('#settings sl-button')].find(b => b.innerText.trim() === 'Rebuild').click()`);
  check(await waitUntil(() => A.eval(`!window.__app().rebuilding && window.__idx().derivedCount === ${before} + 3`), 30000, 200, 'rebuild'), 'every note was derived again');
  check(await A.eval(`window.__titles().length === 3`), 'the list still shows the notes');
  await A.eval(`window.__sr().getElementById('settings').hide()`);

  console.log('8. the list order and "show archived" are remembered');
  await A.eval(`window.__dq(el => el.id === 'title' && el.tagName === 'COLUMN-LABEL').doSelect()`);
  await A.eval(`(() => { const c = window.__dq(el => el.tagName === 'SL-CHECKBOX'); c.checked = true; c.dispatchEvent(new CustomEvent('sl-change')); return true; })()`);
  await delay(300);
  const order = await A.eval(`window.__titles().join()`);
  check(order === 'Apple,Banana,Cherry' || order === 'Cherry,Banana,Apple', `the list is sorted by title (${order})`);

  await bootPage(A, uiPort, 'A');
  await A.eval(SETUP);
  check(await waitUntil(() => A.eval(`window.__titles().join() === '${order}'`), 60000, 300, 'order'), 'after a reload the list has the same order');
  check(await A.eval(`window.__dq(el => el.tagName === 'SL-CHECKBOX').checked`), 'after a reload "show archived" is still on');

  console.log('9. the create dialog and a note follow the preferences');
  await A.eval(`window.__sr().getElementById('new-note-dialog').show()`);
  await delay(500);
  check(await A.eval(`window.__sr().getElementById('note-type').value`) === 'richtext', 'the create dialog starts on Rich Text');
  await A.eval(`window.__sr().getElementById('new-note-dialog').hide()`);
  await A.eval(`window.__dqAll(el => el.classList && el.classList.contains('note-row'))[0].querySelector('.note-title').click()`);
  const VIEW = `(() => { const n = window.__dq(el => el.tagName === 'MARKDOWN-NOTE');
    const p = n && [...n.shadowRoot.querySelectorAll('sl-split-panel')].find(x => x.style.getPropertyValue('--divider-width') === '8px');
    return JSON.stringify({ app: window.__app().view.type, note: !!n, view: n ? n._view : null, position: p ? p.position : null }); })()`;
  const opened = await waitUntil(() => A.eval(VIEW).then(v => JSON.parse(v).position === 0), 30000, 300, 'view');
  check(opened, `a note opens in View (${await A.eval(VIEW)})`);
  await A.eval(`window.__app().view = { type: 'main' }`);

  console.log('10. the About dialog');
  await A.eval(`window.__sr().getElementById('about-dialog').show()`);
  await delay(600);
  await shot(A, 'about');
  const about = await A.eval(`(() => { const d = window.__sr().getElementById('about-dialog'); const img = d.querySelector('img');
    return JSON.stringify({ text: d.innerText, icon: img.complete && img.naturalWidth > 0 }); })()`).then(JSON.parse);
  check(about.icon, 'the icon loaded');
  check(about.text.includes(`2023-${new Date().getFullYear()}`) && !/demonstration/i.test(about.text), 'the text has the current year and no "demonstration"');

  console.log(failures.length ? `\nFAILED: ${failures.length}\n - ${failures.join('\n - ')}` : '\nALL PASSED');
  if (!KEEP) cleanup();
  process.exit(failures.length ? 1 : 0);
}

main().catch(e => { console.error(e); if (!KEEP) cleanup(); process.exit(1); });
