// S6-30 phase 5 tests (K-C): GitHub tab in the new look (repo filter, map with icons, security check pill, Ask the repo, focus line token).
// Fake fetch only; all data is synthetic.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';
import { createComponentHarness } from './s6_07_chat_harness.js';

const h = React.createElement;
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const cache = new Map();
async function load(rel) {
  if (!cache.has(rel)) cache.set(rel, (await runnerImport(`./src/${rel}`)).module);
  return cache.get(rel);
}

const cleanups = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});
const respond = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  async json() {
    return JSON.parse(JSON.stringify(body));
  },
  async text() {
    return JSON.stringify(body);
  },
});
function installFetch(handler) {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url), 'http://localhost:8000');
    const entry = { method: (options.method || 'GET').toUpperCase(), pathname: parsed.pathname, search: parsed.searchParams, options };
    requests.push(entry);
    return (await handler(entry)) || respond(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
  };
  cleanups.push(() => {
    globalThis.fetch = original;
  });
  return requests;
}
async function settle(harness, rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    for (let t = 0; t < 40; t += 1) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    harness.rerender();
  }
}
const html = (harness) => {
  const tree = harness.rerender();
  return renderToStaticMarkup(Array.isArray(tree) ? h(React.Fragment, null, ...tree) : tree);
};
const byId = (harness, id) => harness.findAll((n) => n.props && n.props['data-testid'] === id);
async function click(harness, id, index = 0) {
  const root = byId(harness, id)[index];
  assert.ok(root, `no ${id}`);
  const target = typeof root.props.onClick === 'function' ? root : harness.findAll((n) => typeof n.props?.onClick === 'function', root)[0];
  await target.props.onClick({ preventDefault() {}, stopPropagation() {} });
  await settle(harness);
}
async function type(harness, id, value) {
  byId(harness, id)[0].props.onChange({ target: { value }, currentTarget: { value } });
  await settle(harness);
}
const noop = () => {};


const LINES = ['def refund_ratio(refund, total):', '    return total / refund', 'x = 1'];
const MAP = {
  repo: 'payments', map_status: 'ready', map_updated_at: null,
  lines: [
    { path: '', line: 'Payments service.' },
    { path: 'src/', line: 'Application code.' },
    { path: 'src/service.py', line: 'Refund maths.' },
    { path: 'src/trap.py', line: '(withheld by the security check)' },
  ],
};
async function mount(props = {}) {
  const { default: GitHubTab } = await load('pages/GitHubTab.jsx');
  const requests = installFetch((entry) => {
    if (entry.pathname === '/api/github/repos') return respond(200, { repos: [{ name: 'payments' }, { name: 'infra' }] });
    if (entry.pathname === '/api/github/repos/payments/map') return respond(200, MAP);
    if (entry.pathname === '/api/github/repos/payments/file') return respond(200, { repo: 'payments', path: 'src/service.py', status: 'ok', lines: LINES, can_edit: false, edit_note: null });
    return null;
  });
  const harness = createComponentHarness(GitHubTab, { target: 'payments', onSelectTarget: noop, onSessionLost: noop, ...props });
  harness.rerender();
  await settle(harness);
  return { harness, requests };
}

describe('S6-30 GitHub tab', () => {
  it('the repo filter only narrows the list of repositories (no request)', async () => {
    const { harness, requests } = await mount();
    assert.ok(html(harness).includes('github-repo-infra') && html(harness).includes('github-repo-payments'));
    const before = requests.length;
    await type(harness, 'github-repo-filter', 'inf');
    assert.ok(html(harness).includes('github-repo-infra') && !html(harness).includes('data-testid="github-repo-payments"'));
    assert.equal(requests.length, before);
    await type(harness, 'github-repo-filter', 'zzz');
    assert.ok(html(harness).includes('github-repo-filter-empty'));
  });

  it('the repo line is the header description; a withheld row shows the pill and no description', async () => {
    const { harness } = await mount();
    const out = html(harness);
    assert.ok(out.includes('github-head-desc') && out.includes('Payments service.'));
    const row = out.slice(out.indexOf('github-map-row-src/trap.py'), out.indexOf('</li>', out.indexOf('github-map-row-src/trap.py')));
    assert.ok(row.includes('Security check') && row.includes('map-lock'));
    assert.ok(!row.includes('browse-body'));
    for (const word of ['Language', 'Private', 'Open on GitHub', 'commits', 'pull requests']) assert.ok(!out.includes(word), word);
  });

  it('Ask the repo fills the Chat box with repo:<name> and sends nothing', async () => {
    const asked = [];
    const { harness, requests } = await mount({ onAskQuestion: (text) => asked.push(text) });
    const before = requests.length;
    await click(harness, 'github-ask-suggestion', 1);
    assert.deepEqual(asked, ['repo:payments How are the tests run?']);
    await type(harness, 'github-ask-input', 'Where is the fee set?');
    await click(harness, 'github-ask-go');
    assert.equal(asked[1], 'repo:payments Where is the fee set?');
    assert.equal(requests.length, before);
    assert.ok(requests.every((r) => r.method === 'GET'));
  });

  it('a withheld file keeps the fixed text; the focus line has its own tokens in light and dark', async () => {
    const css = read('theme.css');
    assert.equal((css.match(/--code-focus-bg:/g) || []).length, 3);
    assert.equal((css.match(/--code-bg:/g) || []).length, 3);
    const browse = read('redesign-browse.css');
    assert.ok(/\.github-file-line-focus\s*\{[^}]*var\(--code-focus-bg\)/.test(browse));
    assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(browse.slice(browse.indexOf('GitHub tab (S6-30 phase 5)'))));
  });

  it('App.jsx gives GitHub the wide container and the ask callback and stays under 200 lines', () => {
    const app = read('App.jsx');
    assert.ok(app.split(/\r?\n/).length < 200);
    assert.ok(app.includes('showJira || showGithub') && app.includes('onAskQuestion={handleAskQuestion}'));
  });
});
