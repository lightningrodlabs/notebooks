/** What this device remembers about how the user likes the app. */
export interface Preferences {
  /** How a markdown note opens. */
  openView: "edit" | "both" | "view";
  /** The type the create dialog starts on. */
  newNoteType: "markdown" | "richtext";
  /** The list's sort column, by name, and direction ("a" or "d"). */
  sortColumn: string;
  sortDirection: string;
  showArchived: boolean;
  /** Tell Moss about mentions and assignments. */
  notifications: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  openView: "both",
  newNoteType: "markdown",
  sortColumn: "Modified",
  sortDirection: "d",
  showArchived: false,
  notifications: true,
};

const KEY = "nb-preferences";

/** The saved preferences; a missing or wrongly typed value falls back to its default. */
export function getPreferences(): Preferences {
  const prefs = { ...DEFAULT_PREFERENCES };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
    (Object.keys(prefs) as Array<keyof Preferences>).forEach((k) => {
      if (typeof saved[k] === typeof prefs[k]) (prefs as any)[k] = saved[k];
    });
  } catch (e) {
    // storage unavailable or unreadable: defaults
  }
  return prefs;
}

export function setPreferences(patch: Partial<Preferences>): Preferences {
  const prefs = { ...getPreferences(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch (e) {
    // storage unavailable: the choice lasts for this session only where the caller keeps it
  }
  return prefs;
}
