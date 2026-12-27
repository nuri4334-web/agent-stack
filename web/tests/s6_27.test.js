// S6-27 tests (K5): the GitHub tab (repository list + map, read only).
// Parts: router, browse.js helpers, api.js getGithubRepoMap, TopBar entry, GitHubTab with a fake server, source scan.
// All data is synthetic. Nothing goes to a real server: fetch is replaced in every test that needs it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';
import { createComponentHarness } from './s6_07_chat_harness.js';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(WEB_DIR, 'src');
const h = React.createElement;
const NOOP = () => {};

const cache = new Map();
async function load(rel) {
  if (!cache.has(rel)) cache.set(rel, (await runnerImport(`./src/${rel}`)).module);
  return cache.get(rel);
}

function source(rel) {
  return fs.readFileSync(path.join(SRC_DIR, rel), 'utf8');
}

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).map((l) => l.replace(/(^|[^:\\])\/\/.*$/, '$1')).join('\n');
}

function textOf(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

// --- fake fetch ------------------------------------------------------------------------------------------------------
const cleanups = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

function respond(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    async json() {
      return JSON.parse(JSON.stringify(body));
    },
    async text() {
      return JSON.stringify(body);
    },
  };
}

function installFetch(handler) {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url), 'http://localhost:8000');
    const entry = { method: (options.method || 'GET').toUpperCase(), pathname: parsed.pathname, options };
    requests.push(entry);
    return (await handler(entry)) || respond(404, { error: { code: 'NOT_FOUND', message: 'There is no such repository.' } });
  };
  cleanups.push(() => {
    globalThis.fetch = original;
  });
  return requests;
}

const MAP = {
  repo: 'payments',
  map_status: 'ready',
  map_updated_at: '2026-12-17T08:30:00+00:00',
  lines: [
    { path: '', line: 'Payments service: charges and refunds.' },
    { path: 'README.md', line: 'Overview of the service.' },
    { path: 'src/', line: 'Application code.' },
    { path: 'src/refunds/', line: 'Refund handling.' },
    { path: 'src/refunds/service.py', line: '(withheld by the security check)' },
  ],
};

function routes(over = {}) {
  return (entry) => {
    if (entry.pathname === '/api/github/repos') return respond(200, { repos: over.repos ?? [{ name: 'acme-payments' }, { name: 'infra' }] });
    const m = /^\/api\/github\/repos\/([^/]+)\/map$/.exec(entry.pathname);
    if (m) return over.map ? over.map(m[1]) : respond(200, { ...MAP, repo: m[1] });
    return null;
  };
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

async function mount(target, over = {}, props = {}) {
  const { default: GitHubTab } = await load('pages/GitHubTab.jsx');
  const requests = installFetch(routes(over));
  const harness = createComponentHarness(GitHubTab, { target, onSelectTarget: NOOP, onSessionLost: NOOP, ...props });
  harness.rerender();
  await settle(harness);
  return { harness, requests };
}

// --- router and helpers ----------------------------------------------------------------------------------------------
describe('S6-27 router, helpers and api', () => {
  it('routes /github and /github/<name> to the GitHub tab and builds the paths', async () => {
    const { parseRoute, buildGithubPath } = await load('router.js');
    assert.equal(parseRoute('/github').page, 'github');
    assert.equal(parseRoute('/github').target, null);
    assert.equal(parseRoute('/github/acme-payments').target, 'acme-payments');
    assert.equal(parseRoute('/github/acme-payments/').target, 'acme-payments');
    assert.equal(buildGithubPath(), '/github');
    assert.equal(buildGithubPath('a b'), '/github/a%20b');
    assert.equal(parseRoute('/slack/dev').page, 'slack');
    assert.equal(parseRoute('/jira/DEV').page, 'jira');
  });

  it('mapRows puts the repo line aside and derives name, depth and folder flag', async () => {
    const { mapRows } = await load('browse.js');
    const { overview, rows } = mapRows(MAP.lines);
    assert.equal(overview, 'Payments service: charges and refunds.');
    assert.deepEqual(rows.map((r) => [r.path, r.name, r.depth, r.isFolder]), [
      ['README.md', 'README.md', 0, false],
      ['src/', 'src/', 0, true],
      ['src/refunds/', 'refunds/', 1, true],
      ['src/refunds/service.py', 'service.py', 2, false],
    ]);
    assert.deepEqual(mapRows([]), { overview: null, rows: [] });
    assert.deepEqual(mapRows(undefined), { overview: null, rows: [] });
  });

  it('status texts and the ask hint', async () => {
    const { mapStatusText, repoAskHint, GITHUB_TEXTS: T } = await load('browse.js');
    assert.equal(mapStatusText('ready'), null);
    assert.equal(mapStatusText('none'), T.mapNone);
    assert.equal(mapStatusText('building'), T.mapBuilding);
    assert.equal(mapStatusText('error'), T.mapError);
    assert.equal(mapStatusText('something-else'), T.mapNone);
    assert.equal(repoAskHint('payments'), 'Ask about it: repo:payments \u2026');
    assert.equal(T.noRepos, 'No repository you can browse. Connect GitHub first or ask your admin.');
  });

  it('getGithubRepoMap calls the map endpoint with one encoded segment and keeps only the fixed fields', async () => {
    const { getGithubRepoMap, ApiError } = await load('api.js');
    const requests = installFetch(() => respond(200, { ...MAP, extra: 'x', lines: [...MAP.lines, { path: 'a', line: 'b', edited: true }, { bad: 1 }] }));
    const result = await getGithubRepoMap('a/b');
    assert.equal(requests[0].pathname, '/api/github/repos/a%2Fb/map');
    assert.equal(requests[0].options.credentials, 'include');
    assert.deepEqual(Object.keys(result).sort(), ['lines', 'map_status', 'map_updated_at', 'repo']);
    assert.deepEqual(result.lines.at(-1), { path: 'a', line: 'b' });
    assert.equal(result.lines.length, MAP.lines.length + 1);
    cleanups.pop()();
    installFetch(() => respond(404, { error: { code: 'NOT_FOUND', message: 'There is no such repository.' } }));
    await assert.rejects(() => getGithubRepoMap('x'), (e) => e instanceof ApiError && e.status === 404);
    cleanups.pop()();
    installFetch(() => respond(401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }));
    await assert.rejects(() => getGithubRepoMap('x'), (e) => e instanceof ApiError && e.status === 401);
  });
});

describe('S6-27 TopBar', () => {
  it('shows GitHub right after Jira for a user and for an admin, and marks the active page', async () => {
    const { TopBar } = await load('components/TopBar.jsx');
    const user = { username: 'ali', name: 'Ali', role: 'user' };
    const normal = renderToStaticMarkup(h(TopBar, { user, activePage: 'github' }));
    assert.ok(normal.indexOf('data-testid="nav-jira"') < normal.indexOf('data-testid="nav-github"'));
    assert.ok(/aria-current="page"[^>]*data-testid="nav-github"/.test(normal));
    assert.ok(!normal.includes('Security'));
    const admin = renderToStaticMarkup(h(TopBar, { user: { ...user, role: 'admin' }, activePage: 'chat' }));
    assert.ok(admin.indexOf('data-testid="nav-github"') < admin.indexOf('Security'));
    assert.ok(!/aria-current="page"[^>]*data-testid="nav-github"/.test(admin));
  });

  it('clicking GitHub calls onSelectGithub', async () => {
    const { TopBar } = await load('components/TopBar.jsx');
    const clicked = [];
    const harness = createComponentHarness(TopBar, { user: { username: 'ali', name: 'Ali', role: 'user' }, onSelectGithub: () => clicked.push('github') });
    harness.rerender();
    const button = harness.findAll((n) => n.props && n.props['data-testid'] === 'nav-github')[0];
    button.props.onClick();
    assert.deepEqual(clicked, ['github']);
  });
});

// --- the screen ------------------------------------------------------------------------------------------------------
describe('S6-27 GitHubTab (fake server)', () => {
  it('without a repository it lists the repositories (desktop list and phone select) and asks to choose', async () => {
    const { harness, requests } = await mount(null);
    const out = html(harness);
    assert.ok(out.includes('data-testid="github-repo-acme-payments"') && out.includes('data-testid="github-repo-infra"'));
    const select = /<select[^>]*data-testid="github-repo-select"[\s\S]*?<\/select>/.exec(out)?.[0] || '';
    assert.ok(select.includes('acme-payments') && select.includes('infra'));
    assert.ok(textOf(out).includes('Choose a repository.'));
    assert.equal(requests.filter((r) => r.pathname.endsWith('/map')).length, 0, 'no map is requested before a choice');
  });

  it('choosing a repository (list or select) calls onSelectTarget', async () => {
    const chosen = [];
    const { harness } = await mount(null, {}, { onSelectTarget: (name) => chosen.push(name) });
    const item = harness.findAll((n) => n.props && n.props['data-testid'] === 'github-repo-infra')[0];
    item.props.onClick();
    const select = harness.findAll((n) => n.props && n.props['data-testid'] === 'github-repo-select')[0];
    select.props.onChange({ target: { value: 'acme-payments' } });
    assert.deepEqual(chosen, ['infra', 'acme-payments']);
  });

  it('an empty list shows the card text', async () => {
    const { harness } = await mount(null, { repos: [] });
    assert.ok(textOf(html(harness)).includes('No repository you can browse. Connect GitHub first or ask your admin.'));
  });

  it('a failed list shows an error with a retry that loads it again', async () => {
    const { default: GitHubTab } = await load('pages/GitHubTab.jsx');
    let fail = true;
    const requests = installFetch((entry) => {
      if (entry.pathname === '/api/github/repos') return fail ? respond(500, { error: { code: 'INTERNAL_ERROR', message: 'x' } }) : respond(200, { repos: [{ name: 'infra' }] });
      return null;
    });
    const harness = createComponentHarness(GitHubTab, { target: null, onSelectTarget: NOOP, onSessionLost: NOOP });
    harness.rerender();
    await settle(harness);
    assert.ok(textOf(html(harness)).includes('Could not load. Try again.'));
    fail = false;
    harness.findAll((n) => n.type === 'button' && n.props.onClick && textOf(renderToStaticMarkup(h('i', null, n.props.children))) === 'Try again')[0].props.onClick();
    await settle(harness);
    assert.ok(html(harness).includes('github-repo-infra'));
    assert.equal(requests.filter((r) => r.pathname === '/api/github/repos').length, 2);
  });

  it('a ready map shows the hint, the repo line first, then folders and files in order, withheld line as is', async () => {
    const { harness, requests } = await mount('acme-payments');
    const out = html(harness);
    const text = textOf(out);
    assert.ok(requests.some((r) => r.pathname === '/api/github/repos/acme-payments/map'));
    assert.ok(text.includes('Ask about it: repo:acme-payments \u2026'));
    assert.ok(out.indexOf('github-map-overview') < out.indexOf('github-map-row-README.md'));
    assert.ok(text.includes('Payments service: charges and refunds.'));
    const order = ['README.md', 'src/', 'src/refunds/', 'src/refunds/service.py'].map((p) => out.indexOf(`github-map-row-${p}"`));
    assert.deepEqual([...order].sort((a, b) => a - b), order);
    assert.ok(order.every((i) => i > 0));
    assert.ok(text.includes('(withheld by the security check)'));
    assert.ok(text.includes('Updated '));
    assert.ok(!out.includes('github-map-status'));
    assert.ok(/padding-left:32px/.test(out), 'the file inside src/refunds/ is indented two levels');
  });

  it('text in a map line stays plain text (no link, no tag, no image)', async () => {
    const line = 'See <b>bold</b> <img src=x onerror=alert(1)> https://example.invalid/x [md](https://example.invalid)';
    const { harness } = await mount('infra', { map: () => respond(200, { repo: 'infra', map_status: 'ready', map_updated_at: null, lines: [{ path: '', line }, { path: 'a.py', line }] }) });
    const out = html(harness);
    assert.ok(!out.includes('<b>bold') && !out.includes('<img') && !out.includes('<a '));
    assert.ok(textOf(out).includes('<b>bold</b>'));
  });

  for (const [status, text] of [
    ['none', 'The map of this repository is not ready yet.'],
    ['building', 'The map of this repository is being built. Check back in a few minutes.'],
    ['error', 'The map of this repository could not be built. Ask your admin.'],
  ]) {
    it(`map_status ${status} shows a plain status text and no lines`, async () => {
      const { harness } = await mount('infra', { map: () => respond(200, { repo: 'infra', map_status: status, map_updated_at: null, lines: [] }) });
      const out = html(harness);
      assert.ok(out.includes('data-testid="github-map-status"') && textOf(out).includes(text));
      assert.ok(!out.includes('data-testid="github-map"') && !out.includes('github-map-empty'));
    });
  }

  it('a ready map without lines says so', async () => {
    const { harness } = await mount('infra', { map: () => respond(200, { repo: 'infra', map_status: 'ready', map_updated_at: null, lines: [] }) });
    assert.ok(html(harness).includes('github-map-empty') && textOf(html(harness)).includes('This map has no lines yet.'));
  });

  it('a 404 shows "This is not available." and no map', async () => {
    const { harness } = await mount('vault', { map: () => respond(404, { error: { code: 'NOT_FOUND', message: 'There is no such repository.' } }) });
    const out = html(harness);
    assert.ok(textOf(out).includes('This is not available.'));
    assert.ok(!out.includes('data-testid="github-map"') && !out.includes('github-hint'));
  });

  it('a server error shows a retry that loads the map again', async () => {
    let fail = true;
    const { harness, requests } = await mount('infra', { map: () => (fail ? respond(500, { error: { code: 'INTERNAL_ERROR', message: 'x' } }) : respond(200, MAP)) });
    assert.ok(textOf(html(harness)).includes('Could not load. Try again.'));
    fail = false;
    harness.findAll((n) => n.props && n.props['data-testid'] === 'github-retry')[0].props.onClick();
    await settle(harness);
    assert.ok(html(harness).includes('data-testid="github-map"'));
    assert.equal(requests.filter((r) => r.pathname.endsWith('/map')).length, 2);
  });

  it('a 401 on the map calls onSessionLost', async () => {
    let lost = 0;
    await mount('infra', { map: () => respond(401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }) }, { onSessionLost: () => { lost += 1; } });
    assert.equal(lost, 1);
  });

  it('the tab only reads: no request other than GET', async () => {
    const { requests, harness } = await mount('acme-payments');
    assert.ok(html(harness).includes('github-map'));
    assert.ok(requests.every((r) => r.method === 'GET'));
    // The only text box on the tab is the growing "Ask the repo" box (S7-02); nothing to edit, no form.
    const boxes = html(harness).match(/<textarea[^>]*>/g) || [];
    assert.ok(boxes.every((box) => box.includes('data-testid="github-ask-input"')));
    assert.ok(!html(harness).includes('<form'));
  });
});

// --- source scan and style -------------------------------------------------------------------------------------------
describe('S6-27 source scan', () => {
  it('the tab file has no dangerouslySetInnerHTML, innerHTML, images or anchors, and no hard-coded colors', () => {
    const tab = stripComments(source('pages/GitHubTab.jsx'));
    assert.ok(!/dangerouslySetInnerHTML|innerHTML|<img|<a[\s>]|#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(tab));
    assert.ok(!/method:\s*'(POST|PUT|PATCH|DELETE)'/i.test(tab) && !tab.includes('askQuestion'));
  });

  it('the new styles use only theme variables', () => {
    const css = source('index.css');
    const block = css.slice(css.indexOf('S6-27: GitHub tab map rows'), css.indexOf('S6-27: GitHub tab map rows') + 700);
    assert.ok(block.includes('.browse-map-row'));
    assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(block));
  });

  it('App wires the tab: route page github shows GitHubTab and the nav entry', () => {
    const app = stripComments(source('App.jsx'));
    for (const word of ['GitHubTab', 'onSelectGithub', 'buildGithubPath', "route.page === 'github'"]) {
      assert.ok(app.includes(word), word);
    }
  });
});
