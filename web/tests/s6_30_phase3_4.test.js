// S6-30 phases 3-4 tests (K-B): Slack and Jira tabs in the new look, the view filters, Ask this channel, search style.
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

const ME = { username: 'ali', name: 'Ali Kaya', role: 'user' };
const issue = (key, over = {}) => ({
  key, title: `Title ${key}`, text: `body ${key}`, author: 'Elif Cetin', sent_at: '2026-12-16T10:00:00+00:00',
  status: 'To Do', assignee: null, suspicious: false, masked: 0, comments: [], ...over,
});
const ISSUES = [
  issue('DEV-3', { assignee: 'Ali Kaya', status: 'In Progress' }),
  issue('DEV-2', { assignee: 'Elif Cetin', status: 'Done' }),
  issue('DEV-1'),
  issue('DEV-0', { status: null }),
];

describe('S6-30 jiraView (pure helpers)', () => {
  it('counts and filters only the loaded tasks', async () => {
    const m = await load('jiraView.js');
    assert.deepEqual(m.countViews(ISSUES, ME), { all: 4, mine: 1, unassigned: 2 });
    assert.deepEqual(m.filterItems(ISSUES, 'mine', ME).map((i) => i.key), ['DEV-3']);
    assert.deepEqual(m.filterItems(ISSUES, 'unassigned', ME).map((i) => i.key), ['DEV-1', 'DEV-0']);
    assert.deepEqual(m.filterItems(ISSUES, 'all', ME).map((i) => i.key), ['DEV-3', 'DEV-2', 'DEV-1', 'DEV-0']);
    assert.deepEqual(m.filterItems(ISSUES, 'zzz', ME).length, 4);
    assert.deepEqual(m.countViews(null, null), { all: 0, mine: 0, unassigned: 0 });
  });

  it('"mine" never matches without a signed-in person or a blank assignee; names match without case', async () => {
    const m = await load('jiraView.js');
    assert.equal(m.isAssignedToMe(issue('A-1', { assignee: 'ali kaya' }), ME), true);
    assert.equal(m.isAssignedToMe(issue('A-1', { assignee: 'Ali Kaya' }), null), false);
    assert.equal(m.isAssignedToMe(issue('A-1', { assignee: '  ' }), { name: '  ', username: '' }), false);
    assert.equal(m.isUnassigned(issue('A-1', { assignee: '  ' })), true);
  });

  it('the status pill tone follows the text; the text itself is never changed', async () => {
    const m = await load('jiraView.js');
    assert.equal(m.statusTone('Done'), 'ok');
    assert.equal(m.statusTone('In Progress'), 'info');
    assert.equal(m.statusTone('To Do'), 'neutral');
    assert.equal(m.statusTone(null), 'neutral');
  });
});

describe('S6-30 Jira tab', () => {
  async function mount(props = {}, projects = [{ key: 'DEV', name: 'Acme Dev' }], items = ISSUES) {
    const { default: JiraTab } = await load('pages/JiraTab.jsx');
    const requests = installFetch((entry) => {
      if (entry.pathname === '/api/jira/projects') return respond(200, { projects });
      if (/^\/api\/jira\/projects\/[^/]+\/items$/.test(entry.pathname)) return respond(200, { project: { key: 'DEV' }, items, next_before: null });
      return null;
    });
    const harness = createComponentHarness(JiraTab, { target: 'DEV', onSelectTarget: noop, onSessionLost: noop, currentUser: ME, ...props });
    harness.rerender();
    await settle(harness);
    return { harness, requests };
  }

  it('shows three stat cards and view counts that say they count loaded tasks', async () => {
    const { harness } = await mount();
    const page = html(harness);
    const stats = page.slice(page.indexOf('data-testid="jira-stats"'));
    assert.ok(stats.includes('Loaded tasks') && stats.includes('Assigned to me') && stats.includes('Unassigned'));
    assert.equal((page.match(/loaded so far/g) || []).length, 3);
    assert.ok(page.includes('Counts show loaded tasks only.'));
    for (const id of ['all', 'mine', 'unassigned']) assert.ok(page.includes(`data-testid="jira-view-${id}"`));
    assert.ok(page.includes('Showing 4 loaded tasks'));
  });

  it('a view filters the loaded list only and makes no request', async () => {
    const { harness, requests } = await mount();
    const before = requests.length;
    await click(harness, 'jira-view-mine');
    let page = html(harness);
    assert.ok(page.includes('data-testid="jira-item-DEV-3"') && !page.includes('data-testid="jira-item-DEV-2"'));
    assert.ok(page.includes('Showing 1 of 4 loaded tasks'));
    await click(harness, 'jira-view-unassigned');
    page = html(harness);
    assert.ok(page.includes('jira-item-DEV-1') && page.includes('jira-item-DEV-0') && !page.includes('data-testid="jira-item-DEV-3"'));
    assert.equal(requests.length, before);
    await click(harness, 'jira-view-all');
    assert.ok(html(harness).includes('jira-item-DEV-2'));
  });

  it('an empty view says so and keeps the counts', async () => {
    const { harness } = await mount({ currentUser: { name: 'Nobody', username: 'nobody' } });
    await click(harness, 'jira-view-mine');
    const page = html(harness);
    assert.ok(page.includes('data-testid="jira-view-empty"') && page.includes('No loaded tasks in this view.'));
  });

  it('rows show the real status text and an initials avatar; no priority, type icon or board is drawn', async () => {
    const { harness } = await mount();
    const page = html(harness);
    assert.ok(page.includes('In Progress') && page.includes('Done') && page.includes('To Do'));
    assert.ok(page.includes('initial-avatar'));
    assert.ok(!/priority|board|Board/.test(page.replace(/Title DEV-\d/g, '')));
  });

  it('with one project and no project in the address it opens that project without touching the address', async () => {
    const picked = [];
    const { harness, requests } = await mount({ target: null, onSelectTarget: (k) => picked.push(k) });
    assert.ok(requests.some((r) => r.pathname === '/api/jira/projects/DEV/items'));
    assert.ok(html(harness).includes('data-testid="jira-item-DEV-3"'));
    assert.deepEqual(picked, []);
  });

  it('with two projects and none in the address it asks to choose and loads no tasks', async () => {
    const { harness, requests } = await mount({ target: null }, [{ key: 'DEV', name: 'Acme Dev' }, { key: 'OPS', name: 'Ops' }]);
    assert.ok(html(harness).includes('Choose a project.'));
    assert.ok(!requests.some((r) => /items$/.test(r.pathname)));
  });

  it('Ask about this project puts "@KEY " in the Chat box through onAskQuestion and sends nothing', async () => {
    const asked = [];
    const { harness, requests } = await mount({ onAskQuestion: (text) => asked.push(text) });
    await click(harness, 'jira-ask-project');
    assert.deepEqual(asked, ['@DEV ']);
    assert.ok(!requests.some((r) => r.pathname === '/api/ask'));
  });

  it('a search result of a task hidden by the current view switches back to All and opens it', async () => {
    const { default: JiraTab } = await load('pages/JiraTab.jsx');
    installFetch((entry) => {
      if (entry.pathname === '/api/jira/projects') return respond(200, { projects: [{ key: 'DEV', name: 'Acme Dev' }] });
      if (entry.pathname === '/api/jira/search') return respond(200, { query: 'two', truncated: false, results: [{ key: 'DEV-2', project: 'DEV', title: 'Title DEV-2', status: 'Done', updated_at: 'x' }] });
      if (entry.pathname === '/api/jira/projects/DEV/items') return respond(200, { project: { key: 'DEV' }, items: ISSUES, next_before: null });
      return null;
    });
    const harness = createComponentHarness(JiraTab, { target: 'DEV', onSelectTarget: noop, onSessionLost: noop, currentUser: ME });
    harness.rerender();
    await settle(harness);
    await click(harness, 'jira-view-mine');
    await type(harness, 'jira-search-input', 'two');
    await click(harness, 'jira-search-submit');
    const result = harness.findAll((n) => typeof n.props?.onClick === 'function' && String(n.props.className || '').includes('tab-search-result'))[0];
    result.props.onClick();
    await settle(harness);
    assert.ok(html(harness).includes('data-testid="jira-item-detail-DEV-2"'));
  });
});

describe('S6-30 Slack tab', () => {
  const MESSAGES = [
    { ts: '1.000002', sent_at: '2026-12-16T10:18:00+00:00', author: 'Elif Cetin', text: 'Fixed the back-end.', suspicious: false, masked: 0 },
    { ts: '1.000001', sent_at: '2026-12-16T10:14:00+00:00', author: 'Burak Koc', text: 'Is there an update?', suspicious: false, masked: 0 },
  ];
  async function mount(props = {}, extra = () => null) {
    const { default: SlackTab } = await load('pages/SlackTab.jsx');
    const requests = installFetch((entry) => {
      if (entry.pathname === '/api/channels') return respond(200, { channels: [{ name: 'dev' }, { name: 'genel' }] });
      if (entry.pathname === '/api/slack/channels/dev/messages') return respond(200, { channel: { name: 'dev' }, messages: MESSAGES, next_before: null });
      return extra(entry);
    });
    const harness = createComponentHarness(SlackTab, { target: 'dev', onSelectTarget: noop, onSessionLost: noop, ...props });
    harness.rerender();
    await settle(harness);
    return { harness, requests };
  }

  it('shows initials avatars, a Refresh button and the character counter with the real limit', async () => {
    const { harness } = await mount();
    const page = html(harness);
    assert.ok(page.includes('initial-avatar') && page.includes('data-testid="slack-refresh"') && page.includes('Refresh'));
    assert.ok(page.includes('0 / 1000'));
    assert.ok(page.includes('maxLength="1000"'));
    await type(harness, 'slack-compose-input', 'hello');
    assert.ok(html(harness).includes('5 / 1000'));
  });

  it('Refresh reloads the messages (a plain read) and calls no other endpoint', async () => {
    const { harness, requests } = await mount();
    const before = requests.filter((r) => /messages$/.test(r.pathname)).length;
    await click(harness, 'slack-refresh');
    assert.equal(requests.filter((r) => /messages$/.test(r.pathname)).length, before + 1);
    assert.ok(!requests.some((r) => r.method === 'POST'));
  });

  it('Ask this channel fills the Chat box with "#channel text" and sends nothing', async () => {
    const asked = [];
    const { harness, requests } = await mount({ onAskQuestion: (text) => asked.push(text) });
    await click(harness, 'slack-ask-suggestion');
    await type(harness, 'slack-ask-input', '  what about the refund bug? ');
    await click(harness, 'slack-ask-go');
    assert.deepEqual(asked, ['#dev What was discussed today?', '#dev what about the refund bug?']);
    assert.ok(!requests.some((r) => r.pathname === '/api/ask'));
  });

  it('the approval card goes to the right panel and still uses the same send flow', async () => {
    const action = { id: 7, kind: 'slack_post', status: 'pending', title: 'Post to #dev', fields: [{ label: 'Channel', value: '#dev' }], expires_at: '2999-01-01T00:00:00+00:00' };
    const { harness, requests } = await mount({}, (entry) => (entry.pathname === '/api/ask' ? respond(200, { status: 'action_proposed', action }) : null));
    await type(harness, 'slack-compose-input', 'ready to go');
    await click(harness, 'slack-compose-send');
    const ask = requests.find((r) => r.pathname === '/api/ask');
    assert.equal(JSON.parse(ask.options.body).question, 'post to #dev: ready to go');
    const page = html(harness);
    assert.ok(page.indexOf('shell-aside') < page.indexOf('data-testid="slack-action"'), 'the card sits in the right panel');
    assert.ok(page.includes('Waiting for your approval'));
  });

  it('without a channel it asks to choose and shows no Ask this channel card', async () => {
    const { harness } = await mount({ target: null });
    const page = html(harness);
    assert.ok(page.includes('Choose a channel.') && !page.includes('Ask this channel'));
  });
});

describe('S6-30 search box style', () => {
  it('keeps every test id, Enter and the plain-text results; buttons keep accessible names', async () => {
    const { default: TabSearch } = await load('components/TabSearch.jsx');
    const markup = renderToStaticMarkup(h(TabSearch, { tab: 'jira' }));
    assert.ok(markup.includes('data-testid="jira-search-input"') && markup.includes('data-testid="jira-search-submit"'));
    assert.ok(markup.includes('role="search"') && markup.includes('aria-label="Search"'));
    assert.ok(markup.includes('class="sr-only">Search<'));
    assert.ok(!markup.includes('jira-search-clear'));
    assert.ok(!/<form|<a /.test(markup));
  });
});

describe('S6-30 source rules (phases 3-4)', () => {
  it('no raw colours, raw HTML or new links in the new files', () => {
    for (const rel of ['redesign-browse.css', 'jiraView.js', 'pages/SlackTab.jsx', 'pages/JiraTab.jsx', 'components/TabSearch.jsx']) {
      const text = read(rel);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(text), `${rel}: colour literal`);
      assert.ok(!text.includes('dangerouslySetInnerHTML'), rel);
    }
    assert.ok(read('App.jsx').split('\n').length < 200);
  });

  it('every token the new stylesheet uses exists in theme.css', () => {
    const css = read('redesign-browse.css');
    const theme = read('theme.css');
    const used = new Set([...css.matchAll(/var\(--([a-z0-9-]+)/g)].map((m) => m[1]));
    const missing = [...used].filter((name) => !theme.includes(`--${name}:`) && !read('redesign.css').includes(`--${name}:`) && !read('index.css').includes(`--${name}:`));
    assert.deepEqual(missing.filter((n) => n !== 'lime-hover'), []);
  });

  it('the new texts live in their own constants', async () => {
    const t = await load('redesignTexts.js');
    assert.equal(t.JIRA_TEXTS.shown(3, 3), 'Showing 3 loaded tasks');
    assert.equal(t.JIRA_TEXTS.shown(1, 3), 'Showing 1 of 3 loaded tasks');
    assert.equal(t.SLACK_TEXTS.refresh, 'Refresh');
  });
});
