import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

import {
  SECRET_ALARM_WARNING,
  filterChannels,
  formatMaskedKinds,
  getDisplayedQuestion,
  getSuspiciousWarning,
  groupEventsByRequestId,
  normalizeSecuritySummary,
  tokenizeQuestionChannels,
  truncateMaskedText,
} from '../src/security.js';
import {
  THEME_STORAGE_ITEM,
  applyTheme,
  currentTheme,
  nextTheme,
  readSavedTheme,
  systemTheme,
} from '../src/theme.js';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(TESTS_DIR, '..');
const SRC_DIR = path.join(WEB_DIR, 'src');
const COMPONENTS_DIR = path.join(SRC_DIR, 'components');
const PAGES_DIR = path.join(SRC_DIR, 'pages');
const THEME_CSS_PATH = path.join(SRC_DIR, 'theme.css');

const PREVIEW_FILENAMES = new Set(['preview.jsx', 'PreviewGallery.jsx', 'preview-fixtures.js']);

function walkFiles(dir, predicate = () => true) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, predicate));
    } else if (predicate(fullPath, entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function findModuleFile(dir, candidateBaseNames) {
  const names = Array.isArray(candidateBaseNames) ? candidateBaseNames : [candidateBaseNames];
  for (const base of names) {
    for (const ext of ['.jsx', '.js']) {
      const candidate = path.join(dir, `${base}${ext}`);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function toViteSpecifier(absPath) {
  const rel = path.relative(WEB_DIR, absPath).replace(/\\/g, '/');
  return `./${rel}`;
}

function pickComponentExport(mod, expectedNames) {
  if (typeof mod.default === 'function') return mod.default;
  const names = Array.isArray(expectedNames) ? expectedNames : [expectedNames];
  for (const name of names) {
    if (typeof mod[name] === 'function') return mod[name];
  }
  for (const [key, value] of Object.entries(mod)) {
    if (/^[A-Z]/.test(key) && typeof value === 'function') return value;
  }
  return null;
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripJsComments(source) {
  const withoutBlock = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return withoutBlock
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|[^:\\])\/\/.*$/, '$1'))
    .join('\n');
}

function readCssWithImports(entryPath, seen = new Set()) {
  const resolved = path.resolve(entryPath);
  if (seen.has(resolved) || !fs.existsSync(resolved)) return '';
  seen.add(resolved);
  const raw = fs.readFileSync(resolved, 'utf8');
  const dir = path.dirname(resolved);
  const importedChunks = [];
  const importRegex = /@import\s+(?:url\(\s*)?['"]([^'"]+)['"]\s*\)?\s*;/g;
  let match;
  while ((match = importRegex.exec(raw)) !== null) {
    const target = match[1];
    if (!target.startsWith('http://') && !target.startsWith('https://')) {
      importedChunks.push(readCssWithImports(path.resolve(dir, target), seen));
    }
  }
  return `${importedChunks.join('\n')}\n${raw}`;
}

function extractDeclarations(blockBody) {
  const vars = {};
  const declRegex = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g;
  let match;
  while ((match = declRegex.exec(blockBody)) !== null) {
    vars[match[1].trim()] = match[2].trim();
  }
  return vars;
}

function parseTopLevelCssBlocks(css) {
  const clean = stripCssComments(css);
  const blocks = [];
  let i = 0;
  while (i < clean.length) {
    const openIdx = clean.indexOf('{', i);
    if (openIdx === -1) break;
    const prelude = clean.slice(i, openIdx).replace(/@import[^;]*;/g, '').trim();
    let depth = 1;
    let j = openIdx + 1;
    while (j < clean.length && depth > 0) {
      if (clean[j] === '{') depth += 1;
      else if (clean[j] === '}') depth -= 1;
      j += 1;
    }
    const body = clean.slice(openIdx + 1, j - 1);
    blocks.push({ prelude, body });
    i = j;
  }
  return blocks;
}

function isLightRootSelector(selector) {
  const parts = selector.split(',').map((s) => s.trim());
  return parts.some((s) => s === ':root');
}

function isDarkThemeSelector(selector) {
  const parts = selector.split(',').map((s) => s.trim());
  return parts.some((s) =>
    /^(?::root|html)?\s*\[data-theme\s*=\s*['"]dark['"]\]$/i.test(s),
  );
}

function isMediaDarkRootSelector(selector) {
  const parts = selector.split(',').map((s) => s.trim());
  return parts.some((s) =>
    /^:root(?::not\(\[data-theme\s*=\s*['"]light['"]\]\))?$/i.test(s),
  );
}

function extractThemeVariableSets(themeCssPath) {
  const combinedCss = readCssWithImports(themeCssPath);
  const lightVars = {};
  const explicitDarkOverrides = {};
  const mediaDarkOverrides = {};

  for (const block of parseTopLevelCssBlocks(combinedCss)) {
    if (block.prelude.startsWith('@media')) {
      if (/prefers-color-scheme\s*:\s*dark/i.test(block.prelude)) {
        for (const inner of parseTopLevelCssBlocks(block.body)) {
          if (isMediaDarkRootSelector(inner.prelude)) {
            Object.assign(mediaDarkOverrides, extractDeclarations(inner.body));
          }
        }
      }
      continue;
    }
    if (block.prelude.startsWith('@')) continue;

    if (isLightRootSelector(block.prelude)) {
      Object.assign(lightVars, extractDeclarations(block.body));
    }
    if (isDarkThemeSelector(block.prelude)) {
      Object.assign(explicitDarkOverrides, extractDeclarations(block.body));
    }
  }

  return {
    light: lightVars,
    dark: { ...lightVars, ...explicitDarkOverrides },
    mediaDark: { ...lightVars, ...mediaDarkOverrides },
    explicitDarkCount: Object.keys(explicitDarkOverrides).length,
    mediaDarkCount: Object.keys(mediaDarkOverrides).length,
  };
}

function resolveCssVar(value, vars, depth = 0) {
  if (!value || depth > 12) return value;
  const trimmed = value.trim();
  const varMatch = /^var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*(.+))?\)$/.exec(trimmed);
  if (!varMatch) return trimmed;
  const refName = varMatch[1];
  const fallback = varMatch[2]?.trim();
  if (Object.prototype.hasOwnProperty.call(vars, refName)) {
    return resolveCssVar(vars[refName], vars, depth + 1);
  }
  return fallback ? resolveCssVar(fallback, vars, depth + 1) : '';
}

function parseColor(rawColor) {
  const str = (rawColor || '').trim();
  if (!str) return null;

  if (str.startsWith('#')) {
    const hex = str.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0] + hex[0], 16);
      const g = Number.parseInt(hex[1] + hex[1], 16);
      const b = Number.parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return { r, g, b, a };
    }
    return null;
  }

  const rgbMatch = /^rgba?\(\s*([^)]+)\s*\)$/i.exec(str);
  if (rgbMatch) {
    const inside = rgbMatch[1].trim();
    let rgbParts;
    let alphaPart;
    if (inside.includes('/')) {
      const [left, right] = inside.split('/');
      rgbParts = left.trim().split(/[\s,]+/);
      alphaPart = right.trim();
    } else {
      const parts = inside.split(/[\s,]+/).filter(Boolean);
      rgbParts = parts.slice(0, 3);
      alphaPart = parts[3] ?? null;
    }
    if (rgbParts.length !== 3) return null;
    const [r, g, b] = rgbParts.map((n) => Number.parseFloat(n));
    let a = 1;
    if (alphaPart !== null) {
      a = alphaPart.endsWith('%')
        ? Number.parseFloat(alphaPart) / 100
        : Number.parseFloat(alphaPart);
    }
    if ([r, g, b, a].some((n) => Number.isNaN(n))) return null;
    return { r, g, b, a };
  }

  return null;
}

function compositeOver(fg, bg) {
  const alpha = Math.max(0, Math.min(1, fg.a));
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
    a: 1,
  };
}

function relativeLuminance({ r, g, b }) {
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(c1, c2) {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function resolveColorVar(varName, vars, backdrop = { r: 255, g: 255, b: 255, a: 1 }) {
  const raw = resolveCssVar(`var(${varName})`, vars);
  const parsed = parseColor(raw);
  assert.ok(parsed, `Expected ${varName} to resolve to a valid CSS color, got "${raw}"`);
  return parsed.a < 1 ? compositeOver(parsed, backdrop) : parsed;
}

function readAllSrcStylesheets() {
  return walkFiles(SRC_DIR, (_full, name) => name.endsWith('.css'))
    .map((filePath) => fs.readFileSync(filePath, 'utf8'))
    .join('\n');
}

function memoryStore(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (key) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null),
    setItem: (key, value) => {
      data[key] = String(value);
    },
    data,
  };
}

describe('S5-05: UI foundation, accepted design, dark theme, and modular components', () => {
  describe('K1: Accepted design pages, routing, and intentional deviations', () => {
    it('test_k1_pages_exist_and_export_react_components', async () => {
      for (const pageName of ['Login', 'Chat', 'Security', 'Invite']) {
        const pagePath = findModuleFile(PAGES_DIR, pageName);
        assert.ok(pagePath, `Expected page module web/src/pages/${pageName}.jsx (or .js) to exist`);
        const loaded = await runnerImport(toViteSpecifier(pagePath));
        const Component = pickComponentExport(loaded.module, pageName);
        assert.equal(
          typeof Component,
          'function',
          `Expected ${path.relative(WEB_DIR, pagePath)} to export a React component`,
        );
      }

      const appLoaded = await runnerImport('./src/App.jsx');
      const {
        default: App,
        ChatAnswerView,
        SecurityEventsTable,
        MaskedTextsTable,
        LoginNotice,
      } = appLoaded.module;
      assert.equal(typeof App, 'function', 'App.jsx must export default App component');
      assert.equal(typeof ChatAnswerView, 'function', 'App.jsx must export ChatAnswerView');
      assert.equal(typeof SecurityEventsTable, 'function', 'App.jsx must export SecurityEventsTable');
      assert.equal(typeof MaskedTextsTable, 'function', 'App.jsx must export MaskedTextsTable');
      assert.equal(typeof LoginNotice, 'function', 'App.jsx must export LoginNotice');

      const appHtml = renderToStaticMarkup(React.createElement(App));
      assert.ok(appHtml.includes('Agent Stack'), 'App top bar must render the "Agent Stack" brand');
    });

    it('test_k1_removes_connected_server_address_dev_line', () => {
      const files = walkFiles(SRC_DIR, (_full, name) => /\.(jsx?|css)$/.test(name));
      const offenders = [];
      for (const file of files) {
        const content = fs.readFileSync(file, 'utf8');
        if (content.includes('Connected Server Address')) {
          offenders.push(path.relative(WEB_DIR, file));
        }
      }
      assert.deepEqual(
        offenders,
        [],
        `Dev line "Connected Server Address" must be removed from web/src/: ${offenders.join(', ')}`,
      );
    });

    it('test_k1_chat_answer_view_uses_badges_and_hides_request_id_for_non_admin', async () => {
      const { ChatAnswerView } = (await runnerImport('./src/App.jsx')).module;
      const answerData = {
        request_id: 'req-admin-only-9f4e',
        status: 'ok',
        answer: 'Checked messages in #dev.',
        sources: [],
        security: { blocked: 1, masked: 2, suspicious: 3, alarm: false },
      };

      const defaultHtml = renderToStaticMarkup(
        React.createElement(ChatAnswerView, { answerData }),
      );
      const nonAdminHtml = renderToStaticMarkup(
        React.createElement(ChatAnswerView, { answerData, isAdmin: false }),
      );

      for (const [label, html] of [
        ['default (non-admin)', defaultHtml],
        ['explicit isAdmin=false', nonAdminHtml],
      ]) {
        assert.equal(
          html.includes('req-admin-only-9f4e'),
          false,
          `request_id must be hidden for ${label} users`,
        );
        assert.equal(
          html.includes('Request ID'),
          false,
          `"Request ID" label must be hidden for ${label} users`,
        );
      }

      const visibleHtml = defaultHtml
        .replace(/<svg[\s\S]*?<\/svg>/g, '')
        .replace(/<([a-z0-9]+)[^>]*class="[^"]*(?:sr-only|visually-hidden)[^"]*"[^>]*>[\s\S]*?<\/\1>/gi, '');
      const visibleText = visibleHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

      assert.equal(
        /Blocked:\s*1\s*\|\s*Masked:\s*2\s*\|\s*Suspicious:\s*3/.test(visibleText),
        false,
        'Visible footer must replace the raw pipe-delimited code line with small badges',
      );

      const normalizedVisibleHtml = visibleHtml.replace(/<\/?(?:strong|b|em|code)\b[^>]*>/gi, '');
      const leafMatches = [
        ...normalizedVisibleHtml.matchAll(/<(?:span|li|div)\b[^>]*>([^<]+)<\/(?:span|li|div)>/gi),
      ].map((m) => m[1].trim());
      const hasSeparateBadge = (labelWord, countValue) =>
        leafMatches.some((text) => {
          if (text.includes('|')) return false;
          const pattern = new RegExp(
            `(?:\\b${labelWord}\\b[^|]*\\b${countValue}\\b|\\b${countValue}\\b[^|]*\\b${labelWord}\\b)`,
            'i',
          );
          return pattern.test(text);
        });

      assert.ok(hasSeparateBadge('Blocked', 1), 'Must render a small badge for the Blocked count');
      assert.ok(hasSeparateBadge('Masked', 2), 'Must render a small badge for the Masked count');
      assert.ok(
        hasSeparateBadge('Suspicious', 3),
        'Must render a small badge for the Suspicious count',
      );

      const adminHtml = renderToStaticMarkup(
        React.createElement(ChatAnswerView, { answerData, isAdmin: true }),
      );
      assert.ok(
        adminHtml.includes('req-admin-only-9f4e'),
        'request_id must be visible when isAdmin is true',
      );
    });

    it('test_k1_preview_sample_data_badge_restricted_to_preview_files', () => {
      const prodFiles = walkFiles(
        SRC_DIR,
        (_full, name) => /\.(jsx?|css)$/.test(name) && !PREVIEW_FILENAMES.has(name),
      );
      const offenders = [];
      for (const file of prodFiles) {
        const content = fs.readFileSync(file, 'utf8');
        if (content.includes('Preview · sample data')) {
          offenders.push(path.relative(WEB_DIR, file));
        }
      }
      assert.deepEqual(
        offenders,
        [],
        `"Preview · sample data" must only appear in preview mode, not in: ${offenders.join(', ')}`,
      );

      const previewGallery = fs.readFileSync(path.join(SRC_DIR, 'PreviewGallery.jsx'), 'utf8');
      assert.ok(
        previewGallery.includes('Preview · sample data'),
        'Preview mode must retain the "Preview · sample data" badge',
      );
    });

    it('test_k1_url_path_routing_uses_history_api_without_router_library', async () => {
      const prodJsFiles = walkFiles(
        SRC_DIR,
        (_full, name) => /\.jsx?$/.test(name) && !PREVIEW_FILENAMES.has(name),
      );
      const combinedSource = prodJsFiles
        .map((file) => stripJsComments(fs.readFileSync(file, 'utf8')))
        .join('\n');

      assert.ok(
        /location\.pathname/.test(combinedSource),
        'Routing must read window.location.pathname',
      );
      assert.ok(
        /history\.pushState/.test(combinedSource),
        'Routing must update the URL with history.pushState',
      );
      assert.ok(
        /popstate/.test(combinedSource),
        'Routing must listen to browser popstate events for Back/Forward navigation',
      );
      assert.ok(
        /['"`]\/security\b|\/security\//.test(combinedSource),
        'Routing must map /security/<section> paths',
      );
      assert.ok(
        /\/security\/requests\/|['"`]\/requests\/|requests\//.test(combinedSource),
        'Routing must map /security/requests/<id> paths',
      );
      assert.ok(
        /['"`]\/invite\b|\/invite\//.test(combinedSource),
        'Routing must map /invite/<token> paths',
      );

      const invitePath = findModuleFile(PAGES_DIR, 'Invite');
      assert.ok(invitePath, 'Invite page must exist');
      const InviteComponent = pickComponentExport(
        (await runnerImport(toViteSpecifier(invitePath))).module,
        'Invite',
      );
      const inviteHtml = renderToStaticMarkup(
        React.createElement(InviteComponent, { token: 'EXAMPLE-invite-token' }),
      );
      assert.ok(inviteHtml.length > 0, 'Invite page must render non-empty markup');
    });
  });

  describe('K2: Dark theme toggle, persistence, system preference, and storage fallback', () => {
    it('test_k2_theme_pure_logic_priority_toggle_and_blocked_storage', () => {
      const darkSystem = { matchMedia: () => ({ matches: true }) };
      const lightSystem = { matchMedia: () => ({ matches: false }) };
      const blockedStore = {
        getItem() {
          throw new Error('SecurityError: storage disabled');
        },
        setItem() {
          throw new Error('SecurityError: storage disabled');
        },
      };

      // First visit without saved choice: follow system preference, default light
      assert.equal(currentTheme(memoryStore(), darkSystem), 'dark');
      assert.equal(currentTheme(memoryStore(), lightSystem), 'light');
      assert.equal(currentTheme(memoryStore(), null), 'light');

      // Saved preference wins over system preference on reload
      assert.equal(currentTheme(memoryStore({ [THEME_STORAGE_ITEM]: 'light' }), darkSystem), 'light');
      assert.equal(currentTheme(memoryStore({ [THEME_STORAGE_ITEM]: 'dark' }), lightSystem), 'dark');

      // Invalid saved values are ignored
      assert.equal(currentTheme(memoryStore({ [THEME_STORAGE_ITEM]: 'sepia' }), darkSystem), 'dark');
      assert.equal(currentTheme(memoryStore({ [THEME_STORAGE_ITEM]: '' }), lightSystem), 'light');

      // Toggle flips immediately and persists to storage
      assert.equal(nextTheme('light'), 'dark');
      assert.equal(nextTheme('dark'), 'light');

      const store = memoryStore();
      const doc = { documentElement: { dataset: {} } };
      applyTheme('dark', doc, store);
      assert.equal(doc.documentElement.dataset.theme, 'dark');
      assert.equal(store.data[THEME_STORAGE_ITEM], 'dark');

      applyTheme(nextTheme('dark'), doc, store);
      assert.equal(doc.documentElement.dataset.theme, 'light');
      assert.equal(store.data[THEME_STORAGE_ITEM], 'light');

      // Blocked localStorage works in memory without throwing
      assert.equal(readSavedTheme(blockedStore), null);
      assert.equal(currentTheme(blockedStore, darkSystem), 'dark');
      assert.equal(currentTheme(blockedStore, lightSystem), 'light');
      assert.equal(systemTheme({}), 'light');

      const docBlocked = { documentElement: { dataset: {} } };
      assert.doesNotThrow(() => applyTheme('dark', docBlocked, blockedStore));
      assert.equal(docBlocked.documentElement.dataset.theme, 'dark');

      // Throwing window.localStorage getter must also be caught cleanly
      const originalWindow = globalThis.window;
      try {
        globalThis.window = Object.defineProperty({}, 'localStorage', {
          get() {
            throw new Error('SecurityError: localStorage unavailable');
          },
          configurable: true,
        });
        assert.equal(readSavedTheme(), null);
        assert.equal(currentTheme(), 'light');
        const docRestricted = { documentElement: { dataset: {} } };
        assert.doesNotThrow(() => applyTheme('dark', docRestricted));
        assert.equal(docRestricted.documentElement.dataset.theme, 'dark');
      } finally {
        if (originalWindow === undefined) {
          delete globalThis.window;
        } else {
          globalThis.window = originalWindow;
        }
      }
    });

    it('test_k2_theme_css_and_prepaint_script_support_both_themes', () => {
      assert.ok(fs.existsSync(THEME_CSS_PATH), 'web/src/theme.css must exist');
      const themeCss = stripCssComments(fs.readFileSync(THEME_CSS_PATH, 'utf8'));
      assert.ok(/:root\s*\{/.test(themeCss), 'theme.css must define :root light theme tokens');
      assert.ok(
        /\[data-theme\s*=\s*['"]dark['"]\]/.test(themeCss),
        'theme.css must define [data-theme="dark"] dark theme tokens',
      );
      assert.ok(
        /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/.test(themeCss),
        'theme.css must include @media (prefers-color-scheme: dark) for system preference',
      );

      const themeInitPath = path.join(WEB_DIR, 'public', 'theme-init.js');
      assert.ok(fs.existsSync(themeInitPath), 'public/theme-init.js must exist');
      const initSource = fs.readFileSync(themeInitPath, 'utf8');
      assert.ok(
        initSource.includes(THEME_STORAGE_ITEM),
        'theme-init.js must read the same THEME_STORAGE_ITEM key',
      );
      assert.ok(/try\s*\{/.test(initSource), 'theme-init.js must guard storage reads with try/catch');

      const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
      assert.ok(
        indexHtml.includes('theme-init.js'),
        'index.html must load theme-init.js before app mount',
      );
    });
  });

  describe('K3: Color literals isolated to theme.css and complete design tokens', () => {
    it('test_k3_theme_css_imported_and_defines_required_token_categories', () => {
      assert.ok(fs.existsSync(THEME_CSS_PATH), 'web/src/theme.css must exist');

      const indexCss = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');
      const mainJsx = fs.readFileSync(path.join(SRC_DIR, 'main.jsx'), 'utf8');
      const isImported =
        /@import\s+['"]\.\/theme\.css['"]/.test(indexCss) ||
        /import\s+['"]\.\/theme\.css['"]/.test(mainJsx);
      assert.ok(isImported, 'web/src/theme.css must be imported by src/index.css or src/main.jsx');

      const combinedThemeCss = stripCssComments(readCssWithImports(THEME_CSS_PATH));
      assert.ok(
        /--spac(?:e|ing)[a-z0-9-]*\s*:/i.test(combinedThemeCss),
        'theme.css must define spacing custom properties',
      );
      assert.ok(
        /--radius[a-z0-9-]*\s*:/i.test(combinedThemeCss),
        'theme.css must define border radius custom properties',
      );
      assert.ok(
        /--(?:shadow|lift|ring)[a-z0-9-]*\s*:/i.test(combinedThemeCss),
        'theme.css must define shadow custom properties',
      );
      assert.ok(
        /--font[a-z0-9-]*\s*:[^;]*Inter[^;]*(?:system-ui|sans-serif)/i.test(combinedThemeCss),
        'theme.css must define a font stack with Inter and a system sans-serif fallback',
      );
    });

    it('test_k3_no_raw_hex_or_rgb_color_literals_outside_theme_css', () => {
      assert.ok(fs.existsSync(THEME_CSS_PATH), 'web/src/theme.css must exist');

      const cssFiles = walkFiles(
        SRC_DIR,
        (fullPath, name) => name.endsWith('.css') && path.resolve(fullPath) !== path.resolve(THEME_CSS_PATH),
      );
      const componentAndPageFiles = walkFiles(SRC_DIR, (fullPath, name) => {
        if (!/\.jsx?$/.test(name) || PREVIEW_FILENAMES.has(name)) return false;
        const rel = path.relative(SRC_DIR, fullPath).replace(/\\/g, '/');
        return (
          rel.startsWith('components/') ||
          rel.startsWith('pages/') ||
          rel === 'App.jsx' ||
          name.endsWith('.jsx')
        );
      });

      const hexColorPattern = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-zA-Z_-])/g;
      const funcColorPattern = /\b(?:rgba?|hsla?)\s*\(/gi;

      const violations = [];
      for (const file of [...cssFiles, ...componentAndPageFiles]) {
        const raw = fs.readFileSync(file, 'utf8');
        const stripped = file.endsWith('.css') ? stripCssComments(raw) : stripJsComments(raw);
        const rel = path.relative(WEB_DIR, file);

        for (const match of stripped.matchAll(hexColorPattern)) {
          violations.push(`${rel}: hex color ${match[0]}`);
        }
        for (const match of stripped.matchAll(funcColorPattern)) {
          violations.push(`${rel}: color function ${match[0]}`);
        }
      }

      assert.deepEqual(
        violations,
        [],
        `Color literals are only allowed in web/src/theme.css; found:\n${violations.join('\n')}`,
      );
    });
  });

  describe('K4: WCAG AA contrast (>= 4.5:1) in both light and dark themes', () => {
    it('test_k4_light_and_dark_theme_surfaces_have_distinct_luminance', () => {
      assert.ok(fs.existsSync(THEME_CSS_PATH), 'web/src/theme.css must exist');
      const { light, dark, mediaDark, explicitDarkCount, mediaDarkCount } =
        extractThemeVariableSets(THEME_CSS_PATH);

      assert.ok(explicitDarkCount > 0, 'theme.css must declare dark-theme variables under [data-theme="dark"]');
      assert.ok(
        mediaDarkCount > 0,
        'theme.css must declare dark-theme variables under @media (prefers-color-scheme: dark)',
      );

      const lightCanvas = resolveColorVar('--canvas', light);
      const lightPaper = resolveColorVar('--paper', light);
      assert.ok(
        relativeLuminance(lightCanvas) > 0.7 && relativeLuminance(lightPaper) > 0.7,
        'Light theme --canvas and --paper must be light surfaces',
      );

      for (const [label, vars] of [
        ['[data-theme="dark"]', dark],
        ['prefers-color-scheme: dark', mediaDark],
      ]) {
        const darkCanvas = resolveColorVar('--canvas', vars);
        const darkPaper = resolveColorVar('--paper', vars);
        assert.ok(
          relativeLuminance(darkCanvas) < 0.15 && relativeLuminance(darkPaper) < 0.15,
          `${label}: --canvas and --paper must be dark surfaces`,
        );
        assert.ok(
          relativeLuminance(darkPaper) > relativeLuminance(darkCanvas),
          `${label}: card surface (--paper) must be one tone lighter than page canvas (--canvas)`,
        );
      }
    });

    it('test_k4_core_foreground_background_pairs_meet_wcag_aa_in_both_themes', () => {
      assert.ok(fs.existsSync(THEME_CSS_PATH), 'web/src/theme.css must exist');
      const { light, dark, mediaDark } = extractThemeVariableSets(THEME_CSS_PATH);

      const requiredPairs = [
        ['--ink', '--paper'],
        ['--ink', '--canvas'],
        ['--text', '--paper'],
        ['--text', '--canvas'],
        ['--muted', '--paper'],
        ['--muted', '--canvas'],
        ['--forest', '--paper'],
        ['--forest', '--mist'],
        ['--ok-text', '--paper'],
        ['--ok-text', '--mist'],
        ['--warn-text', '--warn-soft'],
        ['--warn-text', '--paper'],
        ['--stop-text', '--stop-soft'],
        ['--stop-text', '--paper'],
        ['--info', '--paper'],
        ['--on-lime', '--lime'],
        ['--on-dark', '--forest-bg'],
      ];

      const failures = [];
      for (const [themeName, vars] of [
        ['light (:root)', light],
        ['dark ([data-theme="dark"])', dark],
        ['dark (prefers-color-scheme)', mediaDark],
      ]) {
        const paperBackdrop = resolveColorVar('--paper', vars);
        for (const [fgVar, bgVar] of requiredPairs) {
          const bg = resolveColorVar(bgVar, vars, paperBackdrop);
          const fg = resolveColorVar(fgVar, vars, bg);
          const ratio = contrastRatio(fg, bg);
          if (ratio < 4.5) {
            failures.push(`${themeName}: ${fgVar} on ${bgVar} = ${ratio.toFixed(2)}:1 (< 4.5:1)`);
          }
        }
      }

      assert.deepEqual(
        failures,
        [],
        `WCAG AA contrast failures (< 4.5:1):\n${failures.join('\n')}`,
      );
    });
  });

  describe('K5: Responsive layout (375px / 1280px / 1600px) and mobile horizontal Security tabs', () => {
    it('test_k5_responsive_css_guards_against_overflow_and_collapses_security_nav_to_horizontal_tabs', () => {
      const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
      assert.ok(
        /name=["']viewport["'][^>]*width=device-width/i.test(indexHtml),
        'index.html must include a responsive viewport meta tag',
      );

      const allCss = stripCssComments(readAllSrcStylesheets());
      assert.ok(
        /box-sizing\s*:\s*border-box/.test(allCss),
        'Global border-box sizing must be configured to prevent width overflow',
      );
      assert.ok(
        /max-width\s*:\s*(?:1200|1440)px/.test(allCss),
        'Desktop containers must constrain max-width cleanly for 1280px and 1600px viewports',
      );
      assert.ok(
        /overflow-x\s*:\s*auto/.test(allCss) && /max-width\s*:\s*100%/.test(allCss),
        'Wide tables and tab strips must scroll internally without causing horizontal page overflow',
      );
      assert.ok(
        /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/.test(allCss),
        'Stylesheet must respect prefers-reduced-motion: reduce',
      );

      const mediaBlocks = parseTopLevelCssBlocks(allCss).filter((b) =>
        b.prelude.startsWith('@media'),
      );
      const mobileMaxWidthBlocks = mediaBlocks.filter((b) => {
        const m = /max-width\s*:\s*(\d+)px/i.exec(b.prelude);
        return m && Number(m[1]) <= 768;
      });
      assert.ok(
        mobileMaxWidthBlocks.length > 0,
        'Stylesheets must define mobile breakpoint rules (max-width <= 768px) for 375px screens',
      );

      const narrowMediaBodies = mediaBlocks
        .filter((b) => {
          const m = /max-width\s*:\s*(\d+)px/i.exec(b.prelude);
          return m && Number(m[1]) <= 1100;
        })
        .map((b) => b.body)
        .join('\n');

      assert.ok(
        /grid-template-columns\s*:\s*(?:minmax\(0,\s*1fr\)|1fr)/.test(narrowMediaBodies),
        'Multi-column layouts must collapse to a single column on narrow screens',
      );
      assert.ok(
        /display\s*:\s*flex/.test(narrowMediaBodies) &&
          /overflow-x\s*:\s*auto/.test(narrowMediaBodies) &&
          /white-space\s*:\s*nowrap/.test(narrowMediaBodies),
        'Security sidebar must collapse into a horizontally scrollable tab strip on narrow screens',
      );
    });
  });

  describe('K6: Package integrity and zero new dependencies', () => {
    it('test_k6_package_json_unchanged_dependencies_and_scripts', () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'package.json'), 'utf8'));

      assert.deepEqual(
        Object.keys(pkg.dependencies || {}).sort(),
        ['react', 'react-dom'],
        'No new runtime dependencies may be added to web/package.json',
      );

      assert.deepEqual(
        Object.keys(pkg.devDependencies || {}).sort(),
        [
          '@eslint/js',
          '@playwright/test',
          '@types/react',
          '@types/react-dom',
          '@vitejs/plugin-react',
          'eslint',
          'eslint-plugin-react-hooks',
          'eslint-plugin-react-refresh',
          'globals',
          'vite',
        ],
        'No new devDependencies may be added to web/package.json (except @playwright/test from S6-23)',
      );

      assert.equal(pkg.scripts?.lint, 'eslint .');
      assert.equal(pkg.scripts?.build, 'vite build');
      assert.equal(pkg.scripts?.test, 'node --test tests/*.test.js');

      const fontsDir = path.join(WEB_DIR, 'public', 'fonts');
      assert.ok(fs.existsSync(fontsDir), 'Self-hosted fonts directory web/public/fonts must remain');
      const fontFiles = fs.readdirSync(fontsDir).filter((f) => f.endsWith('.woff2'));
      assert.ok(fontFiles.length > 0, 'Self-hosted Inter .woff2 font files must be present');

      const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
      const allCss = readAllSrcStylesheets();
      assert.equal(
        /fonts\.googleapis\.com|fonts\.gstatic\.com/.test(indexHtml + allCss),
        false,
        'App must use self-hosted fonts with system fallback, never external Google Fonts requests',
      );
    });
  });

  describe('K7: Modular architecture (<200-line App.jsx, per-file components, DOM-free logic)', () => {
    it('test_k7_app_jsx_is_under_200_lines', () => {
      const appSource = fs.readFileSync(path.join(SRC_DIR, 'App.jsx'), 'utf8');
      const lineCount = appSource.split(/\r?\n/).length;
      assert.ok(
        lineCount < 200,
        `web/src/App.jsx must be under 200 lines (session + page routing only), currently ${lineCount} lines`,
      );
    });

    it('test_k7_every_required_component_has_its_own_file_and_exports_component', async () => {
      const requiredComponents = [
        ['TopBar'],
        ['Card'],
        ['Banner'],
        ['Badge', 'Pill'],
        ['StatTile'],
        ['Avatar'],
        ['Button'],
        ['Input'],
        ['SideNav'],
        ['StepTrack'],
        ['ScoreBar'],
        ['EmptyState'],
        ['ErrorBox'],
        ['Spinner'],
      ];

      const loaded = {};
      const seenFiles = new Set();

      for (const candidates of requiredComponents) {
        const label = candidates.join('/');
        const filePath = findModuleFile(COMPONENTS_DIR, candidates);
        assert.ok(
          filePath,
          `Expected component file in web/src/components/ for ${label}`,
        );
        assert.equal(
          seenFiles.has(filePath),
          false,
          `Component ${label} must live in its own dedicated file`,
        );
        seenFiles.add(filePath);

        const mod = (await runnerImport(toViteSpecifier(filePath))).module;
        const Comp = pickComponentExport(mod, candidates);
        assert.equal(
          typeof Comp,
          'function',
          `Expected ${path.relative(WEB_DIR, filePath)} to export a React component function`,
        );
        loaded[candidates[0]] = Comp;
      }

      // Smoke-render primitive components with minimal standard props
      const cardHtml = renderToStaticMarkup(React.createElement(loaded.Card, null, 'Card body'));
      assert.ok(cardHtml.includes('Card body'), 'Card must render its children');

      const btnHtml = renderToStaticMarkup(React.createElement(loaded.Button, null, 'Send'));
      assert.ok(btnHtml.includes('<button') && btnHtml.includes('Send'), 'Button must render a <button>');

      const inputHtml = renderToStaticMarkup(
        React.createElement(loaded.Input, { id: 'test-input', value: '', onChange: () => {} }),
      );
      assert.ok(inputHtml.includes('<input'), 'Input must render an <input> element');

      const badgeHtml = renderToStaticMarkup(React.createElement(loaded.Badge, null, 'Masked: 2'));
      assert.ok(badgeHtml.includes('Masked: 2'), 'Badge/Pill must render its label');

      const avatarHtml = renderToStaticMarkup(React.createElement(loaded.Avatar, { name: 'Ali Kaya' }));
      assert.ok(avatarHtml.includes('AK'), 'Avatar must render initials from name ("Ali Kaya" -> "AK")');

      const statHtml = renderToStaticMarkup(
        React.createElement(loaded.StatTile, { label: 'Questions asked', value: 12, note: 'last 24h' }),
      );
      assert.ok(statHtml.includes('Questions asked'), 'StatTile must render its label');

      const scoreHtml = renderToStaticMarkup(
        React.createElement(loaded.ScoreBar, { score: 0.82, threshold: 0.5 }),
      );
      assert.ok(
        scoreHtml.includes('50%') || scoreHtml.includes('0.50'),
        'ScoreBar must display the 0.50 removal threshold marker',
      );
      assert.ok(
        scoreHtml.includes('0.82') || scoreHtml.includes('82%'),
        'ScoreBar must reflect the 0-1 score value',
      );

      const emptyHtml = renderToStaticMarkup(
        React.createElement(loaded.EmptyState, { title: 'Nothing here' }, 'No items yet.'),
      );
      assert.ok(
        emptyHtml.includes('Nothing here') || emptyHtml.includes('No items yet.'),
        'EmptyState must render its title or description',
      );

      const spinnerHtml = renderToStaticMarkup(React.createElement(loaded.Spinner));
      assert.ok(spinnerHtml.length > 0, 'Spinner must render non-empty loading markup');
    });

    it('test_k7_pure_logic_modules_have_no_dom_imports_and_run_without_dom', () => {
      const securitySrc = fs.readFileSync(path.join(SRC_DIR, 'security.js'), 'utf8');
      const themeSrc = fs.readFileSync(path.join(SRC_DIR, 'theme.js'), 'utf8');

      for (const [name, src] of [
        ['security.js', securitySrc],
        ['theme.js', themeSrc],
      ]) {
        assert.equal(
          /from\s+['"]react(?:-dom)?['"]|\.jsx['"]/.test(src),
          false,
          `${name} must stay pure logic without React or JSX imports`,
        );
      }
      assert.equal(
        /\b(?:window|document)\./.test(stripJsComments(securitySrc)),
        false,
        'security.js must not reference window or document',
      );

      // Verify both modules execute cleanly in Node without DOM globals
      assert.equal(typeof globalThis.window, 'undefined');
      assert.equal(typeof globalThis.document, 'undefined');

      assert.deepEqual(normalizeSecuritySummary({ blocked: 1, masked: 2, suspicious: 1, alarm: true }), {
        blocked: 1,
        masked: 2,
        suspicious: 1,
        alarm: true,
      });
      assert.equal(getSuspiciousWarning(1), '1 message was removed for security reasons.');
      assert.equal(getDisplayedQuestion('secret-EXAMPLE', { alarm: true }), '[REDACTED]');
      assert.equal(formatMaskedKinds({ slack_token: 2 }), '2 slack_token');
      assert.deepEqual(groupEventsByRequestId([]), []);
      assert.deepEqual(filterChannels([{ name: 'dev' }, { name: 'genel' }], 'de'), ['dev']);
      assert.equal(tokenizeQuestionChannels('#dev test', ['dev'])[0].color, 'blue');
      assert.equal(truncateMaskedText('short').isTruncated, false);

      assert.equal(readSavedTheme(), null);
      assert.equal(systemTheme(), 'light');
      assert.equal(currentTheme(), 'light');
      assert.equal(nextTheme('light'), 'dark');
      assert.doesNotThrow(() => applyTheme('dark'));
    });
  });

  describe('K8: Keyboard navigation, visible focus, and non-color-only warnings', () => {
    it('test_k8_visible_focus_ring_defined_in_css', () => {
      const allCss = stripCssComments(readAllSrcStylesheets());
      const focusVisibleBlock = /:focus-visible\s*\{([^}]*)\}/.exec(allCss);
      assert.ok(focusVisibleBlock, 'Stylesheets must define a :focus-visible rule for keyboard users');
      assert.ok(
        /outline\s*:\s*(?!none\b|0\b)[^;]+/i.test(focusVisibleBlock[1]) ||
          /box-shadow\s*:\s*(?!none\b)[^;]+/i.test(focusVisibleBlock[1]),
        ':focus-visible must apply a visible outline or focus ring',
      );
      assert.equal(
        /\*\s*:focus\s*\{\s*outline\s*:\s*(?:none|0)\s*;?\s*\}/i.test(allCss),
        false,
        'Global *:focus { outline: none } must not suppress keyboard focus indicators',
      );
    });

    it('test_k8_navigation_tabs_and_buttons_are_keyboard_accessible', async () => {
      const topBarPath = findModuleFile(COMPONENTS_DIR, 'TopBar');
      const sideNavPath = findModuleFile(COMPONENTS_DIR, 'SideNav');
      assert.ok(topBarPath, 'TopBar component file must exist');
      assert.ok(sideNavPath, 'SideNav component file must exist');

      const topBarSrc = stripJsComments(fs.readFileSync(topBarPath, 'utf8'));
      assert.ok(topBarSrc.includes('<header'), 'TopBar must render a semantic <header> landmark');
      assert.ok(topBarSrc.includes('<nav'), 'TopBar must render a semantic <nav> for Chat/Security tabs');
      assert.ok(
        /<button\b|<Button\b|<a\b/.test(topBarSrc),
        'TopBar navigation controls must use keyboard-focusable <button> or <a> elements',
      );
      assert.equal(
        /tabIndex\s*=\s*\{\s*-1\s*\}|tabIndex\s*=\s*["']-1["']/.test(topBarSrc),
        false,
        'TopBar tabs and controls must remain reachable via Tab',
      );

      const sideNavSrc = stripJsComments(fs.readFileSync(sideNavPath, 'utf8'));
      assert.ok(sideNavSrc.includes('<nav'), 'SideNav must render a semantic <nav> landmark');
      assert.ok(
        /<button\b|<Button\b|<a\b/.test(sideNavSrc),
        'SideNav section items must use keyboard-focusable <button> or <a> elements',
      );
      assert.ok(
        /aria-current|aria-selected/.test(sideNavSrc),
        'SideNav must expose the active section via aria-current or aria-selected, not color alone',
      );

      // Rendered theme toggle must be a native <button> with an accessible label and icon
      const { default: App } = (await runnerImport('./src/App.jsx')).module;
      const appHtml = renderToStaticMarkup(React.createElement(App));
      const themeBtnMatch = /<button\b[^>]*aria-label="[^"]*theme[^"]*"[^>]*>[\s\S]*?<\/button>/i.exec(
        appHtml,
      );
      assert.ok(
        themeBtnMatch,
        'Theme toggle must render as a native <button> with an accessible aria-label',
      );
      assert.ok(
        themeBtnMatch[0].includes('<svg'),
        'Theme toggle button must include a sun/moon icon',
      );
    });

    it('test_k8_warnings_and_errors_never_rely_on_color_alone', async () => {
      // 1. ChatAnswerView alarm and suspicious warnings carry icon + text + role="alert"
      const { ChatAnswerView } = (await runnerImport('./src/App.jsx')).module;
      const html = renderToStaticMarkup(
        React.createElement(ChatAnswerView, {
          answerData: {
            request_id: 'warn-check-01',
            status: 'ok',
            answer: 'Summary after filtering.',
            sources: [],
            security: { blocked: 0, masked: 1, suspicious: 2, alarm: true },
          },
        }),
      );

      const alertMatches = [...html.matchAll(/<div\b[^>]*role="alert"[^>]*>[\s\S]*?(?=<div\b[^>]*role=|<div\b[^>]*class="answer-bubble"|$)/gi)];
      assert.ok(alertMatches.length >= 2, 'Both alarm and suspicious warnings must have role="alert"');
      const alarmAlert = alertMatches.find((m) => m[0].includes(SECRET_ALARM_WARNING));
      const suspAlert = alertMatches.find((m) =>
        m[0].includes('2 messages were removed for security reasons.'),
      );
      assert.ok(alarmAlert && alarmAlert[0].includes('<svg'), 'Secret alarm warning must combine icon and text');
      assert.ok(suspAlert && suspAlert[0].includes('<svg'), 'Suspicious warning must combine icon and text');

      // 2. Banner component combines icon + descriptive text + semantic role
      const bannerPath = findModuleFile(COMPONENTS_DIR, 'Banner');
      assert.ok(bannerPath, 'Banner component file must exist');
      const Banner = pickComponentExport(
        (await runnerImport(toViteSpecifier(bannerPath))).module,
        'Banner',
      );
      const bannerHtml = renderToStaticMarkup(
        React.createElement(
          Banner,
          { tone: 'warn', title: 'Security warning' },
          'A suspicious message was removed.',
        ),
      );
      assert.ok(bannerHtml.includes('<svg'), 'Banner must render an icon alongside its message');
      assert.ok(
        bannerHtml.includes('A suspicious message was removed.') ||
          bannerHtml.includes('Security warning'),
        'Banner must render descriptive text',
      );
      assert.ok(
        /role="(?:alert|status)"/.test(bannerHtml),
        'Banner must expose role="alert" or role="status" for assistive technology',
      );

      // 3. ErrorBox component combines icon + text + role="alert"
      const errorBoxPath = findModuleFile(COMPONENTS_DIR, 'ErrorBox');
      assert.ok(errorBoxPath, 'ErrorBox component file must exist');
      const ErrorBox = pickComponentExport(
        (await runnerImport(toViteSpecifier(errorBoxPath))).module,
        'ErrorBox',
      );
      const errorHtml = renderToStaticMarkup(
        React.createElement(ErrorBox, {
          code: 'SECURITY_CHECK_UNAVAILABLE',
          message: 'The security check is not available right now.',
        }),
      );
      assert.ok(errorHtml.includes('<svg'), 'ErrorBox must render an icon alongside the error text');
      assert.ok(
        errorHtml.includes('The security check is not available right now.'),
        'ErrorBox must render the error message text',
      );
      assert.ok(errorHtml.includes('role="alert"'), 'ErrorBox must include role="alert"');

      // 4. StepTrack carries labels/icons for its states rather than bare unlabelled color dots
      const stepTrackPath = findModuleFile(COMPONENTS_DIR, 'StepTrack');
      assert.ok(stepTrackPath, 'StepTrack component file must exist');
      const stepTrackSrc = stripJsComments(fs.readFileSync(stepTrackPath, 'utf8'));
      assert.ok(
        /<svg|<Icon\b/.test(stepTrackSrc),
        'StepTrack must pair step colors with icons or visual indicators',
      );
      assert.ok(
        /label|stepFriendly|aria-label/.test(stepTrackSrc),
        'StepTrack must render human-readable step labels alongside states',
      );
    });
  });
});
