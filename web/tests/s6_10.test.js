// S6-10 acceptance tests (web part of S6-10-TEKNIK-ARAYUZ section 7): change a Jira status and add a comment from the task detail.
//
// Written from the card and the fixed technical interface before the code exists. Parts:
//   browse.js     jiraTransitionCommand / jiraCommentCommand (pure), the four new BROWSE_TEXTS
//   api.js        getJiraTransitions (fake fetch, same error style as the other reads)
//   list          JiraItemList gives renderActions(item) only for the open item, under JiraItemDetail
//   actions       JiraItemActions: select + submit + comment box, the command goes through askQuestion, the card, approve,
//                 refreshBrowse('jira', projectKey), then onDone(); errors; plain-text notes
//   tab           JiraTab opens the actions under the open task and reloads the first page after an approved action
//   source scan   JiraItemActions.jsx: no dangerouslySetInnerHTML, no <img, no fetch(, no links
//   style         classes of the new controls have rules in index.css and use theme variables only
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

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(TESTS_DIR, '..');
const SRC_DIR = path.join(WEB_DIR, 'src');

const moduleCache = new Map();

async function loadSrcModule(relFromSrc) {
  const absPath = path.join(SRC_DIR, relFromSrc);
  assert.ok(fs.existsSync(absPath), `Expected module web/src/${relFromSrc} to exist`);
  const key = path.resolve(absPath);
  if (!moduleCache.has(key)) {
    const loaded = await runnerImport(`./src/${relFromSrc.replace(/\\/g, '/')}`);
    moduleCache.set(key, loaded.module);
  }
  return moduleCache.get(key);
}

function readSource(rel) {
  const file = path.join(SRC_DIR, rel);
  assert.ok(fs.existsSync(file), `Expected web/src/${rel} to exist`);
  return fs.readFileSync(file, 'utf8');
}

function stripJsComments(source) {
  const withoutBlock = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return withoutBlock
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|[^:\\])\/\/.*$/, '$1'))
    .join('\n');
}

function decodeHtmlEntities(html) {
  return html
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripTags(html) {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** The outer HTML of the first element that has data-testid="<id>" (matching close tag found by counting). */
function elementByTestId(html, id) {
  const marker = `data-testid="${id}"`;
  const at = html.indexOf(marker);
  if (at < 0) return null;
  const start = html.lastIndexOf('<', at);
  const name = /^<([a-zA-Z0-9]+)/.exec(html.slice(start))[1];
  const open = new RegExp(`<${name}(?=[\\s>/])`, 'g');
  const close = new RegExp(`</${name}>`, 'g');
  let depth = 0;
  let index = start;
  for (;;) {
    open.lastIndex = index;
    close.lastIndex = index;
    const o = open.exec(html);
    const c = close.exec(html);
    if (!c) return html.slice(start);
    if (o && o.index < c.index) {
      depth += 1;
      index = o.index + 1;
    } else {
      depth -= 1;
      index = c.index + 1;
      if (depth === 0) return html.slice(start, c.index + c[0].length);
    }
  }
}

function hasTestId(html, id) {
  return html.includes(`data-testid="${id}"`);
}

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

const cleanups = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

function makeResponse(status, body, headers = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => lower[String(name).toLowerCase()] ?? null },
    async json() {
      if (body === undefined) throw new Error('no body');
      return JSON.parse(JSON.stringify(body));
    },
    async text() {
      return body === undefined ? '' : JSON.stringify(body);
    },
  };
}

/** Replaces fetch. `handler({ method, url, pathname, search, body, options })` returns a response (or throws). */
function installFetch(handler) {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url), 'http://localhost:8000');
    const method = (options.method || 'GET').toUpperCase();
    let body = null;
    if (typeof options.body === 'string') {
      try {
        body = JSON.parse(options.body);
      } catch {
        body = options.body;
      }
    }
    const entry = { method, url: String(url), pathname: parsed.pathname, search: parsed.searchParams, body, options };
    requests.push(entry);
    const answer = await handler(entry);
    if (answer) return answer;
    return makeResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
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

function textOfNode(node) {
  const parts = [];
  (function collect(curr) {
    if (curr === null || curr === undefined || typeof curr === 'boolean') return;
    if (typeof curr === 'string' || typeof curr === 'number') {
      parts.push(String(curr));
      return;
    }
    if (Array.isArray(curr)) {
      curr.forEach(collect);
      return;
    }
    if (typeof curr === 'object' && curr.props && curr.props.children !== undefined) collect(curr.props.children);
  })(node);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function rawHtml(harness) {
  const tree = harness.rerender();
  const wrapper = Array.isArray(tree) ? React.createElement(React.Fragment, null, ...tree) : tree;
  return renderToStaticMarkup(wrapper);
}

function byTestId(harness, id) {
  return harness.findAll((n) => n.props && n.props['data-testid'] === id);
}

function one(harness, id) {
  const found = byTestId(harness, id);
  assert.ok(found.length >= 1, `expected an element with data-testid="${id}"`);
  return found[0];
}

function clickable(harness, id) {
  const root = one(harness, id);
  const candidates = harness.findAll((n) => typeof n.props?.onClick === 'function', root);
  assert.ok(candidates.length >= 1, `data-testid="${id}" (or something inside it) must have an onClick`);
  return candidates[0];
}

async function click(harness, id) {
  const node = clickable(harness, id);
  const result = node.props.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: {}, target: {} });
  await settle(harness);
  return result;
}

async function type(harness, id, value) {
  const node = one(harness, id);
  assert.equal(typeof node.props.onChange, 'function', `${id} needs an onChange`);
  node.props.onChange({ target: { value }, currentTarget: { value }, preventDefault() {}, stopPropagation() {} });
  await settle(harness, 2);
}

/** Submits through the element itself (onClick) or through the form that contains it (onSubmit). */
async function submit(harness, id) {
  const node = one(harness, id);
  assert.ok(!node.props.disabled, `${id} must be enabled`);
  if (typeof node.props.onClick === 'function') {
    node.props.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: {}, target: {} });
  } else {
    const forms = harness.findAll((n) => n.type === 'form' && typeof n.props.onSubmit === 'function'
      && harness.findAll((m) => m === node, n).length > 0);
    assert.ok(forms.length >= 1, `${id} needs an onClick or a form with onSubmit`);
    forms[0].props.onSubmit({ preventDefault() {}, stopPropagation() {}, currentTarget: {}, target: {} });
  }
  await settle(harness);
}

// ---------------------------------------------------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------------------------------------------------

function makeIssue(overrides = {}) {
  return {
    key: 'DEV-1',
    title: 'Fix the refund check',
    text: 'First line of the body',
    author: 'Ali Kaya',
    sent_at: '2026-12-14T09:00:00+00:00',
    status: 'To Do',
    assignee: null,
    suspicious: false,
    masked: 0,
    comments: [],
    ...overrides,
  };
}

const TRANSITIONS = { transitions: [{ name: 'To Do' }, { name: 'In Progress' }, { name: 'Done' }] };
const TRANSITIONS_PATH = (key) => `/api/jira/issues/${key}/transitions`;
const ACTION_ID = '9f2c0000111122223333444455556666';

function makeAction(overrides = {}) {
  return {
    id: ACTION_ID,
    kind: 'jira_transition',
    origin: 'command',
    status: 'pending',
    created_at: '2026-12-14T10:00:00+00:00',
    expires_at: '2099-12-31T23:59:59+00:00',
    title: 'Change this Jira task?',
    fields: [
      { label: 'Task', value: 'DEV-1' },
      { label: 'From', value: 'To Do' },
      { label: 'To', value: 'In Progress' },
    ],
    diff: null,
    warnings: [],
    can_approve: true,
    ...overrides,
  };
}

const COMMENT_ACTION = {
  kind: 'jira_comment',
  title: 'Add this comment in Jira?',
  fields: [{ label: 'Task', value: 'DEV-1' }, { label: 'Comment', value: 'Comment from ali via Agent Stack: Looks good' }],
};

const proposed = (action = makeAction()) => ({
  request_id: 'req1', status: 'action_proposed', answer: 'Please check the action below.', sources: [], action,
});

const done = (action) => makeResponse(200, { action: { ...action, status: 'done', result: { ref: 'DEV-1', url: null } } });

const NOOP = () => {};

// ---------------------------------------------------------------------------------------------------------------------
// browse.js
// ---------------------------------------------------------------------------------------------------------------------

describe('browse.js: command builders and texts', () => {
  it('test_jira_transition_command', async () => {
    const { jiraTransitionCommand } = await loadSrcModule('browse.js');
    assert.equal(typeof jiraTransitionCommand, 'function');
    assert.equal(jiraTransitionCommand('DEV-11', 'In Progress'), 'move DEV-11 to In Progress');
    assert.equal(jiraTransitionCommand('DEV-11', '  Done \n'), 'move DEV-11 to Done');
    assert.equal(jiraTransitionCommand('OPS-3', 'Ready for QA / review'), 'move OPS-3 to Ready for QA / review');
  });

  it('test_jira_transition_command_is_null_when_a_part_is_missing', async () => {
    const { jiraTransitionCommand } = await loadSrcModule('browse.js');
    for (const name of ['', '   ', '\n', undefined, null, 5]) assert.equal(jiraTransitionCommand('DEV-11', name), null, String(name));
    for (const key of ['', undefined, null]) assert.equal(jiraTransitionCommand(key, 'Done'), null, String(key));
  });

  it('test_jira_comment_command', async () => {
    const { jiraCommentCommand } = await loadSrcModule('browse.js');
    assert.equal(typeof jiraCommentCommand, 'function');
    assert.equal(jiraCommentCommand('DEV-11', 'Looks good to me'), 'comment on DEV-11: Looks good to me');
    assert.equal(jiraCommentCommand('DEV-11', '   padded  text \n'), 'comment on DEV-11: padded  text');
    assert.equal(jiraCommentCommand('DEV-11', 'a: b: c'), 'comment on DEV-11: a: b: c');
    assert.equal(jiraCommentCommand('DEV-11', 'line one\nline two'), 'comment on DEV-11: line one\nline two');
  });

  it('test_jira_comment_command_is_null_when_a_part_is_missing', async () => {
    const { jiraCommentCommand } = await loadSrcModule('browse.js');
    for (const text of ['', '   ', '\n\t', undefined, null, 7]) assert.equal(jiraCommentCommand('DEV-11', text), null, String(text));
    for (const key of ['', undefined, null]) assert.equal(jiraCommentCommand(key, 'hello'), null, String(key));
  });

  it('test_the_new_texts_and_the_old_ones', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    assert.equal(BROWSE_TEXTS.changeStatus, 'Change status');
    assert.equal(BROWSE_TEXTS.addComment, 'Add comment');
    assert.equal(BROWSE_TEXTS.commentPlaceholder, 'Write a comment…');
    assert.equal(BROWSE_TEXTS.statusesError, 'Could not load statuses.');
    assert.deepEqual(
      Object.fromEntries(Object.entries(BROWSE_TEXTS).filter(([name]) => !['changeStatus', 'addComment', 'commentPlaceholder', 'statusesError'].includes(name))),
      {
        loading: 'Loading…', loadError: 'Could not load. Try again.', retry: 'Try again', loadOlder: 'Load older',
        suspicious: 'Suspicious', slackEmpty: 'No messages in the last 30 days.', jiraEmpty: 'No tasks in the last 30 days.',
        noChannels: 'No channels to show.', noProjects: 'No projects to show.', chooseChannel: 'Choose a channel.',
        chooseProject: 'Choose a project.', notFound: 'This is not available.', unassigned: 'Unassigned', noStatus: '—',
        newTask: 'New task', send: 'Send', composePlaceholder: 'Write a message…', taskTitlePlaceholder: 'Task title',
      },
      'S6-10 only adds texts; the S6-09 ones keep their values',
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// api.js
// ---------------------------------------------------------------------------------------------------------------------

/** The status names of whatever shape getJiraTransitions returns (the list, or { transitions }, names or { name }). */
function namesOf(result) {
  const list = Array.isArray(result) ? result : result?.transitions;
  assert.ok(Array.isArray(list), 'getJiraTransitions returns the list (or an object with `transitions`)');
  return list.map((entry) => (typeof entry === 'string' ? entry : entry?.name));
}

describe('api.js: getJiraTransitions', () => {
  it('test_get_jira_transitions_builds_the_url_and_returns_the_names', async () => {
    const api = await loadSrcModule('api.js');
    assert.equal(typeof api.getJiraTransitions, 'function', 'api.js must export getJiraTransitions');
    const requests = installFetch(() => makeResponse(200, TRANSITIONS));
    const result = await api.getJiraTransitions('DEV-11');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'GET');
    assert.equal(requests[0].pathname, TRANSITIONS_PATH('DEV-11'));
    assert.equal(requests[0].options.credentials, 'include');
    assert.deepEqual(namesOf(result), ['To Do', 'In Progress', 'Done']);
  });

  it('test_get_jira_transitions_encodes_the_key_as_one_path_segment', async () => {
    const { getJiraTransitions } = await loadSrcModule('api.js');
    const requests = installFetch(() => makeResponse(200, { transitions: [] }));
    assert.deepEqual(namesOf(await getJiraTransitions('A/B?c#d')), []);
    assert.equal(requests[0].pathname, '/api/jira/issues/A%2FB%3Fc%23d/transitions');
    assert.equal([...requests[0].search.keys()].length, 0);
  });

  it('test_get_jira_transitions_errors_are_api_errors_with_status_and_code', async () => {
    const { getJiraTransitions, ApiError } = await loadSrcModule('api.js');
    installFetch(() => makeResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } }));
    await assert.rejects(() => getJiraTransitions('DEV-1'), (e) => e instanceof ApiError && e.status === 404 && e.code === 'NOT_FOUND');
    cleanups.pop()();
    installFetch(() => makeResponse(502, { error: { code: 'TARGET_ERROR', message: 'Could not reach Jira.' } }));
    await assert.rejects(() => getJiraTransitions('DEV-1'), (e) => e instanceof ApiError && e.status === 502 && e.code === 'TARGET_ERROR');
    cleanups.pop()();
    installFetch(() => makeResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }));
    await assert.rejects(() => getJiraTransitions('DEV-1'), (e) => e instanceof ApiError && e.status === 401);
    cleanups.pop()();
    installFetch(() => {
      throw new TypeError('network down');
    });
    await assert.rejects(() => getJiraTransitions('DEV-1'), (e) => e instanceof ApiError && e.status === 0 && e.code === 'NETWORK_ERROR');
  });

  it('test_get_jira_transitions_refuses_an_answer_that_is_not_json', async () => {
    const { getJiraTransitions, ApiError } = await loadSrcModule('api.js');
    installFetch(() => makeResponse(200, undefined));
    await assert.rejects(() => getJiraTransitions('DEV-1'), (e) => e instanceof ApiError);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// JiraItemList: renderActions
// ---------------------------------------------------------------------------------------------------------------------

describe('JiraItemList: renderActions', () => {
  const items = [makeIssue({ key: 'DEV-1' }), makeIssue({ key: 'DEV-2', title: 'Second' })];
  const renderActions = (item) => React.createElement('div', { 'data-testid': `slot-${item.key}` }, `actions of ${item.key} ${item.title}`);

  it('test_renders_the_actions_of_the_open_item_only_and_under_the_detail', async () => {
    const { JiraItemList } = await loadSrcModule('pages/JiraTab.jsx');
    const html = render(JiraItemList, { items, openKey: 'DEV-2', onOpen: NOOP, renderActions });
    assert.ok(hasTestId(html, 'slot-DEV-2'));
    assert.ok(!hasTestId(html, 'slot-DEV-1'));
    assert.ok(stripTags(elementByTestId(html, 'slot-DEV-2')).includes('actions of DEV-2 Second'), 'it gets the whole item');
    assert.ok(html.indexOf('jira-item-detail-DEV-2') >= 0);
    assert.ok(html.indexOf('slot-DEV-2') > html.indexOf('jira-item-detail-DEV-2'), 'under JiraItemDetail');
    assert.ok(html.indexOf('slot-DEV-2') > html.indexOf('data-testid="jira-item-DEV-2"'), 'under the row');
  });

  it('test_nothing_is_rendered_while_no_item_is_open', async () => {
    const { JiraItemList } = await loadSrcModule('pages/JiraTab.jsx');
    const html = render(JiraItemList, { items, openKey: null, onOpen: NOOP, renderActions });
    assert.ok(!hasTestId(html, 'slot-DEV-1') && !hasTestId(html, 'slot-DEV-2'));
  });

  it('test_without_renderActions_the_list_is_as_before', async () => {
    const { JiraItemList } = await loadSrcModule('pages/JiraTab.jsx');
    const html = render(JiraItemList, { items, openKey: 'DEV-1', onOpen: NOOP });
    assert.ok(hasTestId(html, 'jira-item-detail-DEV-1'));
    assert.ok(!hasTestId(html, 'slot-DEV-1'));
    assert.equal(html, render(JiraItemList, { items, openKey: 'DEV-1', onOpen: NOOP, renderActions: undefined }));
  });

  it('test_an_open_key_that_is_not_in_the_list_renders_no_actions', async () => {
    const { JiraItemList } = await loadSrcModule('pages/JiraTab.jsx');
    const html = render(JiraItemList, { items, openKey: 'DEV-9', onOpen: NOOP, renderActions });
    assert.ok(!/slot-/.test(html));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// JiraItemActions with a fake server
// ---------------------------------------------------------------------------------------------------------------------

/** A server for one open task. `routes` can replace any answer; `log` has "METHOD path" of every request in order. */
function server(routes = {}) {
  const log = [];
  const handler = (entry) => {
    log.push(`${entry.method} ${entry.pathname.replace(ACTION_ID, '<id>')}`);
    if (entry.method === 'GET' && /^\/api\/jira\/issues\/[^/]+\/transitions$/.test(entry.pathname)) {
      return (routes.transitions || (() => makeResponse(200, TRANSITIONS)))(entry);
    }
    if (entry.method === 'POST' && entry.pathname === '/api/ask') return (routes.ask || (() => makeResponse(200, proposed())))(entry);
    if (entry.method === 'POST' && /^\/api\/actions\/[^/]+\/approve$/.test(entry.pathname)) {
      return (routes.approve || (() => done(makeAction())))(entry);
    }
    if (entry.method === 'POST' && entry.pathname === '/api/browse/refresh') {
      return (routes.refresh || (() => makeResponse(202, { started: true })))(entry);
    }
    return null;
  };
  return { handler, log };
}

async function mountActions(routes = {}, props = {}) {
  const { default: JiraItemActions } = await loadSrcModule('components/JiraItemActions.jsx');
  assert.equal(typeof JiraItemActions, 'function', 'JiraItemActions.jsx has a default export');
  const { handler, log } = server(routes);
  const requests = installFetch(handler);
  const calls = { done: 0, lost: 0 };
  const onDone = () => {
    calls.done += 1;
    log.push('onDone');
  };
  const onSessionLost = () => {
    calls.lost += 1;
  };
  const harness = createComponentHarness(JiraItemActions, {
    item: makeIssue(), projectKey: 'DEV', onSessionLost, onDone, ...props,
  });
  harness.rerender();
  await settle(harness);
  return { harness, requests, log, calls };
}

const asks = (requests) => requests.filter((r) => r.method === 'POST' && r.pathname === '/api/ask');
const approvals = (requests) => requests.filter((r) => /\/approve$/.test(r.pathname));
const refreshes = (requests) => requests.filter((r) => r.pathname === '/api/browse/refresh');

async function choose(harness, name, key = 'DEV-1') {
  const select = one(harness, `jira-status-select-${key}`);
  select.props.onChange({ target: { value: name }, currentTarget: { value: name }, preventDefault() {}, stopPropagation() {} });
  await settle(harness, 2);
}

describe('JiraItemActions: what it shows', () => {
  it('test_it_loads_the_statuses_of_the_open_task_and_shows_the_select_and_the_buttons', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const { harness, requests } = await mountActions();
    const loads = requests.filter((r) => r.method === 'GET');
    assert.equal(loads.length, 1);
    assert.equal(loads[0].pathname, TRANSITIONS_PATH('DEV-1'));
    const select = one(harness, 'jira-status-select-DEV-1');
    assert.equal(select.type, 'select');
    const options = harness.findAll((n) => n.type === 'option', select);
    const names = options.map((o) => o.props.value).filter((v) => v !== undefined && v !== '');
    assert.deepEqual(names, ['To Do', 'In Progress', 'Done']);
    const submitButton = one(harness, 'jira-status-submit');
    assert.ok(textOfNode(submitButton).includes(BROWSE_TEXTS.changeStatus));
    assert.equal(submitButton.props.disabled, true, 'disabled until a name is chosen');
    const input = one(harness, 'jira-comment-input');
    assert.equal(input.type, 'textarea');
    assert.equal(input.props.placeholder, BROWSE_TEXTS.commentPlaceholder);
    assert.ok(!input.props.disabled && !input.props.hidden && !input.props.readOnly);
    const commentButton = one(harness, 'jira-comment-submit');
    assert.ok(textOfNode(commentButton).includes(BROWSE_TEXTS.addComment));
    assert.equal(commentButton.props.disabled, true, 'disabled when empty');
    const html = rawHtml(harness);
    assert.ok(!hasTestId(html, 'jira-status-error') && !hasTestId(html, 'jira-item-action') && !hasTestId(html, 'jira-item-note'));
  });

  it('test_the_select_is_for_this_task_only', async () => {
    const { harness } = await mountActions({}, { item: makeIssue({ key: 'OPS-7' }), projectKey: 'OPS' });
    assert.ok(byTestId(harness, 'jira-status-select-OPS-7').length === 1);
    assert.ok(byTestId(harness, 'jira-status-select-DEV-1').length === 0);
  });

  it('test_the_status_button_stays_disabled_without_a_choice_and_the_comment_button_for_blank_text', async () => {
    const { harness, requests } = await mountActions();
    assert.equal(one(harness, 'jira-status-submit').props.disabled, true);
    await choose(harness, 'Done');
    assert.ok(!one(harness, 'jira-status-submit').props.disabled);
    await choose(harness, '');
    assert.equal(one(harness, 'jira-status-submit').props.disabled, true);
    await type(harness, 'jira-comment-input', '   \n ');
    assert.equal(one(harness, 'jira-comment-submit').props.disabled, true);
    await type(harness, 'jira-comment-input', 'hello');
    assert.ok(!one(harness, 'jira-comment-submit').props.disabled);
    assert.equal(asks(requests).length, 0, 'nothing is asked by choosing or typing');
  });
});

describe('JiraItemActions: the command and the card', () => {
  it('test_a_chosen_status_asks_with_the_move_command_and_shows_the_card_in_jira_item_action', async () => {
    const { harness, requests, log } = await mountActions();
    await choose(harness, 'In Progress');
    await submit(harness, 'jira-status-submit');
    assert.equal(asks(requests).length, 1);
    assert.deepEqual(asks(requests)[0].body, { question: 'move DEV-1 to In Progress' });
    const html = rawHtml(harness);
    const holder = elementByTestId(html, 'jira-item-action');
    assert.ok(holder, 'jira-item-action');
    const card = elementByTestId(holder, 'action-card');
    assert.ok(card && /data-variant="chat"/.test(card), 'the ActionCard, chat variant');
    assert.ok(stripTags(card).includes('Change this Jira task?') && stripTags(card).includes('In Progress'));
    assert.deepEqual(log.filter((l) => l.startsWith('POST')), ['POST /api/ask'], 'nothing is written before the person approves');
    assert.ok(!hasTestId(html, 'jira-item-note'));
  });

  it('test_a_comment_asks_with_the_comment_command_and_shows_the_card', async () => {
    const { harness, requests, log } = await mountActions({
      ask: () => makeResponse(200, proposed(makeAction({ id: ACTION_ID, ...COMMENT_ACTION }))),
    });
    await type(harness, 'jira-comment-input', '  Looks good  ');
    await submit(harness, 'jira-comment-submit');
    assert.deepEqual(asks(requests).map((r) => r.body), [{ question: 'comment on DEV-1: Looks good' }]);
    const holder = elementByTestId(rawHtml(harness), 'jira-item-action');
    assert.ok(holder && /data-variant="chat"/.test(elementByTestId(holder, 'action-card')));
    assert.ok(stripTags(holder).includes('Add this comment in Jira?'));
    assert.deepEqual(log.filter((l) => l.startsWith('POST')), ['POST /api/ask']);
  });

  it('test_a_multi_line_comment_is_sent_as_typed_after_trimming', async () => {
    const { harness, requests } = await mountActions();
    await type(harness, 'jira-comment-input', 'one\ntwo: three');
    await submit(harness, 'jira-comment-submit');
    assert.deepEqual(asks(requests)[0].body, { question: 'comment on DEV-1: one\ntwo: three' });
  });

  it('test_a_card_that_cannot_be_approved_is_shown_and_nothing_else_happens', async () => {
    const warned = makeAction({ id: null, can_approve: false, warnings: ['UNKNOWN_TRANSITION'] });
    const { harness, log } = await mountActions({ ask: () => makeResponse(200, proposed(warned)) });
    await choose(harness, 'Done');
    await submit(harness, 'jira-status-submit');
    const html = rawHtml(harness);
    assert.ok(hasTestId(html, 'jira-item-action') && hasTestId(html, 'action-card'));
    assert.ok(!hasTestId(html, 'action-approve-btn') || /disabled/.test(elementByTestId(html, 'action-approve-btn')));
    assert.deepEqual(log.filter((l) => l.startsWith('POST')), ['POST /api/ask']);
  });

  it('test_any_other_answer_is_plain_text_in_jira_item_note', async () => {
    const answer = 'You cannot change that. <img src=x onerror=y()> **bold**';
    const { harness } = await mountActions({
      ask: () => makeResponse(200, { request_id: 'r', status: 'no_access', answer, sources: [] }),
    });
    await choose(harness, 'Done');
    await submit(harness, 'jira-status-submit');
    const html = rawHtml(harness);
    const note = elementByTestId(html, 'jira-item-note');
    assert.ok(note, 'jira-item-note');
    assert.ok(stripTags(note).includes('You cannot change that.') && stripTags(note).includes('<img src=x'), 'markup is shown as text');
    assert.ok(!/<img/i.test(html), 'no <img> element');
    assert.ok(!hasTestId(html, 'jira-item-action'));
  });

  it('test_a_failed_question_shows_a_note_not_a_card_and_a_401_loses_the_session', async () => {
    const lost = await mountActions({ ask: () => makeResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }) });
    await type(lost.harness, 'jira-comment-input', 'hello');
    await submit(lost.harness, 'jira-comment-submit');
    assert.equal(lost.calls.lost, 1);
    cleanups.pop()();
    const failed = await mountActions({ ask: () => makeResponse(500, { error: { code: 'SERVER_ERROR', message: 'Something broke.' } }) });
    await type(failed.harness, 'jira-comment-input', 'hello');
    await submit(failed.harness, 'jira-comment-submit');
    const html = rawHtml(failed.harness);
    assert.ok(!hasTestId(html, 'jira-item-action'));
    assert.ok(hasTestId(html, 'jira-item-note') && stripTags(elementByTestId(html, 'jira-item-note')).length > 0);
    assert.equal(failed.calls.lost, 0);
  });
});

describe('JiraItemActions: approval -> refresh -> onDone', () => {
  it('test_an_approved_status_change_refreshes_the_project_then_calls_on_done', async () => {
    const { harness, requests, log, calls } = await mountActions();
    await choose(harness, 'In Progress');
    await submit(harness, 'jira-status-submit');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    assert.equal(approvals(requests).length, 1);
    assert.equal(approvals(requests)[0].pathname, `/api/actions/${ACTION_ID}/approve`);
    assert.equal(refreshes(requests).length, 1);
    assert.deepEqual(refreshes(requests)[0].body, { source: 'jira', target: 'DEV' });
    const steps = log.filter((l) => !l.startsWith('GET'));
    assert.deepEqual(steps, ['POST /api/ask', 'POST /api/actions/<id>/approve', 'POST /api/browse/refresh', 'onDone']);
    assert.equal(calls.done, 1);
  });

  it('test_an_approved_comment_does_the_same', async () => {
    const { harness, requests, log, calls } = await mountActions({
      ask: () => makeResponse(200, proposed(makeAction({ id: ACTION_ID, ...COMMENT_ACTION }))),
      approve: () => done(makeAction({ id: ACTION_ID, ...COMMENT_ACTION })),
    });
    await type(harness, 'jira-comment-input', 'Looks good');
    await submit(harness, 'jira-comment-submit');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    assert.deepEqual(refreshes(requests).map((r) => r.body), [{ source: 'jira', target: 'DEV' }]);
    assert.deepEqual(log.filter((l) => !l.startsWith('GET')), [
      'POST /api/ask', 'POST /api/actions/<id>/approve', 'POST /api/browse/refresh', 'onDone']);
    assert.equal(calls.done, 1);
  });

  it('test_the_project_key_of_the_prop_is_the_refresh_target', async () => {
    const { harness, requests } = await mountActions({}, { item: makeIssue({ key: 'OPS-7' }), projectKey: 'OPS' });
    await choose(harness, 'Done', 'OPS-7');
    await submit(harness, 'jira-status-submit');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    assert.deepEqual(asks(requests)[0].body, { question: 'move OPS-7 to Done' });
    assert.deepEqual(refreshes(requests)[0].body, { source: 'jira', target: 'OPS' });
  });

  it('test_a_429_or_an_error_of_the_refresh_is_ignored_and_on_done_is_still_called', async () => {
    for (const refresh of [
      () => makeResponse(429, { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Try again later.' } }, { 'Retry-After': '20' }),
      () => makeResponse(500, { error: { code: 'SERVER_ERROR', message: 'Something broke.' } }),
      () => makeResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } }),
      () => {
        throw new TypeError('network down');
      },
    ]) {
      const { harness, requests, calls } = await mountActions({ refresh });
      await choose(harness, 'Done');
      await submit(harness, 'jira-status-submit');
      await click(harness, 'action-approve-btn');
      await settle(harness);
      assert.equal(refreshes(requests).length, 1);
      assert.equal(calls.done, 1, 'the tab still reloads');
      cleanups.pop()();
    }
  });

  it('test_a_failed_approval_does_not_refresh_and_does_not_call_on_done', async () => {
    const { harness, requests, calls } = await mountActions({
      approve: () => makeResponse(502, { error: { code: 'TARGET_ERROR', message: 'The service did not accept the action.' } }),
    });
    await choose(harness, 'Done');
    await submit(harness, 'jira-status-submit');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    assert.equal(approvals(requests).length, 1);
    assert.equal(refreshes(requests).length, 0);
    assert.equal(calls.done, 0);
    assert.ok(hasTestId(rawHtml(harness), 'action-card-error'), 'the card shows the failure');
  });

  it('test_a_stale_approval_409_does_not_refresh_either', async () => {
    const { harness, requests, calls } = await mountActions({
      approve: () => makeResponse(409, { error: { code: 'ACTION_STALE', message: 'Something changed.', reason: 'UNKNOWN_TRANSITION' } }),
    });
    await choose(harness, 'Done');
    await submit(harness, 'jira-status-submit');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    assert.equal(refreshes(requests).length, 0);
    assert.equal(calls.done, 0);
  });

  it('test_it_only_ever_uses_the_known_endpoints_of_our_own_server', async () => {
    const { harness, requests } = await mountActions();
    await choose(harness, 'Done');
    await submit(harness, 'jira-status-submit');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    const seen = new Set(requests.map((r) => `${r.method} ${r.pathname.replace(ACTION_ID, '<id>')}`));
    const allowed = new Set([
      'GET /api/jira/issues/DEV-1/transitions', 'POST /api/ask', 'POST /api/actions/<id>/approve', 'POST /api/browse/refresh',
    ]);
    for (const request of seen) assert.ok(allowed.has(request), `unexpected request: ${request}`);
    for (const r of requests) assert.ok(r.url.startsWith('http://localhost:8000') || r.url.startsWith('/'), `only our own server: ${r.url}`);
  });
});

describe('JiraItemActions: the statuses cannot be loaded', () => {
  for (const [name, answer] of [
    ['a 502', () => makeResponse(502, { error: { code: 'TARGET_ERROR', message: 'Could not reach Jira.' } })],
    ['a 404', () => makeResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } })],
    ['a network error', () => {
      throw new TypeError('network down');
    }],
  ]) {
    it(`test_${name.replace(/\W+/g, '_')}_shows_the_error_text_and_the_comment_box_still_works`, async () => {
      const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
      const { harness, requests, calls } = await mountActions({ transitions: answer });
      const html = rawHtml(harness);
      const error = elementByTestId(html, 'jira-status-error');
      assert.ok(error, 'jira-status-error');
      assert.equal(stripTags(error), BROWSE_TEXTS.statusesError);
      assert.ok(!hasTestId(html, 'jira-status-submit') || one(harness, 'jira-status-submit').props.disabled === true);
      assert.equal(calls.lost, 0);
      const box = one(harness, 'jira-comment-input');
      assert.ok(!box.props.disabled && !box.props.hidden && !box.props.readOnly, 'the comment box is usable');
      await type(harness, 'jira-comment-input', 'still works');
      await submit(harness, 'jira-comment-submit');
      assert.deepEqual(asks(requests).map((r) => r.body), [{ question: 'comment on DEV-1: still works' }]);
      assert.ok(hasTestId(rawHtml(harness), 'jira-item-action'));
    });
  }

  it('test_a_401_loses_the_session', async () => {
    const { calls } = await mountActions({ transitions: () => makeResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }) });
    assert.equal(calls.lost, 1);
  });

  it('test_an_empty_list_of_statuses_offers_no_choice_but_no_error', async () => {
    const { harness } = await mountActions({ transitions: () => makeResponse(200, { transitions: [] }) });
    const html = rawHtml(harness);
    assert.ok(!hasTestId(html, 'jira-status-error'));
    const select = byTestId(harness, 'jira-status-select-DEV-1');
    if (select.length) {
      const names = harness.findAll((n) => n.type === 'option', select[0]).map((o) => o.props.value).filter((v) => v);
      assert.deepEqual(names, []);
    }
    assert.ok(hasTestId(html, 'jira-comment-input'));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// JiraTab: the actions under the open task, reload after an approved action
// ---------------------------------------------------------------------------------------------------------------------

const PROJECTS = { projects: [{ key: 'DEV', name: 'Development' }] };
const jiraPage = (items) => ({ project: { key: 'DEV' }, items, next_before: null });
const itemsOf = (requests) => requests.filter((r) => r.method === 'GET' && /^\/api\/jira\/projects\/[^/]+\/items$/.test(r.pathname));

async function mountTab(pages, routes = {}) {
  const { default: JiraTab } = await loadSrcModule('pages/JiraTab.jsx');
  const { handler, log } = server(routes);
  const requests = installFetch((entry) => {
    if (entry.method === 'GET' && entry.pathname === '/api/jira/projects') return makeResponse(200, PROJECTS);
    if (entry.method === 'GET' && entry.pathname === '/api/people/handles') return makeResponse(200, { people: [{ username: 'ali' }] });
    if (itemsOf([entry]).length) {
      log.push(`${entry.method} ${entry.pathname}`);
      return makeResponse(200, pages.length > 1 ? pages.shift() : pages[0]);
    }
    return handler(entry);
  });
  const harness = createComponentHarness(JiraTab, { target: 'DEV', onSelectTarget: NOOP, onSessionLost: NOOP });
  harness.rerender();
  await settle(harness);
  return { harness, requests, log };
}

describe('JiraTab with the actions', () => {
  const first = jiraPage([makeIssue({ key: 'DEV-2', title: 'Second', status: null }), makeIssue({ key: 'DEV-1' })]);

  it('test_opening_a_task_shows_its_actions_and_loads_its_statuses_closed_tasks_have_none', async () => {
    const { harness, requests } = await mountTab([first]);
    let html = rawHtml(harness);
    assert.ok(!hasTestId(html, 'jira-comment-input') && !hasTestId(html, 'jira-status-submit'));
    assert.equal(requests.filter((r) => /transitions$/.test(r.pathname)).length, 0, 'no live read before a task is opened');
    await click(harness, 'jira-item-DEV-1');
    html = rawHtml(harness);
    assert.ok(hasTestId(html, 'jira-comment-input') && hasTestId(html, 'jira-status-select-DEV-1'));
    assert.ok(!hasTestId(html, 'jira-status-select-DEV-2'));
    assert.deepEqual(requests.filter((r) => /transitions$/.test(r.pathname)).map((r) => r.pathname), [TRANSITIONS_PATH('DEV-1')]);
    assert.ok(html.indexOf('jira-comment-input') > html.indexOf('jira-item-detail-DEV-1'), 'under the detail');
    await click(harness, 'jira-item-DEV-1');
    assert.ok(!hasTestId(rawHtml(harness), 'jira-comment-input'), 'closing the task closes the actions');
  });

  it('test_an_approved_action_refreshes_the_project_and_reloads_the_first_page', async () => {
    const after = jiraPage([makeIssue({ key: 'DEV-1', status: 'In Progress' })]);
    const { harness, requests, log } = await mountTab([first, after]);
    await click(harness, 'jira-item-DEV-1');
    await choose(harness, 'In Progress');
    await submit(harness, 'jira-status-submit');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    assert.equal(refreshes(requests).length, 1);
    assert.deepEqual(refreshes(requests)[0].body, { source: 'jira', target: 'DEV' });
    const steps = log.filter((l) => !/transitions$/.test(l));
    const iApprove = steps.findIndex((l) => /approve$/.test(l));
    const iRefresh = steps.indexOf('POST /api/browse/refresh');
    const iReload = steps.map((l, i) => (/^GET \/api\/jira\/projects\/DEV\/items/.test(l) ? i : -1)).filter((i) => i >= 0).pop();
    assert.ok(iApprove >= 0 && iRefresh > iApprove && iReload > iRefresh, `approve -> refresh -> reload: ${steps.join(' | ')}`);
    assert.equal(itemsOf(requests).length, 2);
    assert.ok(!itemsOf(requests)[1].search.has('before'), 'the reload is the first page');
    assert.ok(stripTags(rawHtml(harness)).includes('In Progress'), 'the new status shows in the list');
  });

  it('test_a_failed_approval_leaves_the_list_alone', async () => {
    const { harness, requests } = await mountTab([first], {
      approve: () => makeResponse(502, { error: { code: 'TARGET_ERROR', message: 'The service did not accept the action.' } }),
    });
    await click(harness, 'jira-item-DEV-1');
    await type(harness, 'jira-comment-input', 'hello');
    await submit(harness, 'jira-comment-submit');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    assert.equal(refreshes(requests).length, 0);
    assert.equal(itemsOf(requests).length, 1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Source scan and style
// ---------------------------------------------------------------------------------------------------------------------

describe('source scan of JiraItemActions.jsx', () => {
  const rel = 'components/JiraItemActions.jsx';

  it('test_no_raw_html_no_image_no_storage_no_fetch_no_link', () => {
    const source = stripJsComments(readSource(rel));
    assert.ok(!source.includes('dangerouslySetInnerHTML'), 'no dangerouslySetInnerHTML');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(source), 'no HTML writing');
    assert.ok(!/<img[\s/>]/i.test(source), 'no <img');
    assert.ok(!/new Image\(|createElement\(\s*['"]img['"]/.test(source), 'no created images');
    assert.ok(!/\bfetch\s*\(/.test(source), 'no fetch( in a component');
    assert.ok(!/localStorage|sessionStorage|document\.cookie/.test(source), 'no browser storage');
    assert.ok(!/<a[\s>]/.test(source) && !/\bhref\s*=/.test(source), 'no links');
    assert.ok(!/atlassian\.net|api\.slack\.com|ATATT/.test(source), 'knows no Jira address');
  });

  it('test_it_writes_only_through_ask_and_the_approval_card', () => {
    const source = stripJsComments(readSource(rel));
    for (const word of ['getJiraTransitions', 'askQuestion', 'approveAction', 'refreshBrowse', 'ActionCard', 'jiraTransitionCommand', 'jiraCommentCommand']) {
      assert.ok(source.includes(word), `JiraItemActions uses ${word}`);
    }
    assert.ok(/export\s+default\s+function\s+JiraItemActions|export\s+default\s+JiraItemActions/.test(source), 'default export JiraItemActions');
  });

  it('test_the_tab_wires_it_in_through_renderActions', () => {
    const source = stripJsComments(readSource('pages/JiraTab.jsx'));
    assert.ok(source.includes('JiraItemActions') && source.includes('renderActions'));
    assert.ok(!/\bfetch\s*\(/.test(source) && !source.includes('dangerouslySetInnerHTML') && !/<img[\s/>]/i.test(source));
  });

  it('test_api_js_exports_get_jira_transitions_and_keeps_the_cookie_style', () => {
    const source = stripJsComments(readSource('api.js'));
    assert.ok(/export\s+(async\s+)?function\s+getJiraTransitions\b/.test(source));
    assert.ok(!/localStorage|sessionStorage/.test(source));
  });
});

function parseCss(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  function block(from, media) {
    let i = from;
    for (;;) {
      const open = clean.indexOf('{', i);
      const close = clean.indexOf('}', i);
      if (open < 0 || (close >= 0 && close < open)) return close < 0 ? clean.length : close + 1;
      const prelude = clean.slice(i, open).trim();
      if (/^@(media|supports|layer|container)/.test(prelude)) {
        i = block(open + 1, /^@media/.test(prelude) ? prelude : media);
      } else if (/^@/.test(prelude)) {
        let depth = 1;
        let j = open + 1;
        while (j < clean.length && depth > 0) {
          if (clean[j] === '{') depth += 1;
          if (clean[j] === '}') depth -= 1;
          j += 1;
        }
        i = j;
      } else {
        const end = clean.indexOf('}', open);
        rules.push({ media, selector: prelude, body: clean.slice(open + 1, end) });
        i = end + 1;
      }
    }
  }
  block(0, null);
  return rules;
}

function selectorHasClass(selector, cls) {
  return new RegExp(`\\.${cls.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}(?![\\w-])`).test(selector);
}

describe('style of the new controls', () => {
  it('test_the_classes_of_the_new_controls_have_rules_and_use_theme_variables_only', async () => {
    const { harness } = await mountActions();
    const used = new Set();
    for (const id of ['jira-status-select-DEV-1', 'jira-status-submit', 'jira-comment-input', 'jira-comment-submit']) {
      for (const node of byTestId(harness, id)) {
        String(node.props.className || '').split(/\s+/).filter(Boolean).forEach((c) => used.add(c));
      }
    }
    const rules = parseCss(readSource('index.css'));
    const styled = [...used].filter((c) => rules.some((r) => selectorHasClass(r.selector, c)));
    assert.ok(styled.length >= 1, `at least one class of the controls has a rule in index.css (classes: ${[...used].join(', ')})`);
    const literal = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/;
    const touching = rules.filter((r) => [...used].some((c) => selectorHasClass(r.selector, c)) && !/\[data-provider/.test(r.selector));
    assert.deepEqual(touching.filter((r) => literal.test(r.body)).map((r) => r.selector), [], 'colours come from var(--...) in theme.css');
    const source = readSource('components/JiraItemActions.jsx');
    assert.ok(!/style=\{\{[^}]*(#[0-9a-fA-F]{3,8}|rgb)/.test(source), 'no colour literal in an inline style');
  });
});
