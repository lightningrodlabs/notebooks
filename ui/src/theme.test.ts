import { describe, expect, it } from 'vitest';
import { applyHints, themeTokens } from './theme';

function fakeRoot() {
  const classes = new Set<string>();
  const props = new Map<string, string>();
  return {
    classes,
    props,
    classList: { toggle: (n: string, on: boolean) => (on ? classes.add(n) : classes.delete(n)) },
    style: { setProperty: (n: string, v: string) => void props.set(n, v), removeProperty: (n: string) => props.delete(n) },
  };
}

describe('themeTokens', () => {
  it('writes each role onto its Shoelace tokens', () => {
    const t = themeTokens({ surface: '#111', accent: '#f80' });
    expect(t['--sl-color-neutral-0']).toBe('#111');
    expect(t['--sl-input-background-color']).toBe('#111');
    expect(t['--sl-color-primary-600']).toBe('#f80');
    expect(themeTokens({ 'text-on-accent': '#222' })['--nb-text-on-accent']).toBe('#222');
  });

  it('sets nothing for a role the theme lacks, or with no theme', () => {
    expect(themeTokens({ surface: '#111' })['--sl-color-primary-600']).toBeUndefined();
    expect(themeTokens(undefined)).toEqual({});
  });
});

describe('applyHints', () => {
  it('turns the dark theme on and off with the color scheme', () => {
    const root = fakeRoot();
    applyHints(root, { colorScheme: 'dark' });
    expect(root.classes.has('sl-theme-dark')).toBe(true);
    applyHints(root, { colorScheme: 'light' });
    expect(root.classes.has('sl-theme-dark')).toBe(false);
  });

  it('clears the tokens of the old theme that the new theme lacks', () => {
    const root = fakeRoot();
    applyHints(root, { theme: { scheme: 'dark', colors: { surface: '#111', accent: '#f80' } } });
    expect(root.classes.has('sl-theme-dark')).toBe(true);
    applyHints(root, { theme: { scheme: 'light', colors: { surface: '#fff' } } });
    expect(root.props.get('--sl-color-neutral-0')).toBe('#fff');
    expect(root.props.has('--sl-color-primary-600')).toBe(false);
    applyHints(root, undefined);
    expect(root.props.size).toBe(0);
  });
});
