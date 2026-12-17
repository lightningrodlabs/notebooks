#!/usr/bin/env node
/**
 * End-to-end test of the Moss theme on the real stack (see harness.mjs). The
 * page gets the hints that Moss sends, with the colors of the "dusk" (dark) and
 * "sand" (light) themes of the Moss curation list. In each view it checks that
 * all text has enough contrast, and that nothing large stays white in the dark.
 *
 * Usage:  nix develop --command node tests/theme-e2e.mjs
 * Env:    HEADFUL=1 KEEP=1 SHOTS=<dir for screenshots>
 */
import { writeFileSync } from 'node:fs';
import { delay, waitUntil } from './cdp.mjs';
import { installCleanup, cleanup, startStack } from './harness.mjs';

const KEEP = !!process.env.KEEP;
installCleanup(KEEP);

const DUSK = { scheme: 'dark', colors: { 'app-bg': 'rgb(18 20 31)', surface: 'rgb(26 29 44)', 'surface-raised': 'rgb(36 40 57)', 'surface-sunken': 'rgb(13 15 24)', 'surface-hover': 'rgb(45 51 80)', text: 'rgb(227 230 245)', 'text-muted': 'rgb(179 184 207)', 'text-subtle': 'rgb(131 137 163)', 'text-on-accent': 'rgb(18 20 31)', border: 'rgb(45 51 80)', 'border-strong': 'rgb(179 184 207)', 'button-bg': 'rgb(227 230 245)', 'button-bg-hover': 'rgb(255 255 255)', accent: 'rgb(165 165 245)', 'accent-subtle': 'rgb(42 43 77)', success: 'rgb(137 214 170)', warning: 'rgb(255 184 107)', danger: 'rgb(255 138 138)', overlay: 'rgb(0 0 0 / 0.627)', shadow: 'rgb(0 0 0 / 0.6)' } };
const SAND = { scheme: 'light', colors: { 'app-bg': 'rgb(239 230 213)', surface: 'rgb(255 253 248)', 'surface-raised': 'rgb(255 253 248)', 'surface-sunken': 'rgb(246 240 228)', 'surface-hover': 'rgb(247 236 211)', text: 'rgb(42 33 24)', 'text-muted': 'rgb(107 93 77)', 'text-subtle': 'rgb(122 107 89)', 'text-on-accent': 'rgb(255 253 248)', border: 'rgb(224 213 193)', 'border-strong': 'rgb(42 33 24)', 'button-bg': 'rgb(58 44 30)', 'button-bg-hover': 'rgb(92 70 48)', accent: 'rgb(180 83 26)', 'accent-subtle': 'rgb(248 227 211)', success: 'rgb(46 125 50)', warning: 'rgb(180 83 9)', danger: 'rgb(197 48 48)', overlay: 'rgb(58 44 30 / 0.502)', shadow: 'rgb(0 0 0 / 0.149)' } };
/** What the page gets in each pass. `min` is the lowest contrast allowed: the app's own light colors are as they were. */
const PASSES = [
  { name: 'dusk', hints: { locale: 'en', colorScheme: 'dark', theme: DUSK }, min: 3 },
  { name: 'dark', hints: { locale: 'en', colorScheme: 'dark' }, min: 3 },
  { name: 'sand', hints: { locale: 'en', colorScheme: 'light', theme: SAND }, min: 3 },
  { name: 'none', hints: undefined, min: 2.4 },
];

const BODY = `# Theme

A paragraph with **bold**, _italic_, \`code\` and a [link](https://example.com). Commented words here.

> A quote

- one
- [x] done

| Family | Size |
|---|--:|
| Lattice | 1,312 |

\`\`\`js
// a comment
const answer = "text" + 42;
\`\`\`
`;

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
(() => {
  const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const cache = new Map();
  /** Any CSS color as [r, g, b, a]. */
  const rgba = c => { if (!cache.has(c)) { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; cache.set(c, [d[0], d[1], d[2], d[3] / 255]); } return cache.get(c); };
  const over = (t, b) => [0, 1, 2].map(i => t[i] * t[3] + b[i] * (1 - t[3])).concat(1);
  const up = e => e.assignedSlot || e.parentElement || (e.getRootNode() instanceof ShadowRoot ? e.getRootNode().host : null);
  const lum = c => { const f = v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const name = e => e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().replace(/\\\\s+/g, '.') : '');
  const behind = e => { const layers = []; for (let n = e; n; n = up(n)) { const c = rgba(getComputedStyle(n).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] === 1) break; }
    return layers.reverse().reduce((b, t) => over(t, b), [255, 255, 255, 1]); };
  /** On screen, and not under a dialog or a panel. */
  const visible = (e, b) => { if (b.width < 2 || b.height < 2 || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const x = b.left + Math.min(b.width / 2, 4), y = b.top + b.height / 2; if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
    let hit = document.elementFromPoint(x, y); while (hit && hit.shadowRoot) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
    for (let n = hit; n; n = up(n)) if (n === e) return true; return false; };
  window.__audit = min => { const low = [], white = []; let texts = 0;
    for (const e of window.__dqAll(() => true)) { const b = e.getBoundingClientRect(), s = getComputedStyle(e);
      const own = [...e.childNodes].some(n => n.nodeType === 3 && n.data.trim());
      if (!own && b.width * b.height < 400) continue;
      if (/^(STYLE|SCRIPT|SLOT|TITLE)$/.test(e.tagName) || !visible(e, b)) continue;
      const bg = behind(e);
      if (own) { texts += 1; const fg = over(rgba(e instanceof SVGElement ? s.fill : s.color), bg); const [hi, lo] = [lum(fg), lum(bg)].sort((p, q) => q - p); const ratio = (hi + 0.05) / (lo + 0.05);
        let off = false; for (let n = e; n; n = up(n)) if (n.disabled || +getComputedStyle(n).opacity < 0.9) { off = true; break; }
        if (ratio < min && !off) low.push(name(e) + ' "' + e.textContent.trim().slice(0, 20) + '" ' + ratio.toFixed(1)); }
      const self = rgba(s.backgroundColor); if (self[3] > 0.5 && lum(self) > 0.7 && b.width * b.height > 1500) white.push(name(e));
    }
    return JSON.stringify({ texts, low: [...new Set(low)], white: [...new Set(white)] }); };
})();
true`;

async function main() {
  console.log('=== notebooks theme e2e ===');
  const [A] = await startStack(['A'], { headful: !!process.env.HEADFUL });
  await A.send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 950, deviceScaleFactor: 1, mobile: false });
  await A.eval(SETUP);
  await A.eval(`(async () => { window.__theme = await import('/src/theme.ts'); const a = window.__app();
    const author = 'u' + btoa(String.fromCharCode(...a._synStore.client.client.myPubKey)).replace(/\\+/g, '-').replace(/\\//g, '_');
    const note = (title, editorType, body) => ({ meta: { title, author, timestamp: 0, attachedToHrl: undefined, editorType }, workspaces: [{ name: 'main', note: body, tags: ['green'] }] });
    const hashes = await a.importNotebooks(JSON.stringify({ version: '1', notes: [note('Markdown', 'markdown', ${JSON.stringify(BODY)}), note('Rich', 'richtext', ${JSON.stringify(BODY.split('| Family')[0])})] }));
    window.__hashes = hashes; return true; })()`);
  await waitUntil(() => A.eval(`window.__dqAll(el => el.classList && el.classList.contains('note-row')).length === 2`), 60000, 200, 'the list');

  let seen = 0;
  /** Names the step that caused a page error. */
  const errorsAt = step => { for (; seen < A.errors.length; seen++) console.log(`   page error at ${step}: ${A.errors[seen]}`); };
  /** Applies each pass to the view on screen and audits it. */
  const audit = async view => {
    errorsAt(`the way to ${view}`);
    for (const { name, hints, min } of PASSES) {
      await A.eval(`window.__theme.applyHints(document.documentElement, ${JSON.stringify(hints)})`);
      await delay(350); // the colors change with a transition
      const r = JSON.parse(await A.eval(`window.__audit(${min})`));
      check(r.texts > 3 && r.low.length === 0, `${view}, ${name}: ${r.texts} texts are readable ${r.low.slice(0, 12).join(' | ')}`);
      if (hints?.colorScheme === 'dark') check(r.white.length === 0, `${view}, ${name}: nothing large stays white ${r.white.slice(0, 12).join(' | ')}`);
      const bar = JSON.parse(await A.eval(`(() => { const footer = window.__cls('footer'); if (!footer) return 'null'; const s = getComputedStyle(footer); const probe = document.body.appendChild(document.createElement('div')); const of = v => { probe.style.background = v; return getComputedStyle(probe).backgroundColor; }; const out = { bar: s.backgroundColor, note: of('var(--sl-color-neutral-0)'), page: of('var(--nb-page-bg, #ededed)') }; probe.remove(); return JSON.stringify(out); })()`));
      // Only the rendered view has no footer.
      check(!!bar === (view !== 'rendered'), `${view}, ${name}: the footer is ${bar ? 'there' : 'not there'}`);
      if (bar) check(bar.bar !== bar.note && bar.bar !== bar.page, `${view}, ${name}: the footer differs from the note and the page (${bar.bar})`);
      await shot(A, `theme-${view.replace(/ /g, '-')}-${name}`);
    }
  };
  const dialog = async (id, view) => {
    await A.eval(`window.__app().shadowRoot.getElementById('${id}').show()`);
    await audit(view);
    await A.eval(`window.__app().shadowRoot.getElementById('${id}').hide()`);
  };
  const comment = async editor => {
    await A.eval(`(() => { const ed = window.__dq(el => el.tagName === '${editor}'); window.__ed = ed; ed.comments.change(g => { const at = ed.comments.doc.body.indexOf('Commented words');
      g.addComment({ id: 'c1', from: at, to: at + 9, text: 'A comment' }); g.addComment({ id: 'c2', from: at + 4, to: at + 15, text: 'Another' }); });
      ed.requestShowComments(); ed.comments.activate('c1'); return true; })()`);
    await waitUntil(() => A.eval(`window.__dq(el => el.tagName === 'COMMENT-MARGIN')?.shadowRoot.querySelectorAll('.card').length === 2`), 10000, 100, 'the cards');
    const at = await A.eval(`window.__ed.comments.doc.body.indexOf('paragraph')`);
    await A.eval(`(() => { window.__ed.suggesting = true; window.__ed.comments.change(g => { g.suggestDelete?.(${at}, 9); }); return true; })()`);
  };
  const open = async (i, tag) => {
    await A.eval(`window.__app().view = { type: 'note', noteHash: window.__hashes[${i}] }`);
    if (!(await waitUntil(() => A.eval(`(() => { const e = window.__dq(el => el.tagName === '${tag}'); return !!e && (e.editor ? e.editor.getValue() : e.view ? e.view.state.doc.textContent : '').includes('Commented'); })()`), 60000, 200, tag))) throw new Error(`${tag} did not open`);
  };

  console.log('5. the list and the dialogs');
  await audit('list');
  await dialog('settings', 'settings');
  await dialog('about-dialog', 'about');
  await dialog('new-note-dialog', 'new note');

  console.log('6. a markdown note');
  await open(0, 'SYN-MD-EDITOR');
  await comment('SYN-MD-EDITOR');
  await audit('markdown');
  // A commit, so the history has something to show.
  await A.eval(`(async () => { const n = window.__dq(el => el.tagName === 'MARKDOWN-NOTE'); await n._session.value.value[0].commitChanges(); n._renderDrawer = true; return true; })()`);
  const button = text => `window.__dq(el => el.tagName === 'SL-RADIO-BUTTON' && el.textContent.trim() === '${text}')`;
  check(await waitUntil(() => A.eval(`!!${button('Graph')} && !window.__dq(el => el.childElementCount === 0 && /no commits yet/.test(el.textContent))`), 20000, 200), 'the history shows the commit');
  await audit('versions');
  await A.eval(`${button('Graph')}.click()`);
  await audit('version graph');

  console.log('7. a rich text note, with a menu open');
  await open(1, 'SYN-PM-EDITOR');
  await comment('SYN-PM-EDITOR');
  const at = JSON.parse(await A.eval(`(() => { const b = window.__cls('ProseMirror-menu-dropdown').getBoundingClientRect(); return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2 }); })()`));
  for (const type of ['mousePressed', 'mouseReleased']) await A.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  check(await waitUntil(() => A.eval(`!!window.__cls('ProseMirror-menu-dropdown-menu')`), 3000, 50), 'the menu is open');
  await audit('rich text');

  console.log('8. the rendered note');
  await A.eval(`window.__app().view = { type: 'rendered-note', noteHash: window.__hashes[0] }`);
  await waitUntil(() => A.eval(`(window.__cls('markd')?.textContent ?? '').includes('Commented')`), 30000, 200, 'the rendered note');
  await audit('rendered');

  errorsAt('the end');
  check(A.errors.length === 0, `no page errors (${A.errors.join('; ')})`);
  console.log(failures.length ? `\nFAILED: ${failures.length}\n - ${failures.join('\n - ')}` : '\nALL PASSED');
  if (!KEEP) cleanup();
  process.exit(failures.length ? 1 : 0);
}

main().catch(e => { console.error(e); if (!KEEP) cleanup(); process.exit(1); });
