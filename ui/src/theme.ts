/**
 * Follows the Moss theme. Moss sends its colors by role (`surface`, `text`, `accent`, ...).
 * The tool is drawn with Shoelace, so each role is written onto the Shoelace tokens that
 * the components and this tool's own styles read.
 */

/** Role of the Moss theme to the Shoelace tokens it sets. `--nb-*` are this tool's own (see theme.css). */
const ROLE_TOKENS: Record<string, string[]> = {
  // `app-bg` is the backdrop of Moss itself. The tool draws on `surface`, so it stands out from the group around it.
  surface: ['--sl-color-neutral-0', '--sl-input-background-color', '--sl-input-background-color-hover', '--sl-input-background-color-focus'],
  'surface-raised': ['--sl-panel-background-color'],
  'surface-sunken': ['--sl-color-neutral-50', '--sl-color-neutral-100', '--nb-page-bg'],
  'surface-hover': ['--nb-hover'],
  border: ['--nb-bar-border', '--sl-color-neutral-200', '--sl-color-neutral-300', '--sl-input-border-color', '--sl-panel-border-color'],
  'border-strong': ['--sl-color-neutral-400', '--sl-input-border-color-hover'],
  'text-subtle': ['--sl-color-neutral-500', '--sl-input-placeholder-color', '--sl-input-help-text-color'],
  'text-muted': ['--sl-color-neutral-600', '--sl-color-neutral-700'],
  text: ['--sl-color-neutral-800', '--sl-color-neutral-900', '--sl-color-neutral-1000', '--sl-input-color', '--sl-input-color-hover', '--sl-input-color-focus', '--sl-input-label-color', '--nb-bar-text'],
  'text-on-accent': ['--nb-text-on-accent'],
  accent: ['--sl-color-primary-500', '--sl-color-primary-600', '--sl-color-primary-700', '--sl-input-border-color-focus'],
  // The footer too: in light themes the raised surface is as white as a note.
  'accent-subtle': ['--sl-color-primary-50', '--sl-color-primary-100', '--nb-bar-bg'],
  success: ['--sl-color-success-600', '--nb-inserted'],
  warning: ['--sl-color-warning-600', '--sl-color-warning-700'],
  danger: ['--sl-color-danger-500', '--sl-color-danger-600', '--nb-deleted'],
  overlay: ['--sl-overlay-background-color'],
};

/** Every token this module can set, so a theme change can clear the ones the new theme lacks. */
export const THEME_TOKENS: string[] = Object.values(ROLE_TOKENS).flat();

/** The tokens to set for a theme. A role the theme lacks sets nothing, so Shoelace's own value stays. */
export function themeTokens(colors: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!colors) return out;
  for (const [role, tokens] of Object.entries(ROLE_TOKENS)) {
    const color = colors[role];
    if (typeof color === 'string' && color !== '') for (const t of tokens) out[t] = color;
  }
  return out;
}

interface Hints {
  colorScheme?: 'light' | 'dark';
  theme?: { scheme?: 'light' | 'dark'; colors: Record<string, string> };
}

interface Root {
  classList: { toggle(name: string, on: boolean): unknown };
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown };
}

/** Draws the tool light or dark and in the colors of the Moss theme. No hints: Shoelace's light theme. */
export function applyHints(root: Root, hints: Hints | undefined): void {
  const scheme = hints?.colorScheme ?? hints?.theme?.scheme ?? 'light';
  root.classList.toggle('sl-theme-dark', scheme === 'dark');
  const tokens = themeTokens(hints?.theme?.colors);
  for (const t of THEME_TOKENS) {
    if (t in tokens) root.style.setProperty(t, tokens[t]);
    else root.style.removeProperty(t);
  }
}
