import { describe, it, expect, beforeEach } from 'vitest';
import { DEFAULT_PREFERENCES, getPreferences, setPreferences } from './preferences';

describe('preferences', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
    };
  });

  it('starts from the defaults and keeps what is set', () => {
    expect(getPreferences()).toEqual(DEFAULT_PREFERENCES);
    setPreferences({ openView: 'view' });
    setPreferences({ notifications: false });
    expect(getPreferences()).toEqual({ ...DEFAULT_PREFERENCES, openView: 'view', notifications: false });
  });

  it('ignores saved values of the wrong type, and unreadable storage', () => {
    localStorage.setItem('nb-preferences', JSON.stringify({ showArchived: 'yes', openView: 'edit', extra: 1 }));
    expect(getPreferences()).toEqual({ ...DEFAULT_PREFERENCES, openView: 'edit' });
    localStorage.setItem('nb-preferences', '{broken');
    expect(getPreferences()).toEqual(DEFAULT_PREFERENCES);
  });
});
