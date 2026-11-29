// Light / dark theme. A choice made with the header button is saved in this browser only
// (a convenience, not app data); without a saved choice the page follows the system setting.
// public/theme-init.js applies the saved choice before the first paint, with the same key.

export const THEME_STORAGE_ITEM = 'agent-stack-theme';

function storage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** The saved choice ('light' or 'dark'), or null when nothing usable is saved. */
export function readSavedTheme(store = storage()) {
  try {
    const value = store?.getItem(THEME_STORAGE_ITEM);
    return value === 'dark' || value === 'light' ? value : null;
  } catch {
    return null;
  }
}

/** The system setting, 'light' when it cannot be read. */
export function systemTheme(win = typeof window !== 'undefined' ? window : null) {
  try {
    return win?.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** The theme the page shows now: saved choice first, then the system setting. */
export function currentTheme(store = storage(), win) {
  return readSavedTheme(store) || systemTheme(win);
}

export function nextTheme(theme) {
  return theme === 'dark' ? 'light' : 'dark';
}

/** Shows `theme` and saves it; saving may fail (private window), showing still works. */
export function applyTheme(theme, doc = typeof document !== 'undefined' ? document : null, store = storage()) {
  if (doc) doc.documentElement.dataset.theme = theme;
  try {
    store?.setItem(THEME_STORAGE_ITEM, theme);
  } catch {
    // Not saved: the choice lasts until the page is reloaded.
  }
}
