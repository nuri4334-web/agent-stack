import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(WEB_DIR, 'src');
const cache = new Map();

async function load(rel) {
  if (!cache.has(rel)) {
    const loaded = await runnerImport(`./src/${rel}`);
    cache.set(rel, loaded.module);
  }
  return cache.get(rel);
}

const h = React.createElement;
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('S6-09 router', () => {
  it('parses /slack and /jira with and without a target', async () => {
    const { parseRoute, buildSlackPath, buildJiraPath } = await load('router.js');
    assert.deepEqual(parseRoute('/slack'), {
      page: 'slack', target: null, section: null, requestId: null, inviteToken: null,
    });
    assert.equal(parseRoute('/slack/dev').target, 'dev');
    assert.equal(parseRoute('/slack/dev/').target, 'dev');
    assert.equal(parseRoute('/slack/a%20b').target, 'a b');
    assert.equal(parseRoute('/jira').page, 'jira');
    assert.equal(parseRoute('/jira/DEV').target, 'DEV');
    assert.equal(buildSlackPath(), '/slack');
    assert.equal(buildSlackPath('dev'), '/slack/dev');
    assert.equal(buildJiraPath('DEV'), '/jira/DEV');
    assert.equal(buildJiraPath('a b'), '/jira/a%20b');
  });

  it('gives every other route a target of null', async () => {
    const { parseRoute } = await load('router.js');
    for (const p of ['/', '/security', '/security/people', '/security/requests/x', '/invite/t', '/invite', '/zzz']) {
      assert.equal(parseRoute(p).target, null, p);
    }
  });
});

describe('S6-09 helpers', () => {
  it('textSegments: no links unless allowLinks is exactly true', async () => {
    const { textSegments } = await load('browse.js');
    assert.deepEqual(textSegments('see https://a.example/x', false), [{ type: 'text', value: 'see https://a.example/x' }]);
    assert.deepEqual(textSegments('see https://a.example/x', 'true'), [{ type: 'text', value: 'see https://a.example/x' }]);
    assert.deepEqual(textSegments('', true), []);
  });

  it('textSegments: link rules and exact round trip', async () => {
    const { textSegments } = await load('browse.js');
    const text = 'a HTTPS://X.example/p?q=1, and (http://y.example/z). javascript:alert(1) www.z.com <https://k.example>';
    const segments = textSegments(text, true);
    assert.equal(segments.map((s) => s.value).join(''), text);
    const links = segments.filter((s) => s.type === 'link').map((s) => s.value);
    assert.deepEqual(links.slice(0, 2), ['HTTPS://X.example/p?q=1', 'http://y.example/z']);
    assert.ok(!links.some((l) => /javascript|www\./i.test(l)));
    assert.equal(textSegments('go http:// now', true).some((s) => s.type === 'link'), false);
  });

  it('commands', async () => {
    const { slackPostCommand, jiraTaskCommand, BROWSE_TEXTS } = await load('browse.js');
    assert.equal(slackPostCommand('dev', '  hi there '), 'post to #dev: hi there');
    assert.equal(slackPostCommand('dev', '   '), null);
    assert.equal(slackPostCommand('', 'x'), null);
    assert.equal(jiraTaskCommand('DEV', 'ali', ' Fix it '), 'add a task for +ali in @DEV: Fix it');
    assert.equal(jiraTaskCommand('DEV', 'ali', ''), null);
    assert.equal(jiraTaskCommand('DEV', '', 'x'), null);
    assert.equal(jiraTaskCommand('', 'ali', 'x'), null);
    assert.equal(BROWSE_TEXTS.loadOlder, 'Load older');
    assert.equal(BROWSE_TEXTS.suspicious, 'Suspicious');
  });
});

describe('S6-09 BrowseText and lists', () => {
  it('BrowseText escapes markup and links only when allowed', async () => {
    const { default: BrowseText } = await load('components/BrowseText.jsx');
    const attack = '<img src=x onerror=alert(1)> <b>hi</b> https://ok.example/a.';
    const off = renderToStaticMarkup(h(BrowseText, { text: attack, allowLinks: false }));
    assert.ok(!off.includes('<img') && !off.includes('<b>') && !off.includes('<a '));
    assert.ok(off.includes('&lt;img'));
    const on = renderToStaticMarkup(h(BrowseText, { text: attack, allowLinks: true }));
    assert.ok(on.includes('<a href="https://ok.example/a"'));
    assert.ok(on.includes('rel="noopener noreferrer"') && on.includes('target="_blank"'));
    assert.ok(!on.includes('<img'));
  });

  it('SlackMessageList: badge and links follow the verdict', async () => {
    const { SlackMessageList } = await load('pages/SlackTab.jsx');
    const url = 'https://l.example/x';
    const mk = (ts, suspicious) => ({ ts, sent_at: '2026-12-01T10:00:00+00:00', author: 'Ali', text: `go ${url}`, suspicious, masked: 0 });
    const html = renderToStaticMarkup(h(SlackMessageList, {
      messages: [mk('1.000001', true), mk('2.000001', false), mk('3.000001', null)],
    }));
    assert.ok(html.includes('data-testid="slack-message-1.000001"'));
    assert.equal(html.split('data-testid="suspicious-badge"').length - 1, 1);
    assert.equal(html.split('<a ').length - 1, 1);
    const clean = html.slice(html.indexOf('slack-message-2.000001'), html.indexOf('slack-message-3.000001'));
    assert.ok(clean.includes('<a '));
  });

  it('JiraItemList and JiraItemDetail', async () => {
    const { JiraItemList, JiraItemDetail } = await load('pages/JiraTab.jsx');
    const item = {
      key: 'DEV-1', title: 'Fix', text: 'See https://j.example/y', author: 'Ali', sent_at: '2026-12-01T10:00:00+00:00',
      status: null, assignee: null, suspicious: false, masked: 0,
      comments: [
        { author: 'A', sent_at: '2026-12-02T10:00:00+00:00', text: 'one https://c.example', suspicious: true, masked: 0 },
        { author: 'B', sent_at: '2026-12-03T10:00:00+00:00', text: 'two', suspicious: null, masked: 0 },
      ],
    };
    const list = renderToStaticMarkup(h(JiraItemList, { items: [item, { ...item, key: 'DEV-2', status: 'Done', assignee: 'Ayşe', suspicious: true }], openKey: null }));
    assert.ok(list.includes('data-testid="jira-item-DEV-1"') && list.includes('DEV-2'));
    assert.ok(list.includes('Unassigned') && list.includes('—') && list.includes('Done') && list.includes('Ayşe'));
    assert.equal(list.split('suspicious-badge').length - 1, 1);
    assert.ok(!list.includes('jira-item-detail-'));
    const open = renderToStaticMarkup(h(JiraItemList, { items: [item], openKey: 'DEV-1' }));
    assert.ok(open.includes('jira-item-detail-DEV-1'));
    const detail = renderToStaticMarkup(h(JiraItemDetail, { item }));
    assert.ok(detail.includes('jira-comment-0') && detail.includes('jira-comment-1'));
    assert.equal(detail.split('<a ').length - 1, 1); // the item text only; the suspicious comment has no link
    assert.equal(detail.split('suspicious-badge').length - 1, 1);
  });
});

describe('S6-09 tabs, nav and api', () => {
  it('TopBar shows Chat, Slack, Jira (and Security for admins) in order', async () => {
    const { TopBar } = await load('components/TopBar.jsx');
    const user = { username: 'ali', name: 'Ali', role: 'user' };
    const html = renderToStaticMarkup(h(TopBar, { user, activePage: 'slack' }));
    assert.ok(html.indexOf('>Chat<') < html.indexOf('data-testid="nav-slack"'));
    assert.ok(html.indexOf('nav-slack') < html.indexOf('nav-jira'));
    assert.ok(!html.includes('Security'));
    assert.ok(/nav-slack[^>]*>|aria-current="page"[^>]*data-testid="nav-slack"/.test(html));
    const admin = renderToStaticMarkup(h(TopBar, { user: { ...user, role: 'admin' }, activePage: 'jira' }));
    assert.ok(admin.indexOf('nav-jira') < admin.indexOf('Security'));
  });

  it('SlackTab and JiraTab render a list, a phone select and a prompt', async () => {
    const { default: SlackTab } = await load('pages/SlackTab.jsx');
    const { default: JiraTab } = await load('pages/JiraTab.jsx');
    const slack = renderToStaticMarkup(h(SlackTab, { target: null }));
    assert.ok(slack.includes('data-testid="slack-channel-select"') && slack.includes('Choose a channel.'));
    const slackOpen = renderToStaticMarkup(h(SlackTab, { target: 'dev' }));
    assert.ok(slackOpen.includes('Loading…') && slackOpen.includes('slack-compose-input'));
    assert.ok(slackOpen.includes('data-testid="slack-compose-send"') && slackOpen.includes('disabled'));
    const jira = renderToStaticMarkup(h(JiraTab, { target: 'DEV' }));
    assert.ok(jira.includes('jira-project-select') && jira.includes('jira-new-task') && jira.includes('New task'));
  });

  it('api: URLs, credentials and JSON body', async () => {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      const body = String(url).includes('/refresh')
        ? { started: true }
        : String(url).includes('slack')
          ? { channel: { name: 'dev' }, messages: [{ ts: '1.000001' }], next_before: '1.000001' }
          : { project: { key: 'DEV' }, items: [], next_before: null };
      return { ok: true, status: 202, headers: new Map(), json: async () => body };
    };
    const api = await load('api.js');
    const slack = await api.getSlackMessages('dev', { before: '1700000000.000001', limit: 20 });
    assert.equal(slack.next_before, '1.000001');
    assert.ok(calls[0].url.endsWith('/api/slack/channels/dev/messages?before=1700000000.000001&limit=20'));
    assert.equal(calls[0].init.credentials, 'include');
    await api.getJiraItems('DEV');
    assert.ok(calls[1].url.endsWith('/api/jira/projects/DEV/items'));
    assert.deepEqual(await api.refreshBrowse('slack', 'dev'), { started: true });
    assert.equal(calls[2].init.method, 'POST');
    assert.equal(calls[2].init.body, JSON.stringify({ source: 'slack', target: 'dev' }));
  });

  it('api: 404 and 429 become ApiError with status and retry seconds', async () => {
    globalThis.fetch = async () => ({
      ok: false, status: 429, headers: { get: () => '12' },
      json: async () => ({ error: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Try again later.' } }),
    });
    const api = await load('api.js');
    await assert.rejects(api.refreshBrowse('jira', 'DEV'), (e) => e.status === 429 && e.retryAfterSeconds === 12);
    globalThis.fetch = async () => ({
      ok: false, status: 404, headers: { get: () => null },
      json: async () => ({ error: { code: 'NOT_FOUND', message: 'Not found.' } }),
    });
    await assert.rejects(api.getSlackMessages('x'), (e) => e.status === 404 && e.code === 'NOT_FOUND');
  });
});

describe('S6-09 source rules', () => {
  const files = ['pages/SlackTab.jsx', 'pages/JiraTab.jsx', 'components/BrowseText.jsx', 'browse.js'];
  it('no raw HTML, images or direct writes in the tab files', () => {
    for (const rel of files) {
      const source = fs.readFileSync(path.join(SRC_DIR, rel), 'utf8');
      assert.ok(!source.includes('dangerouslySetInnerHTML'), rel);
      assert.ok(!/<img\b/i.test(source), rel);
      assert.ok(!/chat\.postMessage|slack\.com\/api|atlassian\.net/i.test(source), rel);
    }
  });

  it('CSS: phone rule hides the list and shows the select; no raw colors in the block', () => {
    const css = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');
    const block = css.slice(css.indexOf('S6-09: Slack and Jira tabs'));
    assert.ok(/@media \(max-width: 640px\)[\s\S]*\.browse-targets\s*\{\s*display: none/.test(block));
    assert.ok(/\.browse-select\s*\{\s*display: block/.test(block));
    assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(block));
  });
});
