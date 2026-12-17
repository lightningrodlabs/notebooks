#!/usr/bin/env node
/**
 * End-to-end test of mermaid diagrams in rendered markdown, on the real stack
 * (see harness.mjs): each kind is drawn, a mistake shows the source and the
 * error, an edit elsewhere does not redraw, an edit of the diagram never falls
 * back to the source, a theme change recolors, and a hostile diagram runs nothing.
 *
 * Usage:  nix develop --command node tests/mermaid-e2e.mjs
 * Env:    HEADFUL=1 KEEP=1 SHOTS=<dir for screenshots>
 */
import { writeFileSync } from 'node:fs';
import { waitUntil } from './cdp.mjs';
import { installCleanup, cleanup, startStack } from './harness.mjs';

const KEEP = !!process.env.KEEP;
installCleanup(KEEP);

const DIAGRAMS = [
  'flowchart LR\n  A[Write note] --> B{Comment?}\n  B -- Yes --> C[Reply]\n  B -- No --> D[Commit]\n  C --> D\n  subgraph Later\n    D --> E[Share]\n  end',
  'sequenceDiagram\n  Alice->>Bob: Hello\n  Note over Alice,Bob: A note\n  Bob-->>Alice: Hi',
  'pie title Notes\n  "Markdown" : 60\n  "Rich text" : 30\n  "Other" : 10',
  'classDiagram\n  Note <|-- MarkdownNote\n  Note : +String title\n  Note : +save()',
  'stateDiagram-v2\n  [*] --> Draft\n  Draft --> Shared\n  Shared --> [*]',
  'gantt\n  dateFormat YYYY-MM-DD\n  section Work\n  Write :a1, 2026-01-01, 5d\n  Review :after a1, 3d',
  'mindmap\n  root((Notes))\n    Markdown\n      Tables\n    Rich text\n    Comments',
];
const BROKEN = 'flowchart LR\n  A[Write --> ';
const HOSTILE = '%%{init: {"securityLevel": "loose", "flowchart": {"htmlLabels": true}}}%%\nflowchart LR\n  A["<img src=x onerror=\'window.__hit=1\'>Hostile"] --> B\n  click A "javascript:window.__hit=1"';
const COUNT = DIAGRAMS.length + 2;
const BODY = `# Diagrams\n\nIntro words.\n\n${[...DIAGRAMS, BROKEN, HOSTILE].map(d => `\`\`\`mermaid\n${d}\n\`\`\`\n`).join('\n')}\nLast words here.\n`;
const DARK = { colorScheme: 'dark', theme: { scheme: 'dark', colors: { surface: 'rgb(26 29 44)', 'surface-raised': 'rgb(36 40 57)', 'surface-sunken': 'rgb(13 15 24)', text: 'rgb(227 230 245)', 'text-muted': 'rgb(179 184 207)', 'text-on-accent': 'rgb(18 20 31)', border: 'rgb(45 51 80)', 'border-strong': 'rgb(179 184 207)', accent: 'rgb(165 165 245)', 'accent-subtle': 'rgb(42 43 77)', danger: 'rgb(255 138 138)' } } };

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
window.__diagrams = () => window.__dqAll(el => el.tagName === 'NB-MERMAID');
/** 'svg', 'error' or 'source' for each diagram. */
window.__states = () => window.__diagrams().map(d => d.shadowRoot.querySelector('svg') ? 'svg' : d.shadowRoot.querySelector('.error') ? 'error' : 'source').join();
true`;
const WANT = [...DIAGRAMS.map(() => 'svg'), 'error', 'svg'].join();

async function main() {
  console.log('=== notebooks mermaid e2e ===');
  const [A] = await startStack(['A'], { headful: !!process.env.HEADFUL });
  await A.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 3600, deviceScaleFactor: 1, mobile: false });
  await A.eval(SETUP);
  await A.eval(`(async () => { const a = window.__app();
    const author = 'u' + btoa(String.fromCharCode(...a._synStore.client.client.myPubKey)).replace(/\\+/g, '-').replace(/\\//g, '_');
    window.__hashes = await a.importNotebooks(JSON.stringify({ version: '1', notes: [{ meta: { title: 'Diagrams', author, timestamp: 0, attachedToHrl: undefined, editorType: 'markdown' }, workspaces: [{ name: 'main', note: ${JSON.stringify(BODY)}, tags: [] }] }] })); return true; })()`);
  const drawn = label => waitUntil(async () => (await A.eval('window.__states()')) === WANT, 60000, 100, label);

  console.log('5. the preview');
  await A.eval(`window.__app().view = { type: 'note', noteHash: window.__hashes[0] }`);
  const ok = await drawn('the diagrams');
  check(ok, `each kind is drawn, and the broken one shows its source and an error (${await A.eval('window.__states()')})`);
  check(await A.eval(`(() => { const d = window.__diagrams()[${DIAGRAMS.length}]; return d.querySelector('pre').getBoundingClientRect().height > 10 && d.shadowRoot.querySelector('.error').textContent.length > 5; })()`), 'the source of the broken one is on screen');
  const clipped = await A.eval(`window.__diagrams().flatMap(d => [...d.shadowRoot.querySelectorAll('foreignObject')]).filter(f => f.firstElementChild && (f.firstElementChild.scrollWidth > f.width.baseVal.value + 1 || f.firstElementChild.scrollHeight > f.height.baseVal.value + 1)).map(f => f.textContent.trim()).join('|')`);
  check(clipped === '', `no label is cut off (${clipped})`);
  check(await A.eval(`document.querySelectorAll('body > div[style*="-10000px"], body > [id^="dnb-mermaid"]').length === 0`), 'nothing is left over in the page');
  const wide = await A.eval(`(() => { const p = window.__cls('preview').getBoundingClientRect(); return p.right > innerWidth ? Math.round(p.right - innerWidth) : 0; })()`);
  check(wide === 0, `the preview stays in its pane (${wide}px too wide)`);
  const slices = JSON.parse(await A.eval(`JSON.stringify([...window.__diagrams()[2].shadowRoot.querySelectorAll('.pieCircle')].map(p => getComputedStyle(p).fill))`));
  check(slices.length === 3 && new Set(slices).size === 3, `pie slices have different colors (${slices.join(' ')})`);
  await shot(A, 'mermaid-light');

  console.log('6. edits');
  check(await A.eval(`(() => { const ed = window.__dq(el => el.tagName === 'SYN-MD-EDITOR'); window.__ed = ed.editor; return !!window.__ed; })()`), 'the editor is open');
  // Records every state that the first diagram is painted in.
  await A.eval(`(() => { window.__seen = new Set(); window.__nodes = new Set(); window.__labels = new Set(); const watch = () => { const d = window.__diagrams()[0]; if (d) { window.__nodes.add(d); const s = d.shadowRoot.querySelector('svg'); window.__seen.add(s ? 'svg' : 'source'); if (s) window.__labels.add(s.id); } window.__raf = requestAnimationFrame(watch); }; watch(); return true; })()`);
  await A.eval(`window.__ed.replaceRange('More. ', { line: 2, ch: 0 }, undefined, '+input')`);
  await waitUntil(() => A.eval(`window.__nodes.size > 1`), 10000, 20, 'the preview to follow');
  check(await A.eval(`window.__labels.size === 1 && !window.__seen.has('source')`), 'an edit elsewhere keeps the drawing');
  const line = await A.eval(`window.__ed.getValue().split('\\n').findIndex(l => l.includes('A[Write note]'))`);
  await A.eval(`window.__ed.replaceRange('Edited', { line: ${line}, ch: 4 }, { line: ${line}, ch: 9 }, '+input')`);
  check(await waitUntil(() => A.eval(`window.__diagrams()[0].shadowRoot.textContent.includes('Edited note')`), 15000, 50, 'the edited diagram'), 'an edit of the diagram is drawn');
  check(await A.eval(`!window.__seen.has('source')`), 'the source never flashes');
  await A.eval(`(cancelAnimationFrame(window.__raf), true)`);
  // The size of a diagram depends on the pane, not on the text around it.
  const all = await A.eval('window.__ed.getValue()');
  const widthIn = async text => {
    await A.eval(`(() => { const last = window.__ed.lastLine(); window.__ed.replaceRange(${JSON.stringify(text)}, { line: 0, ch: 0 }, { line: last, ch: window.__ed.getLine(last).length }, '+input'); return true; })()`);
    const svg = `window.__cls('preview')?.querySelector('nb-mermaid')?.shadowRoot.querySelector('svg')`;
    const fresh = await waitUntil(() => A.eval(`window.__diagrams().length === 1 && window.__cls('preview').textContent.includes(${JSON.stringify(text.split('\n')[0].slice(2))}) && !!${svg}?.textContent.includes('Write note')`), 15000, 50, 'the diagram');
    return fresh ? A.eval(`Math.round(${svg}.getBoundingClientRect().width)`) : -1;
  };
  const block = `\`\`\`mermaid\n${DIAGRAMS[0]}\n\`\`\`\n`;
  const alone = await widthIn(`# Alone\n\n${block}`);
  const below = await widthIn(`# Below\n\n${'A long line of text. '.repeat(20)}\n\n${block}`);
  check(alone > 0 && alone === below, `a diagram is as wide alone as below a long text (${alone}px and ${below}px)`);
  await A.eval(`(() => { const last = window.__ed.lastLine(); window.__ed.replaceRange(${JSON.stringify(all)}, { line: 0, ch: 0 }, { line: last, ch: window.__ed.getLine(last).length }, '+input'); return true; })()`);
  await drawn('the whole note again');

  console.log('7. the theme');
  const fill = `getComputedStyle(window.__diagrams()[0].shadowRoot.querySelector('.node rect')).fill`;
  const light = await A.eval(fill);
  await A.eval(`import('/src/theme.ts').then(t => { t.applyHints(document.documentElement, ${JSON.stringify(DARK)}); return true; })`);
  const recolored = await waitUntil(async () => (await A.eval(fill)) === 'rgb(42, 43, 77)', 20000, 100, 'the new colors');
  check(recolored, `the nodes take the theme's colors (${light} to ${await A.eval(fill)})`);
  await drawn('every diagram in the new colors');
  await waitUntil(() => A.eval(`(() => { const bg = window.__diagrams().map(d => d.key); return bg.every(k => k.includes('"darkMode":true')); })()`), 5000, 50);
  const root = await A.eval(`(() => { const s = window.__diagrams()[6].shadowRoot; const label = [...s.querySelectorAll('.section-root *')].find(e => e.childElementCount === 0 && e.textContent.trim() === 'Notes'); if (!label) return 'no label'; const c = getComputedStyle(label); return label instanceof SVGElement ? c.fill : c.color; })()`);
  check(root === 'rgb(227, 230, 245)', `the middle of the mindmap has the theme's text color (${root})`);
  await shot(A, 'mermaid-dark');

  console.log('8. the rendered note');
  await A.eval(`window.__app().view = { type: 'rendered-note', noteHash: window.__hashes[0] }`);
  // Only the diagrams of this view: the note view can stay in the page for a moment.
  await A.eval(`window.__diagrams = () => [...(window.__dq(el => el.tagName === 'RENDERED-NOTE')?.shadowRoot.querySelectorAll('nb-mermaid') ?? [])]; true`);
  check(await drawn('the diagrams'), `the rendered note draws them too (${await A.eval('window.__states()')})`);
  await shot(A, 'mermaid-rendered');

  check(await A.eval(`window.__hit === undefined && !window.__diagrams().some(d => d.shadowRoot.querySelector('script, [onerror], [onclick], a[href^="javascript"]') || [...d.shadowRoot.querySelectorAll('a')].some(a => /javascript/i.test(a.getAttribute('xlink:href') ?? '')))`), 'the hostile diagram ran nothing');
  check(A.errors.length === 0, `no page errors (${A.errors.join('; ')})`);
  console.log(failures.length ? `\nFAILED: ${failures.length}\n - ${failures.join('\n - ')}` : '\nALL PASSED');
  if (!KEEP) cleanup();
  process.exit(failures.length ? 1 : 0);
}

main().catch(e => { console.error(e); if (!KEEP) cleanup(); process.exit(1); });
