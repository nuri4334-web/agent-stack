// S6-28b tests (S6-K38): collapsible folders in the GitHub repo map. Fake fetch only; all data is synthetic.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';
import { createComponentHarness } from './s6_07_chat_harness.js';

const h = React.createElement;
const cache = new Map();
async function load(rel) {
  if (!cache.has(rel)) cache.set(rel, (await runnerImport(`./src/${rel}`)).module);
  return cache.get(rel);
}

const cleanups = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

function respond(status, body) {
  return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, async json() { return JSON.parse(JSON.stringify(body)); } };
}

function installFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url), 'http://localhost:8000');
    return (await handler({ method: (options.method || 'GET').toUpperCase(), pathname: parsed.pathname, search: parsed.searchParams })) || respond(404, { error: { code: 'NOT_FOUND', message: 'x' } });
  };
  cleanups.push(() => { globalThis.fetch = original; });
}

async function settle(harness, rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    for (let t = 0; t < 40; t += 1) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    harness.rerender();
  }
}

function html(harness) {
  const tree = harness.rerender();
  return renderToStaticMarkup(Array.isArray(tree) ? h(React.Fragment, null, ...tree) : tree);
}

const byId = (harness, id) => harness.findAll((n) => n.props && n.props['data-testid'] === id);

async function click(harness, id) {
  const root = byId(harness, id)[0];
  assert.ok(root, `no ${id}`);
  await root.props.onClick({ preventDefault() {}, stopPropagation() {} });
  await settle(harness);
}

const has = (harness, path) => html(harness).includes(`data-testid="github-map-row-${path}"`);

function smallMap() {
  return [
    { path: '', line: 'Overview.' },
    { path: 'README.md', line: 'Readme.' },
    { path: 'src/', line: 'Code.' },
    { path: 'src/app/', line: 'App.' },
    { path: 'src/app/main.py', line: 'Main.' },
    { path: 'src/util.py', line: 'Util.' },
    { path: 'docs/', line: 'Docs.' },
    { path: 'docs/guide.md', line: 'Guide.' },
  ];
}

function bigMap() {
  const lines = [{ path: '', line: 'Overview.' }, { path: 'src/', line: 'Code.' }, { path: 'src/app/', line: 'App.' }, { path: 'src/app/main.py', line: 'Main.' }];
  for (let i = 0; i < 32; i += 1) lines.push({ path: `top${String(i).padStart(2, '0')}.py`, line: `Top ${i}.` });
  return lines;
}

function routes(lines, extra = {}) {
  return (entry) => {
    if (entry.pathname === '/api/github/repos') return respond(200, { repos: [{ name: 'payments' }] });
    if (entry.pathname === '/api/github/repos/payments/map') return respond(200, { repo: 'payments', map_status: 'ready', map_updated_at: null, lines });
    if (entry.pathname === '/api/github/repos/payments/file') {
      return respond(200, { repo: 'payments', path: entry.search.get('path'), status: 'ok', lines: ['x = 1'], can_edit: false, edit_note: null });
    }
    return extra.other ? extra.other(entry) : null;
  };
}

async function mount(lines) {
  const { default: GitHubTab } = await load('pages/GitHubTab.jsx');
  installFetch(routes(lines));
  const harness = createComponentHarness(GitHubTab, { target: 'payments', onSelectTarget: () => {}, onSessionLost: () => {} });
  harness.rerender();
  await settle(harness);
  return harness;
}

describe('S6-28b helpers', () => {
  it('defaultExpanded: all folders open for at most 30 rows, none for more', async () => {
    const { defaultExpanded, mapRows, MAP_AUTO_EXPAND_MAX } = await load('browse.js');
    assert.equal(MAP_AUTO_EXPAND_MAX, 30);
    assert.deepEqual([...defaultExpanded(mapRows(smallMap()).rows)].sort(), ['docs/', 'src/', 'src/app/']);
    assert.equal(defaultExpanded(mapRows(bigMap()).rows).size, 0);
    const thirty = Array.from({ length: 30 }, (_, i) => ({ path: i === 0 ? 'd/' : `d/f${i}.py`, line: 'x' }));
    assert.equal(defaultExpanded(mapRows(thirty).rows).size, 1);
    assert.equal(defaultExpanded(mapRows([...thirty, { path: 'd/extra.py', line: 'x' }]).rows).size, 0);
  });

  it('visibleMapRows hides everything under a collapsed folder, nested ones included', async () => {
    const { visibleMapRows, mapRows } = await load('browse.js');
    const { rows } = mapRows(smallMap());
    const paths = (open) => visibleMapRows(rows, new Set(open)).map((r) => r.path);
    assert.deepEqual(paths([]), ['README.md', 'src/', 'docs/']);
    assert.deepEqual(paths(['src/']), ['README.md', 'src/', 'src/app/', 'src/util.py', 'docs/']);
    assert.deepEqual(paths(['src/', 'src/app/']), ['README.md', 'src/', 'src/app/', 'src/app/main.py', 'src/util.py', 'docs/']);
    assert.deepEqual(paths(['src/app/']), ['README.md', 'src/', 'docs/'], 'an open folder inside a closed one stays hidden');
  });

  it('a file below a folder that has no row of its own is always visible', async () => {
    const { visibleMapRows, mapRows } = await load('browse.js');
    const { rows } = mapRows([{ path: 'lib/a.py', line: 'x' }]);
    assert.equal(visibleMapRows(rows, new Set()).length, 1);
  });
});

describe('S6-28b map folders', () => {
  it('a small map (30 rows or fewer) starts fully expanded with aria-expanded true', async () => {
    const harness = await mount(smallMap());
    for (const path of ['src/app/main.py', 'src/util.py', 'docs/guide.md', 'README.md']) assert.ok(has(harness, path), path);
    assert.equal(byId(harness, 'github-toggle-src/')[0].props['aria-expanded'], true);
    assert.equal(byId(harness, 'github-toggle-src/app/')[0].props['aria-expanded'], true);
  });

  it('a big map starts with the folders collapsed: only the repo line and top-level rows are visible', async () => {
    const harness = await mount(bigMap());
    assert.ok(has(harness, 'src/') && has(harness, 'top00.py'));
    assert.ok(!has(harness, 'src/app/') && !has(harness, 'src/app/main.py'));
    assert.equal(byId(harness, 'github-toggle-src/')[0].props['aria-expanded'], false);
    assert.ok(html(harness).includes('data-testid="github-map-overview"'));
  });

  it('toggling a folder shows and hides its rows; a nested folder stays as it was', async () => {
    const harness = await mount(bigMap());
    await click(harness, 'github-toggle-src/');
    assert.ok(has(harness, 'src/app/') && !has(harness, 'src/app/main.py'));
    assert.equal(byId(harness, 'github-toggle-src/')[0].props['aria-expanded'], true);
    await click(harness, 'github-toggle-src/app/');
    assert.ok(has(harness, 'src/app/main.py'));
    await click(harness, 'github-toggle-src/');
    assert.ok(!has(harness, 'src/app/') && !has(harness, 'src/app/main.py'));
    await click(harness, 'github-toggle-src/');
    assert.ok(has(harness, 'src/app/main.py'), 'the nested folder was still open');
  });

  it('Expand all and Collapse all', async () => {
    const harness = await mount(bigMap());
    await click(harness, 'github-expand-all');
    assert.ok(has(harness, 'src/app/main.py'));
    assert.equal(byId(harness, 'github-toggle-src/app/')[0].props['aria-expanded'], true);
    await click(harness, 'github-collapse-all');
    assert.ok(!has(harness, 'src/app/') && has(harness, 'src/') && has(harness, 'top31.py'));
    const small = await mount(smallMap());
    await click(small, 'github-collapse-all');
    assert.ok(!has(small, 'src/util.py') && !has(small, 'docs/guide.md') && has(small, 'README.md'));
  });

  it('the expanded state is kept after opening a file and coming back', async () => {
    const harness = await mount(bigMap());
    await click(harness, 'github-toggle-src/');
    await click(harness, 'github-toggle-src/app/');
    await click(harness, 'github-open-src/app/main.py');
    assert.ok(html(harness).includes('data-testid="github-file"') && !html(harness).includes('data-testid="github-map"'));
    await click(harness, 'github-file-back');
    assert.ok(has(harness, 'src/app/main.py'));
    assert.equal(byId(harness, 'github-toggle-src/')[0].props['aria-expanded'], true);
    assert.equal(byId(harness, 'github-toggle-src/app/')[0].props['aria-expanded'], true);
  });

  it('file rows still open the file view; folder rows are toggles, not file buttons; the names stay plain text', async () => {
    const harness = await mount([{ path: '', line: 'O' }, { path: 'a/', line: '<b>x</b> https://example.invalid' }, { path: 'a/f.py', line: 'F' }]);
    const out = html(harness);
    assert.ok(out.includes('data-testid="github-open-a/f.py"') && !out.includes('data-testid="github-open-a/"'));
    assert.ok(out.includes('data-testid="github-toggle-a/"') && !out.includes('<b>x') && !out.includes('<a '));
  });

  it('with no folder there are no Expand all / Collapse all buttons', async () => {
    const harness = await mount([{ path: '', line: 'O' }, { path: 'a.py', line: 'A' }]);
    assert.ok(!html(harness).includes('github-expand-all'));
  });
});
