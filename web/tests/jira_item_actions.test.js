// S6-10 own tests (implementer): status change and comment in the opened Jira task. Fake fetch only; no real server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';
import { createComponentHarness } from './s6_07_chat_harness.js';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const cache = new Map();

async function load(rel) {
  if (!cache.has(rel)) cache.set(rel, (await runnerImport(`./src/${rel}`)).module);
  return cache.get(rel);
}

const cleanups = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    async json() {
      return JSON.parse(JSON.stringify(body));
    },
  };
}

function installFetch(handler) {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url), 'http://localhost:8000');
    const method = (options.method || 'GET').toUpperCase();
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    const entry = { method, pathname: parsed.pathname, body };
    requests.push(entry);
    return (await handler(entry)) || response(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
  };
  cleanups.push(() => {
    globalThis.fetch = original;
  });
  return requests;
}

async function settle(harness) {
  for (let i = 0; i < 5; i += 1) {
    for (let t = 0; t < 40; t += 1) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    harness.rerender();
  }
}

function html(harness) {
  const tree = harness.rerender();
  return renderToStaticMarkup(Array.isArray(tree) ? React.createElement(React.Fragment, null, ...tree) : tree);
}

const byId = (harness, id) => harness.findAll((n) => n.props && n.props['data-testid'] === id);

async function click(harness, id) {
  const root = byId(harness, id)[0];
  assert.ok(root, `no ${id}`);
  const target = harness.findAll((n) => typeof n.props?.onClick === 'function', root)[0];
  await target.props.onClick({ preventDefault() {}, stopPropagation() {} });
  await settle(harness);
}

async function change(harness, id, value) {
  byId(harness, id)[0].props.onChange({ target: { value }, currentTarget: { value } });
  await settle(harness);
}

const ACTION = {
  id: 'a'.repeat(32), kind: 'jira_transition', origin: 'command', status: 'pending',
  created_at: '2026-12-14T10:00:00+00:00', expires_at: '2099-12-31T23:59:59+00:00', title: 'Change this Jira task?',
  fields: [{ label: 'Task', value: 'DEV-11' }, { label: 'From', value: 'To Do' }, { label: 'To', value: 'In Progress' }],
  diff: null, warnings: [], can_approve: true,
};
const ITEM = { key: 'DEV-11', title: 'T', text: 'body', author: 'A', sent_at: '2026-12-14T09:00:00+00:00', comments: [] };

async function mount(handler, props = {}) {
  const { default: JiraItemActions } = await load('components/JiraItemActions.jsx');
  const requests = installFetch(handler);
  const calls = { done: 0, lost: 0 };
  const harness = createComponentHarness(JiraItemActions, {
    item: ITEM, projectKey: 'DEV', onSessionLost: () => { calls.lost += 1; }, onDone: () => { calls.done += 1; }, ...props,
  });
  harness.rerender();
  await settle(harness);
  return { harness, requests, calls };
}

const transitionsRoute = (entry) => (entry.pathname === '/api/jira/issues/DEV-11/transitions'
  ? response(200, { transitions: [{ name: 'In Progress' }, { name: 'Done' }] }) : null);

describe('browse.js command builders', () => {
  it('builds the two commands and returns null for empty parts', async () => {
    const { jiraTransitionCommand, jiraCommentCommand, BROWSE_TEXTS } = await load('browse.js');
    assert.equal(jiraTransitionCommand('DEV-11', ' In Progress '), 'move DEV-11 to In Progress');
    assert.equal(jiraCommentCommand('DEV-11', '  looks good\nsecond '), 'comment on DEV-11: looks good\nsecond');
    for (const args of [['', 'x'], ['DEV-1', ''], ['DEV-1', '  '], [null, 'x'], ['DEV-1', undefined]]) {
      assert.equal(jiraTransitionCommand(...args), null);
      assert.equal(jiraCommentCommand(...args), null);
    }
    assert.equal(BROWSE_TEXTS.changeStatus, 'Change status');
    assert.equal(BROWSE_TEXTS.addComment, 'Add comment');
    assert.equal(BROWSE_TEXTS.commentPlaceholder, 'Write a comment…');
    assert.equal(BROWSE_TEXTS.statusesError, 'Could not load statuses.');
  });
});

describe('api.js getJiraTransitions', () => {
  it('reads the names and encodes the key', async () => {
    const { getJiraTransitions, ApiError } = await load('api.js');
    const requests = installFetch((entry) => response(200, { transitions: [{ name: 'Done' }, { name: '' }, null, { id: 1 }] }));
    assert.deepEqual(await getJiraTransitions('A/B'), [{ name: 'Done' }]);
    assert.equal(requests[0].pathname, '/api/jira/issues/A%2FB/transitions');
    cleanups.pop()();
    installFetch(() => response(502, { error: { code: 'TARGET_ERROR', message: 'Could not reach Jira.' } }));
    await assert.rejects(() => getJiraTransitions('DEV-1'), (e) => e instanceof ApiError && e.status === 502);
  });
});

describe('JiraItemActions', () => {
  it('loads the statuses on mount and fills the select; the buttons start disabled', async () => {
    const { harness, requests } = await mount(transitionsRoute);
    assert.equal(requests.filter((r) => r.pathname.endsWith('/transitions')).length, 1);
    const select = byId(harness, 'jira-status-select-DEV-11')[0];
    assert.equal(select.type, 'select');
    const names = harness.findAll((n) => n.type === 'option', select).map((o) => o.props.value);
    assert.deepEqual(names, ['', 'In Progress', 'Done']);
    assert.equal(byId(harness, 'jira-status-submit')[0].props.disabled, true);
    assert.equal(byId(harness, 'jira-comment-submit')[0].props.disabled, true);
    assert.equal(byId(harness, 'jira-comment-input')[0].type, 'textarea');
  });

  it('a chosen status sends the move command and shows the card; approving refreshes then calls onDone', async () => {
    const { harness, requests, calls } = await mount((entry) => {
      if (entry.pathname === '/api/ask') return response(200, { status: 'action_proposed', action: ACTION, answer: 'x' });
      if (/\/approve$/.test(entry.pathname)) return response(200, { action: { ...ACTION, status: 'done', result: { ref: 'DEV-11', url: null } } });
      if (entry.pathname === '/api/browse/refresh') return response(202, { started: true });
      return transitionsRoute(entry);
    });
    await change(harness, 'jira-status-select-DEV-11', 'In Progress');
    assert.equal(byId(harness, 'jira-status-submit')[0].props.disabled, false);
    await click(harness, 'jira-status-submit');
    assert.deepEqual(requests.find((r) => r.pathname === '/api/ask').body, { question: 'move DEV-11 to In Progress' });
    const markup = html(harness);
    assert.ok(markup.includes('data-testid="jira-item-action"') && markup.includes('Change this Jira task?'));
    assert.ok(markup.includes('In Progress') && /data-variant="chat"/.test(markup));
    await click(harness, 'action-approve-btn');
    const order = requests.map((r) => `${r.method} ${r.pathname}`).filter((l) => !l.includes('transitions'));
    assert.deepEqual(order.slice(-3), ['POST /api/ask', `POST /api/actions/${ACTION.id}/approve`, 'POST /api/browse/refresh']);
    assert.deepEqual(requests.find((r) => r.pathname === '/api/browse/refresh').body, { source: 'jira', target: 'DEV' });
    assert.equal(calls.done, 1);
  });

  it('a comment sends the comment command; a refresh error is ignored; a failed approval does not call onDone', async () => {
    const { harness, requests, calls } = await mount((entry) => {
      if (entry.pathname === '/api/ask') {
        return response(200, { status: 'action_proposed', answer: 'x', action: { ...ACTION, kind: 'jira_comment', title: 'Add this comment in Jira?',
          fields: [{ label: 'Task', value: 'DEV-11' }, { label: 'Comment', value: 'Comment from ali via Agent Stack: hi' }] } });
      }
      if (/\/approve$/.test(entry.pathname)) return response(502, { error: { code: 'TARGET_ERROR', message: 'The service did not accept the action.' } });
      return transitionsRoute(entry);
    });
    await change(harness, 'jira-comment-input', '  hi  ');
    await click(harness, 'jira-comment-submit');
    assert.deepEqual(requests.find((r) => r.pathname === '/api/ask').body, { question: 'comment on DEV-11: hi' });
    assert.ok(html(harness).includes('Add this comment in Jira?'));
    await click(harness, 'action-approve-btn');
    assert.equal(calls.done, 0);
    assert.equal(requests.filter((r) => r.pathname === '/api/browse/refresh').length, 0);
  });

  it('a refresh error (429) after approval is ignored and onDone still runs', async () => {
    const { harness, calls } = await mount((entry) => {
      if (entry.pathname === '/api/ask') return response(200, { status: 'action_proposed', action: ACTION, answer: 'x' });
      if (/\/approve$/.test(entry.pathname)) return response(200, { action: { ...ACTION, status: 'done', result: { ref: 'DEV-11', url: null } } });
      if (entry.pathname === '/api/browse/refresh') return response(429, { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Try again later.' } });
      return transitionsRoute(entry);
    });
    await change(harness, 'jira-status-select-DEV-11', 'Done');
    await click(harness, 'jira-status-submit');
    await click(harness, 'action-approve-btn');
    assert.equal(calls.done, 1);
  });

  it('another answer (no access) is shown as plain text and no card appears', async () => {
    const { harness } = await mount((entry) => (entry.pathname === '/api/ask'
      ? response(200, { status: 'no_access', answer: 'There is no project you can ask about with this name.' }) : transitionsRoute(entry)));
    await change(harness, 'jira-comment-input', 'hello');
    await click(harness, 'jira-comment-submit');
    const markup = html(harness);
    assert.ok(markup.includes('data-testid="jira-item-note"') && markup.includes('There is no project'));
    assert.ok(!markup.includes('data-testid="jira-item-action"'));
  });

  it('a statuses error shows the message and the comment box still works', async () => {
    const { harness, requests } = await mount((entry) => (entry.pathname.endsWith('/transitions')
      ? response(502, { error: { code: 'TARGET_ERROR', message: 'Could not reach Jira.' } })
      : response(200, { status: 'no_access', answer: 'n' })));
    const markup = html(harness);
    assert.ok(markup.includes('data-testid="jira-status-error"') && markup.includes('Could not load statuses.'));
    assert.ok(!markup.includes('Could not reach Jira.'), 'the server text is not shown');
    await change(harness, 'jira-comment-input', 'still works');
    await click(harness, 'jira-comment-submit');
    assert.equal(requests.filter((r) => r.pathname === '/api/ask').length, 1);
  });

  it('a 401 on the statuses calls onSessionLost', async () => {
    const { calls } = await mount((entry) => response(401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }));
    assert.ok(calls.lost >= 1);
  });

  it('text is plain: a comment with markup is a text value, never HTML', async () => {
    const { harness } = await mount((entry) => (entry.pathname === '/api/ask'
      ? response(200, { status: 'no_access', answer: '<img src=x onerror=alert(1)>' }) : transitionsRoute(entry)));
    await change(harness, 'jira-comment-input', '<b>x</b>');
    await click(harness, 'jira-comment-submit');
    const markup = html(harness);
    assert.ok(!markup.includes('<img') && !markup.includes('<b>x'));
  });
});

describe('JiraItemList renderActions', () => {
  it('renders the actions only under the opened task', async () => {
    const { JiraItemList } = await load('pages/JiraTab.jsx');
    const items = [ITEM, { ...ITEM, key: 'DEV-12' }];
    const render = (openKey, renderActions) => renderToStaticMarkup(React.createElement(JiraItemList, { items, openKey, renderActions }));
    const withActions = render('DEV-11', (item) => React.createElement('i', { 'data-testid': `x-${item.key}` }));
    assert.ok(withActions.includes('x-DEV-11') && !withActions.includes('x-DEV-12'));
    assert.ok(!render(null, (item) => React.createElement('i', { 'data-testid': `x-${item.key}` })).includes('x-'));
    assert.ok(render('DEV-11').includes('jira-item-detail-DEV-11'), 'works without renderActions');
  });
});

describe('source rules', () => {
  const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  it('the new component has no fetch, no HTML injection, no img, no link, no colour literal', () => {
    const source = read('components/JiraItemActions.jsx');
    for (const forbidden of ['fetch(', 'dangerouslySetInnerHTML', '<img', '<a ', '<a>', 'innerHTML']) {
      assert.ok(!source.includes(forbidden), forbidden);
    }
  });
  it('the new styles use theme variables only', () => {
    const css = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8');
    const block = css.slice(css.indexOf('.browse-actions {'), css.indexOf('@media (max-width: 640px)', css.indexOf('.browse-actions {')));
    assert.ok(block.includes('var(--line)') && !/#[0-9a-fA-F]{3,8}\b|rgb\(/.test(block));
    assert.ok(/@media \(max-width: 640px\)[\s\S]*\.browse-actions/.test(css.slice(css.indexOf('.browse-actions {'))));
  });
  it('the action card knows the two kinds', async () => {
    const { defaultActionTitle } = await load('actions.js');
    assert.equal(defaultActionTitle('jira_transition'), 'Change this Jira task?');
    assert.equal(defaultActionTitle('jira_comment'), 'Add this comment in Jira?');
  });
});
