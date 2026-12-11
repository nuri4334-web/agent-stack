// S6-02 screen tests: Repositories tab, Connect GitHub card, API helpers, routes.
// Written from S6-02-TEKNIK-ARAYUZ section 12 before the code exists. No network, no DOM library: components are
// rendered with renderToStaticMarkup, and click handlers are found by expanding the element tree (no hooks needed).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(TESTS_DIR, '..', 'src');

const moduleCache = new Map();

async function loadSrcModule(relFromSrc) {
  const absPath = path.join(SRC_DIR, relFromSrc);
  assert.ok(fs.existsSync(absPath), `Expected module web/src/${relFromSrc} to exist`);
  if (!moduleCache.has(absPath)) {
    const loaded = await runnerImport(`./src/${relFromSrc}`);
    moduleCache.set(absPath, loaded.module);
  }
  return moduleCache.get(absPath);
}

function decodeHtml(html) {
  return html
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

function render(Component, props) {
  return decodeHtml(renderToStaticMarkup(React.createElement(Component, props)));
}

/** Plain text of markup, tags removed. */
function textOf(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The buttons of a markup string: [{ text, disabled }]. */
function buttonsOf(html) {
  const found = [];
  for (const match of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    found.push({ text: textOf(match[2]), disabled: /\bdisabled(=|\s|$)/.test(match[1]), attrs: match[1] });
  }
  return found;
}

/** Expands function components (no hooks) to host elements; returns a flat list of elements. */
function expand(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) {
    node.forEach((child) => expand(child, out));
    return out;
  }
  if (typeof node !== 'object' || !node.type) return out;
  if (typeof node.type === 'function') {
    const props = node.props || {};
    return expand(node.type(props), out);
  }
  if (node.type === React.Fragment) return expand(node.props.children, out);
  out.push(node);
  return expand(node.props && node.props.children, out);
}

function elementText(element) {
  const parts = [];
  (function walk(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return;
    if (typeof node === 'string' || typeof node === 'number') parts.push(String(node));
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node.props) {
      if (typeof node.type === 'function') {
        try {
          walk(node.type(node.props));
          return;
        } catch {
          // fall through to the plain children
        }
      }
      walk(node.props.children);
    }
  })(element);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

const PAYMENTS = {
  repo_id: '5001',
  full_name: 'acme-test/payments',
  status: 'allowed',
  map_status: 'none',
  map_updated_at: null,
  files: 0,
  skipped: 0,
  collaborators: 4,
};
const INFRA = { ...PAYMENTS, repo_id: '5002', full_name: 'acme-test/infra', status: 'excluded', collaborators: 3 };

function resource(overrides = {}) {
  return {
    status: 'ok',
    error: null,
    data: {
      configured: true,
      org: 'acme-test',
      last_sync: null,
      blocked_count: 0,
      repos: [PAYMENTS, INFRA],
      ...overrides,
    },
  };
}

async function reposTab() {
  const mod = await loadSrcModule('pages/security/Repositories.jsx');
  assert.equal(typeof mod.ReposTab, 'function', 'Repositories.jsx must export ReposTab');
  assert.equal(mod.default, mod.ReposTab, 'ReposTab must also be the default export');
  return mod.ReposTab;
}

describe('S6-02 Repositories tab', () => {
  it('shows full name, status badge, collaborators and the right button per repo', async () => {
    const ReposTab = await reposTab();
    const html = render(ReposTab, { repos: resource(), onAdd() {}, onRemove() {} });
    const text = textOf(html);
    assert.ok(text.includes('acme-test/payments'));
    assert.ok(text.includes('acme-test/infra'));
    assert.ok(text.includes('Allowed'), 'status allowed -> badge text Allowed');
    assert.ok(text.includes('Not added'), 'status excluded -> badge text Not added');
    assert.ok(!text.includes('excluded'), 'the raw status word is not shown');
    assert.ok(text.includes('4') && text.includes('3'), 'collaborator counts are shown');
    const texts = buttonsOf(html).map((b) => b.text);
    assert.equal(texts.filter((t) => t === 'Remove').length, 1, 'one Remove (the allowed repo)');
    assert.equal(texts.filter((t) => t === 'Add').length, 1, 'one Add (the not added repo)');
  });

  it('no button is disabled when nothing is busy', async () => {
    const ReposTab = await reposTab();
    const html = render(ReposTab, { repos: resource(), onAdd() {}, onRemove() {}, busyRepoId: null });
    const buttons = buttonsOf(html).filter((b) => b.text === 'Add' || b.text === 'Remove');
    assert.equal(buttons.length, 2);
    assert.ok(buttons.every((b) => !b.disabled));
  });

  it('disables only the button of the busy repo', async () => {
    const ReposTab = await reposTab();
    for (const [busy, expectedText] of [
      ['5001', 'Remove'],
      ['5002', 'Add'],
    ]) {
      const html = render(ReposTab, { repos: resource(), onAdd() {}, onRemove() {}, busyRepoId: busy });
      const buttons = buttonsOf(html).filter((b) => b.text === 'Add' || b.text === 'Remove');
      const disabled = buttons.filter((b) => b.disabled);
      assert.equal(disabled.length, 1, `exactly one disabled button for busy ${busy}`);
      assert.equal(disabled[0].text, expectedText);
    }
  });

  it('Add and Remove call the handlers with the repo id', async () => {
    const ReposTab = await reposTab();
    const added = [];
    const removed = [];
    const tree = ReposTab({
      repos: resource(),
      onAdd: (id) => added.push(id),
      onRemove: (id) => removed.push(id),
    });
    const clickable = expand(tree).filter((el) => typeof el.props.onClick === 'function');
    const add = clickable.find((el) => elementText(el) === 'Add');
    const remove = clickable.find((el) => elementText(el) === 'Remove');
    assert.ok(add && remove, 'an Add and a Remove button with onClick');
    add.props.onClick();
    remove.props.onClick();
    assert.deepEqual(added, ['5002']);
    assert.deepEqual(removed, ['5001']);
  });

  it('shows the blocked count as text, singular and plural, never an id or a name', async () => {
    const ReposTab = await reposTab();
    // fields the spec does not know are never rendered (a server mistake must not reach the screen)
    const leaky = { blocked_ids: ['8800123'], blocked: [{ full_name: 'acme-test/vault', repo_id: '8800123' }] };
    const leak = textOf(render(ReposTab, { repos: resource({ blocked_count: 2, ...leaky }), onAdd() {}, onRemove() {} }));
    assert.ok(!leak.includes('vault') && !leak.includes('8800123'), 'no name and no id of a blocked repo');
    assert.ok(leak.includes('2 blocked repositories'));
    const one = textOf(render(ReposTab, { repos: resource({ blocked_count: 1 }), onAdd() {}, onRemove() {} }));
    assert.ok(one.includes('1 blocked repository'));
    assert.ok(!one.includes('1 blocked repositories'));
    const many = textOf(render(ReposTab, { repos: resource({ blocked_count: 3 }), onAdd() {}, onRemove() {} }));
    assert.ok(many.includes('3 blocked repositories'));
    const none = textOf(render(ReposTab, { repos: resource({ blocked_count: 0 }), onAdd() {}, onRemove() {} }));
    assert.ok(!/blocked repositor/.test(none), 'no blocked text when the count is 0');
  });

  it('says GitHub is not set up and shows no buttons when not configured', async () => {
    const ReposTab = await reposTab();
    const html = render(ReposTab, {
      repos: resource({ configured: false, org: '', repos: [] }),
      onAdd() {},
      onRemove() {},
    });
    assert.ok(textOf(html).includes('GitHub is not set up on the server.'));
    assert.equal(buttonsOf(html).filter((b) => b.text === 'Add' || b.text === 'Remove').length, 0);
  });

  it('not configured wins even if the data still lists repos', async () => {
    const ReposTab = await reposTab();
    const html = render(ReposTab, {
      repos: resource({ configured: false }),
      onAdd() {},
      onRemove() {},
    });
    assert.ok(textOf(html).includes('GitHub is not set up on the server.'));
    assert.equal(buttonsOf(html).filter((b) => b.text === 'Add' || b.text === 'Remove').length, 0);
  });

  it('shows the empty text when configured and there is no repo', async () => {
    const ReposTab = await reposTab();
    const html = render(ReposTab, { repos: resource({ repos: [] }), onAdd() {}, onRemove() {} });
    assert.ok(textOf(html).includes('No repositories yet. They appear after the next sync.'));
    assert.ok(!textOf(html).includes('GitHub is not set up'));
  });

  it('shows an action error and has no raw HTML or GitHub link', async () => {
    const ReposTab = await reposTab();
    const html = render(ReposTab, {
      repos: resource(),
      onAdd() {},
      onRemove() {},
      actionError: { code: 'REPO_BLOCKED', message: 'This repository is blocked on the server.' },
    });
    assert.ok(textOf(html).includes('This repository is blocked on the server.'));
    assert.ok(!/href="[^"]*github\.com/.test(html), 'no link to GitHub');
    const src = fs.readFileSync(path.join(SRC_DIR, 'pages/security/Repositories.jsx'), 'utf8');
    assert.ok(!/dangerouslySetInnerHTML/.test(src), 'no dangerouslySetInnerHTML');
  });

  it('shows a loading state and an error state without repo buttons', async () => {
    const ReposTab = await reposTab();
    const loading = render(ReposTab, { repos: { status: 'loading', data: null, error: null }, onAdd() {}, onRemove() {} });
    assert.equal(buttonsOf(loading).filter((b) => b.text === 'Add' || b.text === 'Remove').length, 0);
    const failed = render(ReposTab, {
      repos: { status: 'error', data: null, error: { code: 'SERVER_ERROR', message: 'Boom happened' } },
      onAdd() {},
      onRemove() {},
    });
    assert.equal(buttonsOf(failed).filter((b) => b.text === 'Add' || b.text === 'Remove').length, 0);
    assert.ok(textOf(failed).includes('Boom happened') || textOf(failed).includes('SERVER_ERROR'));
  });

  it('a repo name written like markup is shown as text, not as HTML', async () => {
    const ReposTab = await reposTab();
    const evil = { ...PAYMENTS, full_name: 'acme-test/<img src=x onerror=alert(1)>' };
    const raw = renderToStaticMarkup(
      React.createElement(ReposTab, { repos: resource({ repos: [evil] }), onAdd() {}, onRemove() {} }),
    );
    assert.ok(!raw.includes('<img'), 'the name is escaped');
  });
});

describe('S6-02 routes and nav', () => {
  it('repositories is a security section with its path', async () => {
    const router = await loadSrcModule('router.js');
    assert.ok(router.SECURITY_SECTIONS.includes('repositories'));
    assert.equal(router.buildSecurityPath('repositories'), '/security/repositories');
    assert.deepEqual(
      { page: router.parseRoute('/security/repositories').page, section: router.parseRoute('/security/repositories').section },
      { page: 'security', section: 'repositories' },
    );
    // the old sections stay
    for (const old of ['overview', 'stopped', 'flagged', 'activity', 'ai', 'masked', 'detector', 'channels', 'people', 'sync']) {
      assert.ok(router.SECURITY_SECTIONS.includes(old), old);
    }
  });

  it('the security page has a Repositories tab that loads getAdminRepos', () => {
    const security = fs.readFileSync(path.join(SRC_DIR, 'pages/Security.jsx'), 'utf8');
    const nav = fs.readFileSync(path.join(SRC_DIR, 'components/SideNav.jsx'), 'utf8');
    assert.ok(/Repositories/.test(security + nav), 'a tab labelled Repositories');
    assert.ok(/getAdminRepos/.test(security), 'Security.jsx loads getAdminRepos');
    assert.ok(/addAdminRepo/.test(security) && /removeAdminRepo/.test(security), 'Add and Remove are wired');
  });
});

describe('S6-02 api helpers', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function fakeFetch(status, body) {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), init });
      return {
        status,
        ok: status >= 200 && status < 300,
        headers: new Headers(),
        json: async () => body,
      };
    };
    return calls;
  }

  it('connect urls', async () => {
    const api = await loadSrcModule('api.js');
    assert.equal(api.GITHUB_CONNECT_URL, `${api.API_URL}/api/github/connect`);
    assert.equal(api.getGithubConnectUrl(), `${api.API_URL}/api/github/connect`);
    assert.equal(api.getGithubConnectUrl('http://api.example.test/'), 'http://api.example.test/api/github/connect');
    assert.equal(api.getConnectUrl('github', 'http://api.example.test'), 'http://api.example.test/api/github/connect');
    assert.equal(api.getConnectUrl('slack', 'http://api.example.test'), 'http://api.example.test/api/slack/connect');
    assert.equal(api.getConnectUrl('jira', 'http://api.example.test'), 'http://api.example.test/api/jira/connect');
    assert.equal(api.getConnectUrl('gitlab', 'http://api.example.test'), '');
  });

  it('getAdminRepos is a GET of /api/admin/repos with the cookie', async () => {
    const api = await loadSrcModule('api.js');
    const body = { configured: true, org: 'o', last_sync: null, blocked_count: 0, repos: [] };
    const calls = fakeFetch(200, body);
    assert.deepEqual(await api.getAdminRepos(), body);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `${api.API_URL}/api/admin/repos`);
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.credentials, 'include');
  });

  it('addAdminRepo and removeAdminRepo POST an empty JSON body to the encoded id', async () => {
    const api = await loadSrcModule('api.js');
    let calls = fakeFetch(202, { started: true });
    assert.deepEqual(await api.addAdminRepo('5001'), { started: true });
    assert.equal(calls[0].url, `${api.API_URL}/api/admin/repos/5001/add`);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.credentials, 'include');
    assert.equal(calls[0].init.body, '{}');
    assert.equal(calls[0].init.headers['Content-Type'], 'application/json');

    calls = fakeFetch(204, null);
    assert.equal(await api.removeAdminRepo('5001'), null);
    assert.equal(calls[0].url, `${api.API_URL}/api/admin/repos/5001/remove`);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.body, '{}');

    calls = fakeFetch(202, { started: false });
    await api.addAdminRepo('a/b?c');
    assert.equal(calls[0].url, `${api.API_URL}/api/admin/repos/a%2Fb%3Fc/add`);
  });

  it('an error of the add endpoint keeps its code', async () => {
    const api = await loadSrcModule('api.js');
    fakeFetch(409, { error: { code: 'REPO_BLOCKED', message: 'This repository is blocked on the server.' } });
    await assert.rejects(api.addAdminRepo('5003'), (error) => {
      assert.equal(error.code, 'REPO_BLOCKED');
      assert.equal(error.status, 409);
      return true;
    });
  });

  it('getGithubRepos returns the names and getGithubRepoFolders the folders', async () => {
    const api = await loadSrcModule('api.js');
    let calls = fakeFetch(200, { repos: [{ name: 'infra' }, { name: 'payments' }] });
    assert.deepEqual(await api.getGithubRepos(), ['infra', 'payments']);
    assert.equal(calls[0].url, `${api.API_URL}/api/github/repos`);
    assert.equal(calls[0].init.credentials, 'include');

    calls = fakeFetch(200, { folders: ['src/', 'src/refunds/'] });
    assert.deepEqual(await api.getGithubRepoFolders('pay ments'), ['src/', 'src/refunds/']);
    assert.equal(calls[0].url, `${api.API_URL}/api/github/repos/pay%20ments/folders`);
  });
});

describe('S6-02 connect messages and Connect GitHub card', () => {
  it('github success message and query parsing', async () => {
    const connect = await loadSrcModule('connectErrors.js');
    assert.equal(connect.getConnectSuccessMessage('github'), 'GitHub connected');
    assert.equal(connect.getConnectSuccessMessage('GitHub'), 'GitHub connected');
    assert.equal(connect.getConnectSuccessMessage('slack'), 'Slack connected');
    assert.equal(connect.getConnectSuccessMessage('jira'), 'Jira connected');
    assert.equal(connect.getConnectSuccessMessage('gitlab'), '');
    const parsed = connect.parseConnectQuery('?connected=github&x=1');
    assert.equal(parsed.notice.message, 'GitHub connected');
    assert.equal(parsed.notice.tone, 'ok');
    assert.equal(parsed.cleanedSearch, '?x=1');
  });

  it('the error texts do not change', async () => {
    const connect = await loadSrcModule('connectErrors.js');
    assert.equal(connect.getConnectErrorMessage('STATE_INVALID'), 'The link expired, try again');
    assert.equal(connect.getConnectErrorMessage('UNKNOWN_ACCOUNT'), 'This account is not in our Slack workspace / Jira site');
    assert.equal(connect.getConnectErrorMessage('ACCOUNT_TAKEN'), 'This account is already connected to another person');
    assert.equal(connect.getConnectErrorMessage('PROVIDER_REFUSED'), 'Connecting was cancelled');
    assert.equal(connect.getConnectErrorMessage('CONNECT_NOT_CONFIGURED'), 'Connecting is not set up yet. Tell your admin.');
  });

  async function card(user, extra = {}) {
    const mod = await loadSrcModule('components/ConnectCard.jsx');
    return render(mod.ConnectCard, { user, apiUrl: 'http://api.example.test', ...extra });
  }
  const person = (extra) => ({ username: 'ali', name: 'Ali Kaya', role: 'user', slack_linked: true, jira_linked: true, ...extra });

  it('shows Connect GitHub only when github_linked is strictly false', async () => {
    const unlinked = await card(person({ github_linked: false }));
    assert.ok(unlinked.includes('Connect GitHub'));
    assert.ok(unlinked.includes('href="http://api.example.test/api/github/connect"'));
    assert.ok(!unlinked.includes('Connect Slack') && !unlinked.includes('Connect Jira'));

    const linked = await card(person({ github_linked: true }));
    assert.equal(linked.trim(), '', 'everything linked: nothing rendered');

    const missing = await card(person({}));
    assert.equal(missing.trim(), '', 'a user without the field shows no GitHub card');
    for (const value of [null, undefined, 0, '']) {
      const html = await card(person({ github_linked: value }));
      assert.ok(!html.includes('Connect GitHub'), `github_linked ${String(value)} shows no GitHub card`);
    }
  });

  it('Slack and Jira cards still work next to the GitHub one', async () => {
    const all = await card({ username: 'ali', name: 'Ali', role: 'user', slack_linked: false, jira_linked: false, github_linked: false });
    for (const text of ['Connect Slack', 'Connect Jira', 'Connect GitHub']) assert.ok(all.includes(text), text);
    const slackOnly = await card({ username: 'ali', name: 'Ali', role: 'user', slack_linked: false, jira_linked: true });
    assert.ok(slackOnly.includes('Connect Slack') && !slackOnly.includes('Connect GitHub'));
  });

  it('the connected=github banner shows without any card', async () => {
    const html = await card(person({ github_linked: true }), { search: '?connected=github' });
    assert.ok(decodeHtml(html).includes('GitHub connected'));
  });

  it('the GitHub link is a full-page link, never a fetch', () => {
    const cardSrc = fs.readFileSync(path.join(SRC_DIR, 'components/ConnectCard.jsx'), 'utf8');
    assert.ok(/getGithubConnectUrl/.test(cardSrc));
    assert.ok(!/fetch\s*\(/.test(cardSrc));
  });
});

describe('S6-02 sentences', () => {
  it('the chat page default needs-target sentence is the new one', () => {
    const chat = fs.readFileSync(path.join(SRC_DIR, 'pages/Chat.jsx'), 'utf8');
    assert.ok(chat.includes('Which channel, project or repository? Pick one with #, @ or repo:.'));
    assert.ok(!chat.includes('Which channel or project? Pick one with # or @.'));
  });
});
