/**
 * Tiny preference store for the few values that do not belong in IndexedDB
 * (e.g. "when did the user last download a backup?"). Financial data never
 * lives here.
 */
const PREFIX = "budgit:";

export function readPref(key: string): string | null {
  try {
    return window.localStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

export function writePref(key: string, value: string): void {
  try {
    window.localStorage.setItem(PREFIX + key, value);
  } catch {
    // Private mode / storage disabled: preferences simply do not persist.
  }
}

export function removePref(key: string): void {
  try {
    window.localStorage.removeItem(PREFIX + key);
  } catch {
    // Ignore.
  }
}

/** Remove every preference this app owns. Used by "erase local data". */
export function clearPrefs(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) window.localStorage.removeItem(key);
  } catch {
    // Ignore.
  }
}

export const LAST_BACKUP_KEY = "lastBackupAt";
