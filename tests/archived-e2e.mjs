#!/usr/bin/env node
/**
 * End-to-end test of archived notes on the real stack (see harness.mjs): they
 * open to read only, without joining the note's session or writing anything.
 *
 * Usage:  nix develop --command node tests/archived-e2e.mjs
 * Env:    HEADFUL=1 KEEP=1 SHOTS=<dir for screenshots>
 */
import { writeFileSync } from 'node:fs';
import { waitUntil } from './cdp.mjs';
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

const SETUP = `
window.__cls = c => window.__dq(el => el.classList && el.classList.contains(c));
window.__tag = t => window.__dq(el => el.tagName === t);
window.__row = text => window.__dqAll(el => el.classList && el.classList.contains('note-row')).find(r => r.textContent.includes(text));
window.__read = () => window.__tag('RENDERED-NOTE')?.shadowRoot.querySelector('.markd')?.textContent ?? '';
true`;
/** Zome calls that join a session or write. */
const WRITES = /^(?!get_).*(join|leave|create|commit|update|delete|tag_|remove|send|link)/i;

async function main() {
  console.log('=== notebooks archived notes e2e ===');
  const [A] = await startStack(['A'], { headful: !!process.env.HEADFUL });
  const until = (expr, label, ms = 30000) => waitUntil(() => A.eval(`!!(${expr})`), ms, 100, label);
  const calls = async () => JSON.parse(await A.eval('JSON.stringify(window.__zome.calls)'));
  /** What was called since `before`. */
  const since = async before => Object.entries(await calls()).filter(([fn, n]) => n > (before[fn] ?? 0)).map(([fn]) => fn);
  await A.eval(SETUP);
  // The calls under way, and the text of each failure.
  await A.eval(`(() => { const c = window.__app()._synStore.client.client; const call = c.callZome; window.__busy = 0; window.__failed = [];
    c.callZome = async (req, timeout) => { window.__busy += 1; try { return await call(req, timeout); } catch (e) { window.__failed.push(req.fn_name + ': ' + (e?.message ?? e)); throw e; } finally { window.__busy -= 1; } }; return true; })()`);
  await A.eval(`(async () => { const a = window.__app();
    const author = 'u' + btoa(String.fromCharCode(...a._synStore.client.client.myPubKey)).replace(/\\+/g, '-').replace(/\\//g, '_');
    const note = (title, editorType) => ({ meta: { title, author, timestamp: 0, attachedToHrl: undefined, editorType }, workspaces: [{ name: 'main', note: '# ' + title + '\\n\\nFirst text of ' + title + '.\\n', tags: [] }] });
    await a.importNotebooks(JSON.stringify({ version: '1', notes: [note('Plain', 'markdown'), note('Rich', 'richtext')] })); return true; })()`);
  await until(`window.__row('Plain') && window.__row('Rich')`, 'the list');

  console.log('5. edit a note and leave it');
  let before = await calls();
  await A.eval(`(window.__row('Plain').click(), true)`);
  await until(`window.__text()?.includes('First text')`, 'the editor');
  const joined = (await since(before)).filter(fn => WRITES.test(fn));
  check(joined.length > 0, `a live note joins its session, so the probe works (${joined.join()})`);
  await A.eval(`(window.__cm().editor.replaceRange('Edited. ', { line: 2, ch: 0 }, undefined, '+input'), true)`);
  await A.eval(`window.__tag('MARKDOWN-NOTE')._session.value.value[0].commitChanges().then(() => true)`);
  await A.eval(`(window.__tag('MARKDOWN-NOTE').dispatchEvent(new CustomEvent('close')), true)`);

  console.log('6. archive both');
  await until(`window.__row('Plain') && window.__row('Rich')`, 'the list again');
  // Closing the note leaves its session, which writes too; an archive at the same time can fail.
  await until(`Object.keys(window.__zome.calls).some(fn => /leave/.test(fn)) && window.__busy === 0`, 'the session to be left');
  for (const t of ['Plain', 'Rich']) {
    // Resolves when both writes of the archive are done: two at once can collide on the source chain.
    await A.eval(`(async () => { const l = window.__tag('ALL-NOTES'); await l.toggleArchived(l.noteRows.find(n => n.title.includes('${t}'))); return true; })()`);
    await until(`!window.__row('${t}')`, `${t} to leave the list`);
  }
  const failed = await A.eval(`window.__failed.join(' | ')`);
  check(failed === '', `the archive calls succeed (${failed})`);
  await A.eval(`(() => { const l = window.__tag('ALL-NOTES'); l.shadowRoot.querySelector('sl-checkbox').click(); return true; })()`);
  await until(`window.__row('Plain')?.textContent.includes('Archived') && window.__row('Rich')?.textContent.includes('Archived')`, 'the archived rows');

  console.log('7. read them');
  const read = async (title, text, open) => {
    before = await calls();
    await A.eval(open);
    const shown = await until(`window.__read().includes(${JSON.stringify(text)})`, `${title} to show`);
    check(shown, `${title} shows its last saved text (${(await A.eval('window.__read().trim()')).slice(0, 60).replace(/\n+/g, ' / ')})`);
    check(await A.eval(`!window.__tag('MARKDOWN-NOTE') && !window.__tag('RICHTEXT-NOTE') && !window.__tag('SYN-MD-EDITOR') && !window.__tag('SYN-PM-EDITOR')`), `${title} has no editor`);
    // A live note joins before its text shows (step 5), so a join would be counted by now.
    await until(`window.__busy === 0`, 'the calls to finish');
    const writes = (await since(before)).filter(fn => WRITES.test(fn));
    check(writes.length === 0, `${title} joins no session and writes nothing (${writes.join()})`);
    await shot(A, `archived-${title}`);
    await A.eval(`(window.__cls('archived-bar').querySelector('sl-button').click(), true)`);
    await until(`window.__row('${title}')`, 'the list');
    check(await A.eval(`window.__row('${title}').textContent.includes('Archived')`), `${title} is still archived after`);
  };
  await read('Plain', 'Edited. First text of Plain', `(window.__row('Plain').click(), true)`);
  await read('Rich', 'First text of Rich', `(window.__row('Rich').click(), true)`);
  await read('Plain', 'Edited. First text of Plain', `(() => { const l = window.__tag('ALL-NOTES'); const id = l.noteRows.find(n => n.title.includes('Plain')).hash; l.shadowRoot.querySelector('search-box').dispatchEvent(new CustomEvent('search-pick', { detail: { id, reveal: { query: 'text', offset: 10 } } })); return true; })()`);

  console.log('8. restore');
  await A.eval(`(window.__row('Plain').querySelector('.note-controls sl-button').focus(), true)`);
  for (const type of ['keyDown', 'keyUp']) await A.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
  await until(`window.__row('Plain') && !window.__row('Plain').textContent.includes('Archived')`, 'the restored row');
  check(await A.eval(`window.__app().view.type === 'main'`), 'Enter on Unarchive does not open the note too');
  // One live and one archived row: their buttons must not look alike, and the columns must line up.
  const rows = JSON.parse(await A.eval(`JSON.stringify(['Plain', 'Rich'].map(t => { const r = window.__row(t), b = r.querySelector('.note-controls').firstElementChild, box = b.getBoundingClientRect(), cell = r.querySelector('.note-controls').getBoundingClientRect(); return { tag: b.tagName, name: b.title || b.textContent.trim(), fits: box.left >= cell.left - 1 && box.right <= cell.right + 1, author: r.querySelector('.note-author').getBoundingClientRect().left }; }))`));
  check(rows[0].tag === 'SL-ICON-BUTTON' && rows[0].name === 'Archive' && rows[1].tag === 'SL-BUTTON' && rows[1].name === 'Unarchive', `a live note has the archive icon, an archived one the word Unarchive (${rows.map(x => x.name).join(', ')})`);
  check(rows.every(x => x.fits) && rows[0].author === rows[1].author, 'the buttons fit and the columns line up');
  await shot(A, 'archived-list');
  await A.eval(`(window.__row('Plain').click(), true)`);
  check(await until(`window.__text()?.includes('Edited. First text')`, 'the editor'), 'a restored note opens in its editor');

  check(A.errors.length === 0, `no page errors (${A.errors.join('; ')})`);
  console.log(failures.length ? `\nFAILED: ${failures.length}\n - ${failures.join('\n - ')}` : '\nALL PASSED');
  if (!KEEP) cleanup();
  process.exit(failures.length ? 1 : 0);
}

main().catch(e => { console.error(e); if (!KEEP) cleanup(); process.exit(1); });
