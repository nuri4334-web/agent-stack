// Light / dark theme logic (pure, stateless, DOM-free).
// Order of precedence: saved choice -> system setting (prefers-color-scheme) -> light.
// localStorage access is wrapped in try/catch; if storage is unavailable or blocked,
// applying the theme still updates the document and works in memory without throwing.
// public/theme-init.js applies the saved choice before first paint using the same key.

export const THEME_STORAGE_ITEM = 'agent-stack-theme';

function isValidTheme(value) {
  return value === 'dark' || value === 'light';
}

function defaultStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** The saved choice ('light' or 'dark'), or null when nothing usable is saved or storage is blocked. */
export function readSavedTheme(store = defaultStorage()) {
  try {
    const value = store?.getItem(THEME_STORAGE_ITEM);
    return isValidTheme(value) ? value : null;
  } catch {
    return null;
  }
}

/** Saves a theme choice to storage; returns false cleanly if storage is unavailable or blocked. */
export function saveTheme(theme, store = defaultStorage()) {
  if (!isValidTheme(theme)) return false;
  try {
    if (!store) return false;
    store.setItem(THEME_STORAGE_ITEM, theme);
    return true;
  } catch {
    return false;
  }
}

/** The system setting, defaulting to 'light' when it cannot be read. */
export function systemTheme(win = typeof window !== 'undefined' ? window : null) {
  try {
    return win?.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** The initial/current theme: saved choice first, then system setting, then 'light'. */
export function currentTheme(store = defaultStorage(), win) {
  return readSavedTheme(store) || systemTheme(win);
}

/** Toggles between 'light' and 'dark'. */
export function nextTheme(theme) {
  return theme === 'dark' ? 'light' : 'dark';
}

/** Applies `theme` to the document and persists it; works in memory even when storage is blocked. */
export function applyTheme(
  theme,
  doc = typeof document !== 'undefined' ? document : null,
  store = defaultStorage(),
) {
  if (!isValidTheme(theme)) return;
  if (doc?.documentElement?.dataset) {
    doc.documentElement.dataset.theme = theme;
  }
  saveTheme(theme, store);
}
