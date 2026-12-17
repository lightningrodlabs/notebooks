/**
 * Draws a ```mermaid code block of rendered markdown as a diagram, in the
 * colors of the theme. The markdown renderer (utils.ts) writes
 * `<nb-mermaid><pre>source</pre></nb-mermaid>`. The source stays in the page
 * as the element's content: it shows while the diagram is not drawn or has an
 * error, and the text that comment highlights are searched in is unchanged.
 *
 * The preview is written anew on each keystroke, so drawings are kept here and
 * not on the element. The mermaid library is large: it loads with the first
 * diagram.
 */
type Drawing = { svg: string } | { error: string };

const MAX_DRAWINGS = 100;
const drawings = new Map<string, Drawing>();

/** What each place in a view showed last; it stays up while the next version is drawn. */
const lastShown = new WeakMap<Node, Map<number, string>>();

const connected = new Set<{ draw(): void }>();
let queue: Promise<unknown> = Promise.resolve();
let nextId = 0;

let canvas: CanvasRenderingContext2D | null = null;

/** A theme token as #rrggbb: mermaid computes shades and cannot read every CSS color. */
function tokenColor(styles: CSSStyleDeclaration, token: string): string {
  canvas ??= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  if (!canvas) return '#808080';
  canvas.fillStyle = '#808080';
  canvas.fillStyle = styles.getPropertyValue(token).trim();
  canvas.fillRect(0, 0, 1, 1);
  const [r, g, b] = canvas.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;
}

const SERIES = ['primary-600', 'success-600', 'warning-600', 'danger-600', 'neutral-500'];

/** `share` of color `a` over color `b`, all #rrggbb. */
function mix(a: string, b: string, share: number): string {
  const part = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map(i => Math.round(part(a, i) * share + part(b, i) * (1 - share)).toString(16).padStart(2, '0')).join('')}`;
}

function themeVariables(fontFamily: string) {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const color = (name: string) => tokenColor(styles, `--sl-color-${name}`);
  const text = color('neutral-1000');
  // Slices, branches and sections: the theme's colors, weak enough for text on top.
  const series: Record<string, string> = {};
  for (let i = 0; i < 12; i += 1) {
    const name = SERIES[i % SERIES.length];
    const shade = mix(color(name), color('neutral-0'), i < SERIES.length ? 0.4 : 0.2);
    series[`pie${i + 1}`] = shade;
    series[`cScale${i}`] = shade;
    series[`cScaleLabel${i}`] = text;
    // Git graphs, and the root of a mindmap.
    if (i < 8) {
      series[`git${i}`] = shade;
      series[`gitBranchLabel${i}`] = text;
    }
  }
  return {
    ...series,
    pieOpacity: '1',
    pieStrokeColor: color('neutral-0'),
    pieOuterStrokeColor: color('neutral-300'),
    pieTitleTextColor: text,
    pieSectionTextColor: text,
    pieLegendTextColor: text,
    useGradient: false,
    dropShadow: 'none',
    darkMode: root.classList.contains('sl-theme-dark'),
    fontFamily,
    background: color('neutral-0'),
    textColor: text,
    lineColor: color('neutral-600'),
    primaryColor: color('primary-100'),
    primaryBorderColor: color('primary-600'),
    primaryTextColor: text,
    secondaryColor: color('neutral-100'),
    secondaryTextColor: text,
    tertiaryColor: color('neutral-50'),
    tertiaryTextColor: text,
    clusterBkg: color('neutral-50'),
    clusterBorder: color('neutral-300'),
    edgeLabelBackground: color('neutral-0'),
    noteBkgColor: color('neutral-100'),
    noteBorderColor: color('neutral-400'),
    noteTextColor: text,
  };
}

async function drawNow(source: string, variables: ReturnType<typeof themeVariables>): Promise<Drawing> {
  const { default: mermaid } = await import('mermaid');
  // Mermaid measures text in the page: out of sight, and without moving the layout.
  const stage = document.createElement('div');
  stage.style.cssText = 'position: fixed; left: -10000px; top: 0; width: 900px; visibility: hidden;';
  document.body.append(stage);
  try {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict', // notes come from other people: no scripts, no click handlers
      suppressErrorRendering: true,
      theme: 'base',
      fontFamily: variables.fontFamily,
      themeVariables: variables,
    });
    nextId += 1;
    return { svg: (await mermaid.render(`nb-mermaid-${nextId}`, source, stage)).svg };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  } finally {
    stage.remove();
  }
}

export class MermaidDiagram extends HTMLElement {
  private key = '';

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }

  connectedCallback() {
    connected.add(this);
    this.draw();
  }

  disconnectedCallback() {
    connected.delete(this);
  }

  draw() {
    const source = (this.textContent ?? '').trim();
    const variables = themeVariables(getComputedStyle(this).fontFamily);
    const key = JSON.stringify([variables, source]);
    if (key === this.key) return;
    this.key = key;
    const ready = drawings.get(key);
    if (ready) {
      this.show(ready);
      return;
    }
    const last = this.shown().get(this.place());
    if (last) this.showSvg(last);
    else this.showSource();
    // One at a time: mermaid's configuration is global.
    queue = queue
      .then(async () => {
        if (!this.isConnected || this.key !== key) return;
        const drawing = drawings.get(key) ?? (await drawNow(source, variables));
        drawings.set(key, drawing);
        if (drawings.size > MAX_DRAWINGS) drawings.delete(drawings.keys().next().value!);
        if (this.isConnected && this.key === key) this.show(drawing);
      })
      .catch(e => {
        // The library did not load. Not kept, so the next draw tries again.
        if (this.key === key) this.key = '';
        this.showSource(String(e));
      });
  }

  private shown(): Map<number, string> {
    const root = this.getRootNode();
    let shown = lastShown.get(root);
    if (!shown) lastShown.set(root, (shown = new Map()));
    return shown;
  }

  private place(): number {
    return Array.from((this.getRootNode() as ParentNode).querySelectorAll('nb-mermaid')).indexOf(this);
  }

  private show(drawing: Drawing) {
    if ('error' in drawing) {
      this.shown().delete(this.place());
      this.showSource(drawing.error);
    } else {
      this.shown().set(this.place(), drawing.svg);
      this.showSvg(drawing.svg);
    }
  }

  private showSvg(svg: string) {
    // Mermaid has sanitized the drawing (securityLevel above).
    this.shadowRoot!.innerHTML = `<style>
      :host { display: block; margin: 16px 0; overflow-x: auto; }
      svg { display: block; margin: 0 auto; }
    </style>${svg}`;
  }

  private showSource(error?: string) {
    this.shadowRoot!.innerHTML = `<style>
      :host { display: block; }
      .error { margin: 0 0 16px; padding: 8px 12px; white-space: pre-wrap; overflow-wrap: anywhere; font: 12px var(--sl-font-mono, monospace);
        color: var(--sl-color-danger-600); border-left: 3px solid var(--sl-color-danger-600); }
    </style><slot></slot>`;
    if (error) this.shadowRoot!.append(Object.assign(document.createElement('div'), { className: 'error', textContent: error }));
  }
}

if (!customElements.get('nb-mermaid')) {
  customElements.define('nb-mermaid', MermaidDiagram);
  // theme.ts writes the theme onto the root element.
  new MutationObserver(() => connected.forEach(d => d.draw())).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'style'],
  });
}
