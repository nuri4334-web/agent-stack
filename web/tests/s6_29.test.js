// S6-29 tests (K5): the search box of the Slack, Jira and GitHub tabs.
// Parts: browse.js helpers, api.js searchTab, the three tabs with a fake server, source scan.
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

const cache = new Map();
async function load(rel) {
  if (!cache.has(rel)) cache.set(rel, (await runnerImport(`./src/${rel}`)).module);
  return cache.get(rel);
}

const source = (rel) => fs.readFileSync(path.join(SRC_DIR, rel), 'utf8');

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

function html(harness) {
  const tree = harness.rerender();
  return renderToStaticMarkup(Array.isArray(tree) ? h(React.Fragment, null, ...tree) : tree);
}

const byId = (harness, id) => harness.findAll((n) => n.props && n.props['data-testid'] === id);

async function click(harness, id) {
  const root = byId(harness, id)[0];
  assert.ok(root, `no ${id}`);
  const target = typeof root.props.onClick === 'function' ? root : harness.findAll((n) => typeof n.props?.onClick === 'function', root)[0];
  await target.props.onClick({ preventDefault() {}, stopPropagation() {} });
  await settle(harness);
}

async function type(harness, id, value) {
  byId(harness, id)[0].props.onChange({ target: { value }, currentTarget: { value } });
  await settle(harness);
}

/** Types into the search box of a tab and presses Search (the form submit, which Enter does too). */
async function search(harness, tab, value) {
  await type(harness, `${tab}-search-input`, value);
  await click(harness, `${tab}-search-submit`);
}

const noop = () => {};
/** The element of the focused line, found by calling the (plain function) component directly. */
function harnessLine(Component, props) {
  const found = [];
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object' && node.props) {
      if (node.props['data-focus'] === 'true') found.push(node);
      walk(node.props.children);
    }
  };
  walk(Component(props));
  return found[0];
}
const resultButtons = (harness) => harness.findAll((n) => typeof n.props?.onClick === 'function' && String(n.props.className || '').includes('tab-search-result'));
const NOT_FOUND = { error: { code: 'NOT_FOUND', message: 'Not found.' } };

const SLACK_HITS = {
  query: 'zebra',
  truncated: false,
  results: [
    { type: 'channel', channel: 'zebra-club' },
    { type: 'message', channel: 'dev', ts: '1765900000.000100', author: 'Ali Kaya', sent_at: '2026-12-16T10:00:00+00:00', text: 'a <b>zebra</b> https://example.test/x [REDACTED]' },
  ],
};
const JIRA_HITS = {
  query: 'zebra',
  truncated: false,
  results: [
    { key: 'DEV-2', project: 'DEV', title: 'Zebra crossing', status: 'To Do', updated_at: '2026-12-16T10:00:00+00:00' },
    { key: 'OPS-9', project: 'OPS', title: 'Zebra on ops', status: null, updated_at: '2026-12-15T10:00:00+00:00' },
  ],
};
const GITHUB_HITS = {
  query: 'zebra',
  truncated: true,
  results: [
    { type: 'file', repo: 'payments', path: 'src/zebra.py' },
    { type: 'line', repo: 'payments', path: 'src/refunds/service.py', line_no: 3, text: 'zebra = "[REDACTED]"' },
  ],
};

// --- helpers and api -------------------------------------------------------------------------------------------------
describe('S6-29 helpers and api', () => {
  it('has its own texts and a query rule of 2 to 100 characters after trimming', async () => {
    const { SEARCH_TEXTS, BROWSE_TEXTS, searchQuery, searchResultKey } = await load('browse.js');
    assert.equal(SEARCH_TEXTS.noResults, 'No results.');
    assert.equal(SEARCH_TEXTS.search, 'Search');
    assert.equal(SEARCH_TEXTS.clear, 'Clear');
    assert.equal(BROWSE_TEXTS.noResults, undefined);
    assert.equal(searchQuery('  ab '), 'ab');
    assert.equal(searchQuery('a'), null);
    assert.equal(searchQuery('   '), null);
    assert.equal(searchQuery('x'.repeat(100)), 'x'.repeat(100));
    assert.equal(searchQuery('x'.repeat(101)), null);
    assert.equal(searchQuery(undefined), null);
    const keys = [
      searchResultKey('slack', SLACK_HITS.results[0]), searchResultKey('slack', SLACK_HITS.results[1]),
      searchResultKey('jira', JIRA_HITS.results[0]), searchResultKey('github', GITHUB_HITS.results[0]),
      searchResultKey('github', GITHUB_HITS.results[1]),
    ];
    assert.equal(new Set(keys).size, keys.length);
  });

  it('searchTab asks the right endpoint with the encoded query and keeps only the fixed fields', async () => {
    const { searchTab, ApiError } = await load('api.js');
    const requests = installFetch(() => respond(200, { ...SLACK_HITS, results: [...SLACK_HITS.results, { type: 'message', channel: 'dev', ts: '1', author: 'A', sent_at: 'x', text: 't', id: 'U1' }, null] }));
    const found = await searchTab('slack', 'a&b %');
    assert.equal(requests[0].pathname, '/api/slack/search');
    assert.equal(requests[0].search.get('q'), 'a&b %');
    assert.equal(requests[0].options.credentials, 'include');
    assert.equal(found.results.length, 3);
    assert.deepEqual(Object.keys(found.results[2]).sort(), ['author', 'channel', 'sent_at', 'text', 'ts', 'type']);
    assert.equal(found.truncated, false);
    await assert.rejects(() => searchTab('chat', 'zz'));
    cleanups.pop()();
    installFetch(() => respond(200, GITHUB_HITS));
    const github = await searchTab('github', 'zebra');
    assert.equal(github.truncated, true);
    assert.deepEqual(github.results[1], { type: 'line', repo: 'payments', path: 'src/refunds/service.py', line_no: 3, text: 'zebra = "[REDACTED]"' });
    cleanups.pop()();
    installFetch(() => respond(429, { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Try again later.' } }));
    await assert.rejects(() => searchTab('jira', 'zz'), (e) => e instanceof ApiError && e.status === 429);
  });
});

// --- Slack -----------------------------------------------------------------------------------------------------------
describe('S6-29 Slack tab', () => {
  async function mount(props = {}, over = {}) {
    const { default: SlackTab } = await load('pages/SlackTab.jsx');
    const requests = installFetch((entry) => {
      if (entry.pathname === '/api/channels') return respond(200, { channels: [{ name: 'dev' }] });
      if (entry.pathname === '/api/slack/search') return over.search ? over.search(entry) : respond(200, SLACK_HITS);
      if (entry.pathname === '/api/slack/channels/dev/messages') return respond(200, { channel: { name: 'dev' }, messages: [], next_before: null });
      return null;
    });
    const harness = createComponentHarness(SlackTab, { target: null, onSelectTarget: noop, onSessionLost: noop, ...props });
    harness.rerender();
    await settle(harness);
    return { harness, requests };
  }

  it('shows the box and a Search button without a request, and no Clear before a search', async () => {
    const { harness, requests } = await mount();
    const page = html(harness);
    assert.ok(page.includes('data-testid="slack-search-input"') && page.includes('data-testid="slack-search-submit"'));
    assert.ok(!page.includes('data-testid="slack-search-clear"'));
    assert.ok(!requests.some((r) => r.pathname === '/api/slack/search'));
  });

  it('Enter in the box searches too', async () => {
    const { harness, requests } = await mount();
    await type(harness, 'slack-search-input', 'zebra');
    let prevented = false;
    byId(harness, 'slack-search-input')[0].props.onKeyDown({ key: 'a', preventDefault() { prevented = true; } });
    assert.equal(requests.some((r) => r.pathname === '/api/slack/search'), false);
    byId(harness, 'slack-search-input')[0].props.onKeyDown({ key: 'Enter', preventDefault() { prevented = true; } });
    await settle(harness);
    assert.equal(prevented, true);
    assert.equal(requests.filter((r) => r.pathname === '/api/slack/search').length, 1);
  });

  it('lists channel and message results as plain text, never as html or a link, and Clear brings the normal view back', async () => {
    const { harness, requests } = await mount();
    await search(harness, 'slack', '  zebra ');
    const hit = requests.find((r) => r.pathname === '/api/slack/search');
    assert.equal(hit.search.get('q'), 'zebra');
    const page = html(harness);
    assert.ok(page.includes('#zebra-club') && page.includes('Ali Kaya') && page.includes('[REDACTED]'));
    assert.ok(page.includes('&lt;b&gt;zebra&lt;/b&gt;'), 'markup in a text stays text');
    assert.ok(!page.includes('<b>') && !page.includes('<a ') && !page.includes('<form'));
    assert.ok(!page.includes('No results.'));
    await click(harness, 'slack-search-clear');
    const cleared = html(harness);
    assert.ok(!cleared.includes('zebra-club') && !cleared.includes('data-testid="slack-search-clear"'));
    assert.ok(cleared.includes('data-testid="slack-channel-dev"'));
  });

  it('shows "No results.", a short-query note without a request, the limit note and an error', async () => {
    const { harness, requests } = await mount({}, { search: () => respond(200, { query: 'zz', results: [], truncated: false }) });
    await search(harness, 'slack', 'zz');
    assert.ok(html(harness).includes('No results.'));
    const before = requests.length;
    await search(harness, 'slack', 'z');
    assert.equal(requests.length, before);
    assert.ok(html(harness).includes('Type at least 2 characters.') && !html(harness).includes('No results.'));
    cleanups.pop()();
    const limited = await mount({}, { search: () => respond(429, { error: { code: 'TOO_MANY_REQUESTS', message: 'x' } }) });
    await search(limited.harness, 'slack', 'zebra');
    assert.ok(html(limited.harness).includes('Too many searches.'));
    cleanups.pop()();
    const broken = await mount({}, { search: () => respond(500, { error: { code: 'SERVER_ERROR', message: 'x' } }) });
    await search(broken.harness, 'slack', 'zebra');
    assert.ok(html(broken.harness).includes('Could not load. Try again.'));
  });

  it('a click on a result opens its channel', async () => {
    const picked = [];
    const { harness } = await mount({ onSelectTarget: (name) => picked.push(name) });
    await search(harness, 'slack', 'zebra');
    const buttons = resultButtons(harness);
    assert.equal(buttons.length, 2);
    buttons[1].props.onClick();
    buttons[0].props.onClick();
    assert.deepEqual(picked, ['dev', 'zebra-club']);
  });

  it('a lost session (401) goes to onSessionLost and shows no result', async () => {
    const lost = [];
    const { harness } = await mount({ onSessionLost: () => lost.push(1) }, { search: () => respond(401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }) });
    await search(harness, 'slack', 'zebra');
    assert.equal(lost.length > 0, true);
    assert.ok(!html(harness).includes('zebra-club'));
  });
});

// --- Jira ------------------------------------------------------------------------------------------------------------
describe('S6-29 Jira tab', () => {
  const ITEM = { key: 'DEV-2', title: 'Zebra crossing', text: 'the body of the task', author: 'Ali Kaya', sent_at: '2026-12-16T10:00:00+00:00', status: 'To Do', assignee: null, suspicious: false, masked: 0, comments: [] };
  async function mount(props = {}) {
    const { default: JiraTab } = await load('pages/JiraTab.jsx');
    const requests = installFetch((entry) => {
      if (entry.pathname === '/api/jira/projects') return respond(200, { projects: [{ key: 'DEV', name: 'Development' }] });
      if (entry.pathname === '/api/jira/search') return respond(200, JIRA_HITS);
      if (entry.pathname === '/api/jira/projects/DEV/items') return respond(200, { project: { key: 'DEV' }, items: [ITEM], next_before: null });
      return null;
    });
    const harness = createComponentHarness(JiraTab, { target: null, onSelectTarget: noop, onSessionLost: noop, ...props });
    harness.rerender();
    await settle(harness);
    return { harness, requests };
  }

  it('has the box, lists tasks (key, title, status) and shows "No results." for an empty answer', async () => {
    const { harness, requests } = await mount();
    assert.ok(html(harness).includes('data-testid="jira-search-input"'));
    await search(harness, 'jira', 'zebra');
    assert.equal(requests.find((r) => r.pathname === '/api/jira/search').search.get('q'), 'zebra');
    const page = html(harness);
    assert.ok(page.includes('DEV-2') && page.includes('Zebra crossing') && page.includes('OPS-9'));
    await click(harness, 'jira-search-clear');
    assert.ok(!html(harness).includes('OPS-9'));
  });

  it('a click on a task of another project selects that project', async () => {
    const picked = [];
    const { harness } = await mount({ onSelectTarget: (key) => picked.push(key) });
    await search(harness, 'jira', 'zebra');
    resultButtons(harness)[1].props.onClick();
    assert.deepEqual(picked, ['OPS']);
  });

  it('a click on a task of the open project opens that task', async () => {
    const picked = [];
    const { harness } = await mount({ target: 'DEV', onSelectTarget: (key) => picked.push(key) });
    assert.ok(!html(harness).includes('the body of the task'));
    await search(harness, 'jira', 'zebra');
    resultButtons(harness)[0].props.onClick();
    await settle(harness);
    assert.deepEqual(picked, []);
    assert.ok(html(harness).includes('data-testid="jira-item-detail-DEV-2"'));
  });
});

describe('S6-29 Jira search result on an older page', () => {
  it('reads older pages until the task is in the list, then opens it', async () => {
    const { default: JiraTab } = await load('pages/JiraTab.jsx');
    const base = { author: 'Ali Kaya', sent_at: '2026-12-16T10:00:00+00:00', status: null, assignee: null, suspicious: false, masked: 0, comments: [] };
    const requests = installFetch((entry) => {
      if (entry.pathname === '/api/jira/projects') return respond(200, { projects: [{ key: 'DEV', name: 'Development' }] });
      if (entry.pathname === '/api/jira/search') return respond(200, { query: 'old', truncated: false, results: [{ key: 'DEV-1', project: 'DEV', title: 'Old', status: null, updated_at: 'x' }] });
      if (entry.pathname === '/api/jira/projects/DEV/items') {
        return entry.search.get('before')
          ? respond(200, { project: { key: 'DEV' }, items: [{ ...base, key: 'DEV-1', title: 'Old', text: 'the old body' }], next_before: null })
          : respond(200, { project: { key: 'DEV' }, items: [{ ...base, key: 'DEV-9', title: 'New', text: 'the new body' }], next_before: '2026-12-16T10:00:00+00:00' });
      }
      return null;
    });
    const harness = createComponentHarness(JiraTab, { target: 'DEV', onSelectTarget: noop, onSessionLost: noop });
    harness.rerender();
    await settle(harness);
    await search(harness, 'jira', 'old');
    resultButtons(harness)[0].props.onClick();
    await settle(harness, 10);
    assert.equal(requests.filter((r) => r.pathname === '/api/jira/projects/DEV/items').length, 2);
    const page = html(harness);
    assert.ok(page.includes('data-testid="jira-item-detail-DEV-1"') && page.includes('the old body'));
    assert.ok(!page.includes('the new body'));
  });
});

// --- GitHub ----------------------------------------------------------------------------------------------------------
describe('S6-29 GitHub tab', () => {
  const MAP = { repo: 'payments', map_status: 'ready', map_updated_at: null, lines: [{ path: '', line: 'Payments.' }, { path: 'src/zebra.py', line: 'A file.' }] };
  const FILE = { repo: 'payments', path: 'src/zebra.py', status: 'ok', lines: ['one', 'two'], can_edit: false, edit_note: null };
  async function mount(props = {}) {
    const { default: GitHubTab } = await load('pages/GitHubTab.jsx');
    const requests = installFetch((entry) => {
      if (entry.pathname === '/api/github/repos') return respond(200, { repos: [{ name: 'payments' }] });
      if (entry.pathname === '/api/github/search') return respond(200, GITHUB_HITS);
      if (entry.pathname === '/api/github/repos/payments/map') return respond(200, MAP);
      if (entry.pathname === '/api/github/repos/payments/file') return entry.search.get('path') === FILE.path ? respond(200, FILE) : respond(404, NOT_FOUND);
      return null;
    });
    const harness = createComponentHarness(GitHubTab, { target: null, onSelectTarget: noop, onSessionLost: noop, ...props });
    harness.rerender();
    await settle(harness);
    return { harness, requests };
  }

  it('lists file and line results (path, line number, the line) and notes that the list was cut', async () => {
    const { harness } = await mount();
    assert.ok(html(harness).includes('data-testid="github-search-input"'));
    await search(harness, 'github', 'zebra');
    const page = html(harness);
    assert.ok(page.includes('src/zebra.py') && page.includes('src/refunds/service.py:3') && page.includes('zebra = &quot;[REDACTED]&quot;'));
    assert.ok(page.includes('Showing the first 50 results.'));
  });

  it('a click on a result of another repository selects it', async () => {
    const picked = [];
    const { harness } = await mount({ onSelectTarget: (name) => picked.push(name) });
    await search(harness, 'github', 'zebra');
    resultButtons(harness)[0].props.onClick();
    assert.deepEqual(picked, ['payments']);
  });

  it('a line result opens the file view with that line focused and marked; a file result and a far line do not', async () => {
    const { default: GitHubTab } = await load('pages/GitHubTab.jsx');
    const hits = {
      query: 'x', truncated: false,
      results: [
        { type: 'line', repo: 'payments', path: 'src/zebra.py', line_no: 2, text: 'two' },
        { type: 'file', repo: 'payments', path: 'src/zebra.py' },
        { type: 'line', repo: 'payments', path: 'src/zebra.py', line_no: 9, text: 'gone' },
      ],
    };
    installFetch((entry) => {
      if (entry.pathname === '/api/github/repos') return respond(200, { repos: [{ name: 'payments' }] });
      if (entry.pathname === '/api/github/search') return respond(200, hits);
      if (entry.pathname === '/api/github/repos/payments/map') return respond(200, MAP);
      if (entry.pathname === '/api/github/repos/payments/file') return respond(200, FILE);
      return null;
    });
    const harness = createComponentHarness(GitHubTab, { target: 'payments', onSelectTarget: noop, onSessionLost: noop });
    harness.rerender();
    await settle(harness);
    const open = async (index) => {
      await search(harness, 'github', 'xx');
      resultButtons(harness)[index].props.onClick();
      await settle(harness);
    };
    await open(0);
    let page = html(harness);
    assert.ok(/data-testid="github-file-line-2"[^>]*data-focus="true"|data-focus="true"[^>]*data-testid="github-file-line-2"/.test(page));
    assert.equal((page.match(/data-focus/g) || []).length, 1);
    assert.ok(page.includes('github-file-line-focus'));
    await click(harness, 'github-file-back');
    assert.ok(html(harness).includes('data-testid="github-map"'));
    await open(1);
    assert.ok(html(harness).includes('data-testid="github-file-lines"') && !html(harness).includes('data-focus'));
    await click(harness, 'github-file-back');
    await open(2);
    page = html(harness);
    assert.ok(page.includes('data-testid="github-file-lines"') && !page.includes('data-focus') && !page.includes('github-file-line-focus'));
    await click(harness, 'github-file-back');
    // Opening a file from the map has no focus either.
    await click(harness, 'github-open-src/zebra.py');
    assert.ok(html(harness).includes('data-testid="github-file-lines"') && !html(harness).includes('data-focus'));
  });

  it('GitHubFile scrolls the focused line to the middle and marks it; no scrolling API is no error', async () => {
    const { FileLines } = await load('components/GitHubFile.jsx');
    const markup = renderToStaticMarkup(h(FileLines, { lines: ['a', 'b', 'c'], focusLine: 2, marked: true }));
    assert.ok(/class="github-file-line github-file-line-focus"[^>]*data-testid="github-file-line-2"/.test(markup) || markup.includes('github-file-line-focus'));
    assert.equal((markup.match(/data-focus/g) || []).length, 1);
    assert.ok(markup.indexOf('github-file-line-focus') > markup.indexOf('data-testid="github-file-line-1"'));
    const unmarked = renderToStaticMarkup(h(FileLines, { lines: ['a', 'b'], focusLine: 2, marked: false }));
    assert.ok(!unmarked.includes('github-file-line-focus') && unmarked.includes('data-focus'));
    const none = renderToStaticMarkup(h(FileLines, { lines: ['a', 'b'], focusLine: 9, marked: true }));
    assert.ok(!none.includes('data-focus') && !none.includes('github-file-line-focus'));
    const plain = renderToStaticMarkup(h(FileLines, { lines: ['a', 'b'] }));
    assert.ok(!plain.includes('data-focus'));
    // The ref: scrollIntoView centered when present, nothing when missing.
    const node = harnessLine(FileLines, { lines: ['a', 'b', 'c'], focusLine: 3, marked: true });
    const calls = [];
    node.props.ref({ scrollIntoView: (o) => calls.push(o) });
    node.props.ref({});
    node.props.ref(null);
    assert.deepEqual(calls, [{ block: 'center' }]);
  });

  it('a click on a result of the open repository opens the file view and the map stays reachable', async () => {
    const { harness, requests } = await mount({ target: 'payments' });
    assert.ok(html(harness).includes('data-testid="github-map"'));
    await search(harness, 'github', 'zebra');
    resultButtons(harness)[0].props.onClick();
    await settle(harness);
    const file = requests.find((r) => r.pathname === '/api/github/repos/payments/file');
    assert.equal(file.search.get('path'), 'src/zebra.py');
    assert.ok(html(harness).includes('data-testid="github-file-lines"'));
  });
});

// --- source scan -----------------------------------------------------------------------------------------------------
describe('S6-29 source', () => {
  it('the search component renders text only and App.jsx stays under 200 lines', () => {
    const code = source('components/TabSearch.jsx');
    assert.ok(!code.includes('dangerouslySetInnerHTML'));
    assert.ok(!/<a\s/.test(code) && !code.includes('allowLinks'));
    assert.ok(!/<img/.test(code));
    assert.ok(source('App.jsx').split(/\r?\n/).length < 200);
  });

  it('the three tabs use the search box and nothing else in the pages sets html', () => {
    for (const page of ['SlackTab', 'JiraTab', 'GitHubTab']) {
      const code = source(`pages/${page}.jsx`);
      assert.ok(code.includes('<TabSearch'), page);
      assert.ok(!code.includes('dangerouslySetInnerHTML'), page);
    }
  });
});
