import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import { THEME_STORAGE_ITEM, applyTheme, currentTheme, nextTheme, readSavedTheme, systemTheme } from '../src/theme.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = String(v);
    },
    data,
  };
}

const blockedStore = {
  getItem() {
    throw new Error('blocked');
  },
  setItem() {
    throw new Error('blocked');
  },
};

const darkSystem = { matchMedia: () => ({ matches: true }) };
const lightSystem = { matchMedia: () => ({ matches: false }) };

describe('Light / dark theme', () => {
  it('a saved choice wins over the system setting; junk values are ignored', () => {
    assert.equal(currentTheme(memoryStore({ [THEME_STORAGE_ITEM]: 'light' }), darkSystem), 'light');
    assert.equal(currentTheme(memoryStore({ [THEME_STORAGE_ITEM]: 'dark' }), lightSystem), 'dark');
    assert.equal(currentTheme(memoryStore({ [THEME_STORAGE_ITEM]: 'purple' }), darkSystem), 'dark');
    assert.equal(currentTheme(memoryStore(), lightSystem), 'light');
  });

  it('blocked storage or no matchMedia never breaks the page', () => {
    assert.equal(readSavedTheme(blockedStore), null);
    assert.equal(systemTheme({}), 'light');
    assert.equal(systemTheme(null), 'light');
    const doc = { documentElement: { dataset: {} } };
    applyTheme('dark', doc, blockedStore);
    assert.equal(doc.documentElement.dataset.theme, 'dark', 'shown even when it cannot be saved');
  });

  it('the button flips the theme and saves the choice', () => {
    assert.equal(nextTheme('light'), 'dark');
    assert.equal(nextTheme('dark'), 'light');
    const store = memoryStore();
    const doc = { documentElement: { dataset: {} } };
    applyTheme('dark', doc, store);
    assert.equal(doc.documentElement.dataset.theme, 'dark');
    assert.equal(store.data[THEME_STORAGE_ITEM], 'dark');
  });

  it('the stylesheet has a dark theme for both the button and the system setting', () => {
    const css = fs.readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
    assert.ok(css.includes(":root[data-theme='dark']"));
    assert.ok(css.includes("@media (prefers-color-scheme: dark)"));
    assert.ok(css.includes(":root:not([data-theme='light'])"));
    const init = fs.readFileSync(new URL('../public/theme-init.js', import.meta.url), 'utf8');
    assert.ok(init.includes(`'${THEME_STORAGE_ITEM}'`), 'the pre-paint script reads the same key');
  });
});
