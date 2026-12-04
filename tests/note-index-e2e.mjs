#!/usr/bin/env node
/**
 * End-to-end test of the note index on the real stack (see harness.mjs):
 * real conductors with the `notebooks` batch zome, real dev servers,
 * headless Chrome.
 *
 *   1. A imports a batch of tagged notes; the index lists and derives them
 *      with a handful of batch zome calls and no per-note calls.
 *   2. The list draws them; the tag filter narrows it.
 *   3. A edits one note; only that note is derived again.
 *   4. A reloads; the saved index answers and nothing is derived again.
 *   5. A archives a note; it leaves the list.
 *   6. B, a second agent, gets the notes by gossip and indexes them.
 *
 * Usage:  nix develop --command node tests/note-index-e2e.mjs
 * Env:    HEADFUL=1 KEEP=1 NOTES=60
 */
import { delay, waitUntil } from './cdp.mjs';
import { pages, installCleanup, cleanup, startStack, bootPage, HELPERS } from './harness.mjs';

const HEADFUL = !!process.env.HEADFUL;
const KEEP = !!process.env.KEEP;
const NOTES = Number(process.env.NOTES ?? 60);
installCleanup(KEEP);

const failures = [];
function check(cond, what) {
  console.log(`   ${cond ? 'ok  ' : 'FAIL'} ${what}`);
  if (!cond) failures.push(what);
}

const INDEX = `
window.__idx = () => window.__app()._noteIndex;
window.__indexed = () => window.__idx().all().filter(e => e.doc && e.derived).length;
window.__rows = () => window.__dqAll(el => el.classList && el.classList.contains('note-row')).length;
window.__b64 = bytes => 'u' + btoa(String.fromCharCode(...bytes)).replace(/\\+/g, '-').replace(/\\//g, '_');
window.__unb64 = s => Uint8Array.from(atob(s.slice(1).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
window.__resetCalls = () => { window.__zome.calls = {}; return true; };
true`;

async function main() {
  console.log(`=== notebooks note index e2e (${NOTES} notes) ===`);
  const [A, B] = await startStack(['A', 'B'], { headful: HEADFUL });
  for (const p of pages) await p.eval(INDEX);
  const uiPortA = Number(new URL(await A.eval('location.href')).port);

  console.log('5. A imports tagged notes');
  await A.eval('window.__resetCalls()');
  let t0 = Date.now();
  const made = await A.eval(`(async () => { const a = window.__app();
    const notes = Array.from({ length: ${NOTES} }, (_, i) => ({
      meta: { title: 'Note ' + i, author: '', timestamp: 0, attachedToHrl: undefined, editorType: 'markdown' },
      workspaces: [{ name: 'main', note: '# Note ' + i + '\\n\\nbody of note ' + i + (i === 7 ? ' needle' : ''), tags: [i % 2 ? 'odd' : 'even', 'all'] }],
    }));
    a.importing = true; await a.updateComplete;
    // The export format carries the author as base64; reuse this agent's key.
    const b64 = window.__b64(a._synStore.client.client.myPubKey);
    notes.forEach(n => { n.meta.author = b64; });
    const created = await a.importNotebooks(JSON.stringify({ version: '1', notes }));
    a.importing = false; await a.updateComplete;
    return created.length; })()`);
  check(made === NOTES, `import created ${made}/${NOTES} notes`);
  console.log(`   import took ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  t0 = Date.now();

  const indexed = await waitUntil(() => A.eval(`window.__indexed() === ${NOTES} && window.__idx().status.phase === 'idle'`), 120000 + NOTES * 200, 500, 'A index');
  check(indexed, `A indexed all ${NOTES} notes`);
  console.log(`   indexing took ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const calls = await A.eval('JSON.stringify(window.__zome.calls)').then(JSON.parse);
  console.log('   zome calls during import + index:', JSON.stringify(calls));
  const perNote = ['get_workspaces_for_document', 'get_workspace_tips', 'get_commit', 'get_document', 'get_workspace'];
  check(perNote.every(fn => !calls[fn]), 'no per-note read calls were made');
  check((calls.get_note_states ?? 0) <= Math.ceil(NOTES / 25) + 2, `states came in batches (${calls.get_note_states} calls)`);
  const sample = await A.eval(`JSON.stringify((() => { const e = window.__idx().all().find(x => x.doc.title === 'Note 7');
    return { tags: e.derived.tags, text: e.derived.text, tip: e.tip, ws: !!e.workspaceHash, created: e.doc.created }; })())`).then(JSON.parse);
  check(sample.tags.join() === 'odd,all' && sample.text.includes('needle'), 'an entry holds its tags and text');
  check(sample.tip === null && sample.ws && sample.created > 1.6e12, 'an imported note has a workspace, no tip, and a created time in ms');

  console.log('6. the list and the tag filter');
  check(await waitUntil(() => A.eval(`window.__rows() === ${Math.min(NOTES, 100)}`), 20000, 300, 'rows'), 'the list draws the notes');
  await A.eval(`(() => { window.__app().tagFilter = ['odd']; return true; })()`);
  check(await waitUntil(() => A.eval(`window.__rows() === ${Math.min(Math.floor(NOTES / 2), 100)}`), 20000, 300, 'filtered rows'), 'the tag filter narrows the list');
  await A.eval(`(() => { window.__app().tagFilter = []; return true; })()`);

  console.log('7. A edits one note; only it is derived again');
  const before = await A.eval('window.__idx().derivedCount');
  const hash = await A.eval(`(() => { const e = window.__idx().all().find(x => x.doc.title === 'Note 3'); return e.hash; })()`);
  await A.eval(`(() => { window.__app().view = { type: 'note', noteHash: window.__unb64(${JSON.stringify(hash)}) }; return true; })()`);
  const preview = await waitUntil(() => A.eval(`!!window.__dq(el => el.classList && el.classList.contains('markd')) || !!window.__cm()`), 30000, 100, 'A preview');
  check(preview, 'the note shows its text or editor at once');
  if (!(await waitUntil(() => A.eval(`!!(window.__cm() && window.__cm().editor)`), 90000, 500, 'A editor'))) throw new Error('A: editor never mounted');
  await delay(1500);
  await A.eval(`(() => { const cm = window.__cm(); const doc = cm.editor.getDoc(); cm.editor.focus();
    doc.setCursor({ line: doc.lastLine(), ch: doc.getLine(doc.lastLine()).length }); return true; })()`);
  for (const ch of ' editedmarker') { await A.typeChar(ch); await delay(60); }
  await delay(1000);
  await A.eval(`(() => { window.__app().view = { type: 'main' }; return true; })()`);
  const rederived = await waitUntil(() => A.eval(`(() => { const e = window.__idx().get(${JSON.stringify(hash)});
    return !!(e && e.tip && e.derived && e.derived.text.includes('editedmarker')); })()`), 120000, 1000, 'A re-derive');
  check(rederived, 'the edit reached the index after the session committed');
  await delay(1500);
  const after = await A.eval('window.__idx().derivedCount');
  check(after - before >= 1 && after - before <= 3, `only the edited note was derived again (${after - before} derivations)`);
  check(await A.eval(`!!window.__idx().get(${JSON.stringify(hash)}).modified`), 'the edited note has a modified time');

  console.log('8. A reloads; the saved index answers');
  t0 = Date.now();
  await A.navigate(`http://localhost:${uiPortA}/`);
  await A.eval(HELPERS);
  const listBack = await waitUntil(() => A.eval(`!!window.__dq(el => el.classList && el.classList.contains('note-row'))`), 60000, 50, 'A list after reload');
  check(listBack, `the list shows rows ${((Date.now() - t0) / 1000).toFixed(1)}s after a reload`);
  await bootPage(A, uiPortA, 'agent-A');
  await A.eval(INDEX);
  const reloaded = await waitUntil(() => A.eval(`window.__indexed() === ${NOTES} && window.__idx().status.phase === 'idle'`), 60000, 300, 'A reload');
  check(reloaded, 'the index is complete after a reload');
  const derivedAfterReload = await A.eval('window.__idx().derivedCount');
  check(derivedAfterReload === 0, `nothing was derived again after the reload (${derivedAfterReload})`);

  console.log('9. A archives a note');
  await A.eval(`(async () => { const list = window.__dq(el => el.tagName.toLowerCase() === 'all-notes');
    const row = list.noteRows.find(r => r.title === 'Note 5'); await list.toggleArchived(row); return true; })()`);
  const archived = await waitUntil(() => A.eval(`(() => { const e = window.__idx().all().find(x => x.doc.title === 'Note 5');
    return e.archived && window.__idx().status.phase === 'idle' && window.__rows() === ${Math.min(NOTES - 1, 100)}
      && !window.__dq(el => el.tagName.toLowerCase() === 'all-notes').noteRows.some(r => r.title === 'Note 5'); })()`), 60000, 500, 'archive');
  check(archived, 'the archived note left the list and stays archived after a refresh');

  console.log('10. B indexes the notes it gets by gossip');
  const bSees = await waitUntil(() => B.eval(`window.__idx().all().filter(e => e.doc && e.derived).length >= ${NOTES}`), 300000 + NOTES * 500, 2000, 'B index');
  check(bSees, `B indexed ${await B.eval('window.__indexed()')}/${NOTES} notes`);
  if (bSees) {
    const bText = await B.eval(`(() => { const e = window.__idx().get(${JSON.stringify(hash)}); return e.derived.text; })()`);
    const bEdited = await waitUntil(() => B.eval(`window.__idx().get(${JSON.stringify(hash)}).derived.text.includes('editedmarker')`), 120000, 2000, 'B edit');
    check(bEdited, `B's index follows A's edit (had ${JSON.stringify(bText.slice(-30))})`);
  }

  console.log(failures.length ? `\n${failures.length} FAILURE(S):\n - ${failures.join('\n - ')}` : '\nall checks passed');
  cleanup();
  process.exit(failures.length ? 1 : 0);
}

const timer = setTimeout(() => { console.error('run timed out'); cleanup(); process.exit(2); }, (20 + NOTES / 50) * 60_000);
main().catch(e => { console.error(e); cleanup(); process.exit(1); }).finally(() => clearTimeout(timer));
