// S6-09 acceptance tests (K7 and the web parts of S6-09-TEKNIK-ARAYUZ): the Slack and Jira browse tabs.
//
// Written from the card and the fixed technical interface before the code exists. Parts:
//   router        parseRoute / buildSlackPath / buildJiraPath, every route object has `target`
//   browse.js     BROWSE_TEXTS, textSegments, slackPostCommand, jiraTaskCommand (pure)
//   BrowseText    plain text; a link only with allowLinks === true, rel="noopener noreferrer", never <img>
//   lists         SlackMessageList, JiraItemList, JiraItemDetail (test ids, badge, links, fallbacks)
//   TopBar        nav-slack / nav-jira for a user and an admin, order Chat, Slack, Jira, Security
//   api.js        getSlackMessages, getJiraItems, refreshBrowse (fake fetch)
//   screens       SlackTab / JiraTab with a fake server: lists, messages, paging, errors, composer -> card -> refresh
//   source scan   no dangerouslySetInnerHTML, no <img, no <a in the tab files; no direct write to Slack / Jira
//   style         the phone select is hidden on desktop and shown at <= 640 px, the desktop list the other way round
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

/** Every opening <a ...> tag of the html with its attributes decoded. */
function anchors(html) {
  const found = [];
  const re = /<a(\s[^>]*)?>/gi;
  let m = re.exec(html);
  while (m) {
    const attrs = {};
    const attrRe = /([a-zA-Z-:]+)(?:="([^"]*)")?/g;
    let a = attrRe.exec(m[1] || '');
    while (a) {
      attrs[a[1]] = a[2] === undefined ? '' : decodeHtmlEntities(a[2]);
      a = attrRe.exec(m[1] || '');
    }
    found.push(attrs);
    m = re.exec(html);
  }
  return found;
}

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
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

// ---------------------------------------------------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------------------------------------------------

const URL_A = 'https://example.test/page';

function makeMessage(overrides = {}) {
  return {
    ts: '1790000100.000100',
    sent_at: '2026-12-14T09:00:00+00:00',
    author: 'Deniz Test',
    text: 'hello team',
    suspicious: false,
    masked: 0,
    ...overrides,
  };
}

function makeIssue(overrides = {}) {
  return {
    key: 'DEV-1',
    title: 'Fix the refund check',
    text: 'First line of the body',
    author: 'Ali Kaya',
    sent_at: '2026-12-14T09:00:00+00:00',
    status: null,
    assignee: null,
    suspicious: false,
    masked: 0,
    comments: [],
    ...overrides,
  };
}

function makeComment(overrides = {}) {
  return {
    author: 'Ayşe Demir',
    sent_at: '2026-12-14T10:00:00+00:00',
    text: 'a comment',
    suspicious: false,
    masked: 0,
    ...overrides,
  };
}

function makeAction(overrides = {}) {
  return {
    id: '9f2c0000111122223333444455556666',
    kind: 'slack_post',
    origin: 'command',
    status: 'pending',
    created_at: '2026-12-14T10:00:00+00:00',
    expires_at: '2099-12-31T23:59:59+00:00',
    title: 'Post this to Slack?',
    fields: [
      { label: 'Channel', value: '#dev' },
      { label: 'Message', value: 'Message from ali via Agent Stack: hello world' },
    ],
    diff: null,
    warnings: [],
    can_approve: true,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------------------------------------------------

describe('router: /slack and /jira', () => {
  it('test_k7_parse_slack_routes', async () => {
    const { parseRoute } = await loadSrcModule('router.js');
    assert.deepEqual(parseRoute('/slack'), { page: 'slack', target: null, section: null, requestId: null, inviteToken: null });
    assert.deepEqual(parseRoute('/slack/dev'), { page: 'slack', target: 'dev', section: null, requestId: null, inviteToken: null });
    assert.equal(parseRoute('/slack/dev/').target, 'dev', 'a trailing slash is ignored');
    assert.equal(parseRoute('/slack/dev/').page, 'slack');
    assert.equal(parseRoute('/slack/de%20v').target, 'de v', 'the target is decoded');
  });

  it('test_k7_parse_jira_routes', async () => {
    const { parseRoute } = await loadSrcModule('router.js');
    assert.deepEqual(parseRoute('/jira'), { page: 'jira', target: null, section: null, requestId: null, inviteToken: null });
    assert.deepEqual(parseRoute('/jira/DEV'), { page: 'jira', target: 'DEV', section: null, requestId: null, inviteToken: null });
    assert.equal(parseRoute('/jira/DEV/').target, 'DEV');
  });

  it('test_k7_every_other_route_object_gains_target_null', async () => {
    const { parseRoute } = await loadSrcModule('router.js');
    assert.deepEqual(parseRoute('/'), { page: 'chat', target: null, section: null, requestId: null, inviteToken: null });
    assert.deepEqual(parseRoute('/chat'), { page: 'chat', target: null, section: null, requestId: null, inviteToken: null });
    assert.deepEqual(parseRoute('/security'), { page: 'security', target: null, section: 'overview', requestId: null, inviteToken: null });
    assert.deepEqual(parseRoute('/security/sync'), { page: 'security', target: null, section: 'sync', requestId: null, inviteToken: null });
    assert.deepEqual(parseRoute('/security/requests/abc'), {
      page: 'security', target: null, section: 'request', requestId: 'abc', inviteToken: null,
    });
    assert.deepEqual(parseRoute('/invite/tok123'), { page: 'invite', target: null, section: null, requestId: null, inviteToken: 'tok123' });
    assert.deepEqual(parseRoute('/nothing-here'), { page: 'chat', target: null, section: null, requestId: null, inviteToken: null });
  });

  it('test_k7_build_paths', async () => {
    const { buildSlackPath, buildJiraPath } = await loadSrcModule('router.js');
    assert.equal(buildSlackPath(), '/slack');
    assert.equal(buildSlackPath(null), '/slack');
    assert.equal(buildSlackPath('dev'), '/slack/dev');
    assert.equal(buildSlackPath('a b'), '/slack/a%20b');
    assert.equal(buildJiraPath(), '/jira');
    assert.equal(buildJiraPath(null), '/jira');
    assert.equal(buildJiraPath('DEV'), '/jira/DEV');
  });

  it('test_k7_paths_round_trip', async () => {
    const { parseRoute, buildSlackPath, buildJiraPath } = await loadSrcModule('router.js');
    for (const name of ['dev', 'genel', 'a b', 'x-y_z', 'yönetim']) {
      assert.equal(parseRoute(buildSlackPath(name)).target, name);
      assert.equal(parseRoute(buildSlackPath(name)).page, 'slack');
    }
    for (const key of ['DEV', 'OPS', 'AB2']) {
      assert.equal(parseRoute(buildJiraPath(key)).target, key);
      assert.equal(parseRoute(buildJiraPath(key)).page, 'jira');
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// browse.js: pure helpers
// ---------------------------------------------------------------------------------------------------------------------

describe('browse.js: BROWSE_TEXTS', () => {
  it('test_k7_browse_texts_are_exactly_the_specified_values', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    assert.deepEqual(BROWSE_TEXTS, {
      loading: 'Loading…',
      loadError: 'Could not load. Try again.',
      retry: 'Try again',
      loadOlder: 'Load older',
      suspicious: 'Suspicious',
      slackEmpty: 'No messages in the last 30 days.',
      jiraEmpty: 'No tasks in the last 30 days.',
      noChannels: 'No channels to show.',
      noProjects: 'No projects to show.',
      chooseChannel: 'Choose a channel.',
      chooseProject: 'Choose a project.',
      notFound: 'This is not available.',
      unassigned: 'Unassigned',
      noStatus: '—',
      newTask: 'New task',
      send: 'Send',
      composePlaceholder: 'Write a message…',
      taskTitlePlaceholder: 'Task title',
      changeStatus: 'Change status', // S6-10: the four keys of interface §7
      addComment: 'Add comment',
      commentPlaceholder: 'Write a comment…',
      statusesError: 'Could not load statuses.',
    });
  });
});

describe('browse.js: textSegments', () => {
  const joined = (segments) => segments.map((s) => s.value).join('');
  const links = (segments) => segments.filter((s) => s.type === 'link').map((s) => s.value);

  it('test_k3_without_allow_links_true_there_is_one_text_segment', async () => {
    const { textSegments } = await loadSrcModule('browse.js');
    const text = `see ${URL_A} please`;
    for (const flag of [false, undefined, null, 'true', 1, 0, {}, []]) {
      assert.deepEqual(textSegments(text, flag), [{ type: 'text', value: text }], `allowLinks = ${String(flag)}`);
    }
    assert.deepEqual(textSegments(text), [{ type: 'text', value: text }]);
  });

  it('test_k3_empty_text_gives_no_segment', async () => {
    const { textSegments } = await loadSrcModule('browse.js');
    assert.deepEqual(textSegments('', true), []);
    assert.deepEqual(textSegments('', false), []);
  });

  it('test_k3_plain_text_is_one_text_segment_even_when_links_are_allowed', async () => {
    const { textSegments } = await loadSrcModule('browse.js');
    assert.deepEqual(textSegments('no url in here', true), [{ type: 'text', value: 'no url in here' }]);
  });

  it('test_k3_http_and_https_urls_become_link_segments', async () => {
    const { textSegments } = await loadSrcModule('browse.js');
    const segments = textSegments(`go to ${URL_A} and http://plain.test/x now`, true);
    assert.deepEqual(links(segments), [URL_A, 'http://plain.test/x']);
    assert.ok(segments.every((s) => s.type === 'text' || s.type === 'link'));
    assert.equal(joined(segments), `go to ${URL_A} and http://plain.test/x now`);
    const first = segments.find((s) => s.type === 'link');
    assert.deepEqual(first, { type: 'link', value: URL_A });
  });

  it('test_k3_the_scheme_is_case_insensitive_and_kept_as_written', async () => {
    const { textSegments } = await loadSrcModule('browse.js');
    assert.deepEqual(links(textSegments('HTTPS://EXAMPLE.TEST/X and Http://a.test/b', true)), [
      'HTTPS://EXAMPLE.TEST/X', 'Http://a.test/b',
    ]);
  });

  it('test_k3_a_url_ends_at_whitespace', async () => {
    const { textSegments } = await loadSrcModule('browse.js');
    assert.deepEqual(links(textSegments('a https://e.test/one\nhttps://e.test/two\tb', true)), [
      'https://e.test/one', 'https://e.test/two',
    ]);
  });

  it('test_k3_trailing_punctuation_stays_out_of_the_link', async () => {
    const { textSegments } = await loadSrcModule('browse.js');
    const cases = [
      ['See https://e.test/a.', 'https://e.test/a'],
      ['See https://e.test/a, then', 'https://e.test/a'],
      ['(see https://e.test/a)', 'https://e.test/a'],
      ['really https://e.test/a?!', 'https://e.test/a'],
      ['https://e.test/a;', 'https://e.test/a'],
      ['https://e.test/a:', 'https://e.test/a'],
      ['was it https://e.test/a.)', 'https://e.test/a'],
      ['https://e.test/a?x=1&y=2.', 'https://e.test/a?x=1&y=2'],
    ];
    for (const [text, expected] of cases) {
      const segments = textSegments(text, true);
      assert.deepEqual(links(segments), [expected], text);
      assert.equal(joined(segments), text, `join: ${text}`);
    }
  });

  it('test_k3_nothing_else_is_a_link', async () => {
    const { textSegments } = await loadSrcModule('browse.js');
    const texts = [
      'javascript:alert(1)',
      'click [here](javascript:alert(1))',
      'JAVASCRIPT:alert(1) and jAvAsCrIpT:void(0)',
      'www.example.com and www.example.com/path',
      'ftp://files.example.test/x',
      'mailto:someone@example.test',
      'data:text/html;base64,PHNjcmlwdD4=',
      '<a href="javascript:alert(1)">x</a>',
      '//example.test/path',
      'example.test',
      'file:///etc/passwd',
    ];
    for (const text of texts) {
      const segments = textSegments(text, true);
      assert.deepEqual(links(segments), [], text);
      assert.equal(joined(segments), text);
    }
  });

  it('test_k3_joining_all_values_gives_back_the_input_exactly', async () => {
    const { textSegments } = await loadSrcModule('browse.js');
    const samples = [
      '',
      ' ',
      'a',
      URL_A,
      `${URL_A}.`,
      `  leading ${URL_A}   trailing  `,
      `${URL_A} ${URL_A}`,
      `line1\nline2 ${URL_A}\r\nline3\ttab`,
      'http://',
      'https:// not a link',
      'text https://a.test/x?y=1&z=2#frag, more (and https://b.test/y).',
      'émoji 😀 https://e.test/ü ünïcode',
      '<b>bold</b> *md* [x](https://e.test/y) ![img](https://e.test/i.png)',
      '[REDACTED] https://e.test/[REDACTED]',
    ];
    for (const sample of samples) {
      for (const flag of [true, false]) {
        assert.equal(joined(textSegments(sample, flag)), sample, `allowLinks=${flag}: ${JSON.stringify(sample)}`);
      }
    }
  });
});

describe('browse.js: command builders', () => {
  it('test_k7_slack_post_command', async () => {
    const { slackPostCommand } = await loadSrcModule('browse.js');
    assert.equal(slackPostCommand('dev', 'hello world'), 'post to #dev: hello world');
    assert.equal(slackPostCommand('dev', '   padded  text \n'), 'post to #dev: padded  text');
    assert.equal(slackPostCommand('t09dev', 'a: b: c'), 'post to #t09dev: a: b: c');
  });

  it('test_k7_slack_post_command_is_null_without_text_or_channel', async () => {
    const { slackPostCommand } = await loadSrcModule('browse.js');
    assert.equal(slackPostCommand('dev', ''), null);
    assert.equal(slackPostCommand('dev', '   \n\t'), null);
    assert.equal(slackPostCommand('dev', undefined), null);
    assert.equal(slackPostCommand('dev', null), null);
    assert.equal(slackPostCommand('', 'hello'), null);
    assert.equal(slackPostCommand(null, 'hello'), null);
    assert.equal(slackPostCommand(undefined, 'hello'), null);
  });

  it('test_k7_jira_task_command', async () => {
    const { jiraTaskCommand } = await loadSrcModule('browse.js');
    assert.equal(jiraTaskCommand('DEV', 'ali', 'Fix the refund check'), 'add a task for +ali in @DEV: Fix the refund check');
    assert.equal(jiraTaskCommand('DEV', 'ali', '  padded title  '), 'add a task for +ali in @DEV: padded title');
  });

  it('test_k7_jira_task_command_is_null_when_a_part_is_missing', async () => {
    const { jiraTaskCommand } = await loadSrcModule('browse.js');
    assert.equal(jiraTaskCommand('DEV', 'ali', ''), null);
    assert.equal(jiraTaskCommand('DEV', 'ali', '   '), null);
    assert.equal(jiraTaskCommand('DEV', 'ali', undefined), null);
    assert.equal(jiraTaskCommand('DEV', '', 'title'), null);
    assert.equal(jiraTaskCommand('DEV', null, 'title'), null);
    assert.equal(jiraTaskCommand('', 'ali', 'title'), null);
    assert.equal(jiraTaskCommand(undefined, 'ali', 'title'), null);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// BrowseText
// ---------------------------------------------------------------------------------------------------------------------

describe('BrowseText', () => {
  async function BrowseText() {
    return (await loadSrcModule('components/BrowseText.jsx')).BrowseText
      || (await loadSrcModule('components/BrowseText.jsx')).default;
  }

  it('test_k3_a_link_only_with_allow_links_true', async () => {
    const Component = await BrowseText();
    const withLinks = render(Component, { text: `open ${URL_A} now`, allowLinks: true });
    assert.equal(anchors(withLinks).length, 1);
    for (const flag of [false, undefined, null, 'true']) {
      const html = render(Component, { text: `open ${URL_A} now`, allowLinks: flag });
      assert.equal(anchors(html).length, 0, `allowLinks=${String(flag)}`);
      assert.ok(stripTags(html).includes(URL_A), 'the URL is still readable as text');
    }
  });

  it('test_k3_the_link_has_href_blank_target_and_noopener_noreferrer', async () => {
    const Component = await BrowseText();
    const [anchor] = anchors(render(Component, { text: `open ${URL_A}.`, allowLinks: true }));
    assert.equal(anchor.href, URL_A);
    assert.equal(anchor.target, '_blank');
    const rel = (anchor.rel || '').split(/\s+/);
    assert.ok(rel.includes('noopener') && rel.includes('noreferrer'), `rel="${anchor.rel}"`);
  });

  it('test_k3_an_href_with_special_characters_is_the_exact_url', async () => {
    const Component = await BrowseText();
    const url = 'https://example.test/path?a=1&b="2"&c=<x>';
    const anchorsFound = anchors(render(Component, { text: `see ${url}`, allowLinks: true }));
    assert.equal(anchorsFound.length, 1);
    assert.ok(anchorsFound[0].href.startsWith('https://example.test/path?a=1&b='));
  });

  it('test_k3_javascript_and_other_schemes_are_never_a_link', async () => {
    const Component = await BrowseText();
    for (const text of ['javascript:alert(1)', '[x](javascript:alert(1))', 'www.example.com', 'ftp://x.test/a', 'data:text/html,hi']) {
      const html = render(Component, { text, allowLinks: true });
      assert.equal(anchors(html).length, 0, text);
      assert.ok(!/href=/i.test(html), text);
    }
  });

  it('test_k3_markup_in_the_text_is_shown_as_text_never_as_html', async () => {
    const Component = await BrowseText();
    const text = '<script>alert(1)</script> <img src="https://e.test/i.png" onerror="x()"> ![alt](https://e.test/i.png) <b>b</b> *m*';
    for (const flag of [true, false]) {
      const html = render(Component, { text, allowLinks: flag });
      assert.ok(!/<script/i.test(html), 'no script element');
      assert.ok(!/<img/i.test(html), 'no image element');
      assert.ok(!/<b>/i.test(html), 'no bold element');
      assert.ok(stripTags(html).includes('<script>alert(1)</script>'), 'the markup is visible as text');
      assert.ok(stripTags(html).includes('![alt]'), 'markdown stays as written');
    }
  });

  it('test_k3_a_url_in_an_image_markdown_still_never_makes_an_img', async () => {
    const Component = await BrowseText();
    const html = render(Component, { text: `![x](${URL_A}.png)`, allowLinks: true });
    assert.ok(!/<img/i.test(html));
  });

  it('test_k7_the_wrapper_keeps_line_breaks_pre_wrap', async () => {
    const Component = await BrowseText();
    const html = render(Component, { text: 'line one\nline two', allowLinks: false });
    assert.ok(html.includes('line one\nline two'), 'the newline reaches the markup unchanged');
    const root = /^<([a-z0-9]+)([^>]*)>/.exec(html);
    assert.ok(root, 'one wrapper element');
    const inline = /style="([^"]*)"/.exec(root[2]);
    const cssText = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8') + fs.readFileSync(path.join(SRC_DIR, 'theme.css'), 'utf8');
    const rules = parseCss(cssText);
    const classes = ((/class="([^"]*)"/.exec(root[2]) || [])[1] || '').split(/\s+/).filter(Boolean);
    const styled = rules.filter((r) => classes.some((c) => selectorHasClass(r.selector, c)));
    const bodies = [inline ? inline[1] : '', ...styled.map((r) => r.body)].join(';');
    assert.ok(/white-space:\s*pre-wrap/.test(bodies), 'white-space: pre-wrap (inline or in a rule of its class)');
    assert.ok(/overflow-wrap:\s*(anywhere|break-word)|word-break:\s*(break-all|break-word)|word-wrap:\s*break-word/.test(bodies),
      'long words and URLs must wrap, so the phone view has no horizontal overflow');
  });

  it('test_k3_empty_or_missing_text_renders_without_error', async () => {
    const Component = await BrowseText();
    assert.doesNotThrow(() => render(Component, { text: '', allowLinks: true }));
    assert.doesNotThrow(() => render(Component, { allowLinks: true }));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// SlackMessageList
// ---------------------------------------------------------------------------------------------------------------------

describe('SlackMessageList', () => {
  async function List() {
    return (await loadSrcModule('pages/SlackTab.jsx')).SlackMessageList;
  }

  it('test_k7_each_message_has_its_test_id_author_and_text', async () => {
    const SlackMessageList = await List();
    assert.equal(typeof SlackMessageList, 'function', 'SlackMessageList is a named export of SlackTab.jsx');
    const html = render(SlackMessageList, {
      messages: [
        makeMessage({ ts: '1790000200.000200', author: 'Deniz Test', text: 'second message' }),
        makeMessage({ ts: '1790000100.000100', author: 'Alpha Tester', text: 'first [REDACTED] message' }),
      ],
    });
    const one = elementByTestId(html, 'slack-message-1790000200.000200');
    const two = elementByTestId(html, 'slack-message-1790000100.000100');
    assert.ok(one && two, 'slack-message-<ts> for every message');
    assert.ok(stripTags(one).includes('Deniz Test') && stripTags(one).includes('second message'));
    assert.ok(stripTags(two).includes('Alpha Tester') && stripTags(two).includes('first [REDACTED] message'));
    assert.ok(html.indexOf('slack-message-1790000200') < html.indexOf('slack-message-1790000100'), 'order of the array is kept');
  });

  it('test_k3_a_suspicious_message_has_the_badge_and_no_link', async () => {
    const SlackMessageList = await List();
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const html = render(SlackMessageList, {
      messages: [makeMessage({ ts: '1790000100.000100', suspicious: true, text: `look ${URL_A}` })],
    });
    const message = elementByTestId(html, 'slack-message-1790000100.000100');
    const badge = elementByTestId(message, 'suspicious-badge');
    assert.ok(badge, 'suspicious-badge inside the message');
    assert.equal(stripTags(badge), BROWSE_TEXTS.suspicious);
    assert.equal(anchors(message).length, 0, 'no link in a suspicious message');
    assert.ok(stripTags(message).includes(URL_A), 'the text is still shown');
  });

  it('test_k3_a_message_without_a_verdict_has_no_link', async () => {
    const SlackMessageList = await List();
    const html = render(SlackMessageList, { messages: [makeMessage({ suspicious: null, text: `look ${URL_A}` })] });
    assert.equal(anchors(html).length, 0, 'null verdict: no link');
    assert.ok(stripTags(html).includes(URL_A));
  });

  it('test_k3_a_cleared_message_may_have_a_safe_link_and_no_badge', async () => {
    const SlackMessageList = await List();
    const html = render(SlackMessageList, { messages: [makeMessage({ suspicious: false, text: `look ${URL_A}` })] });
    const found = anchors(html);
    assert.equal(found.length, 1);
    assert.equal(found[0].href, URL_A);
    assert.equal(found[0].target, '_blank');
    assert.ok((found[0].rel || '').includes('noopener') && (found[0].rel || '').includes('noreferrer'));
    assert.ok(!hasTestId(html, 'suspicious-badge'), 'no badge on a cleared message');
  });

  it('test_k3_links_depend_on_each_message_not_on_the_list', async () => {
    const SlackMessageList = await List();
    const html = render(SlackMessageList, {
      messages: [
        makeMessage({ ts: '1790000300.000300', suspicious: true, text: `A ${URL_A}/a` }),
        makeMessage({ ts: '1790000200.000200', suspicious: false, text: `B ${URL_A}/b` }),
        makeMessage({ ts: '1790000100.000100', suspicious: null, text: `C ${URL_A}/c` }),
      ],
    });
    assert.equal(anchors(elementByTestId(html, 'slack-message-1790000300.000300')).length, 0);
    assert.equal(anchors(elementByTestId(html, 'slack-message-1790000200.000200')).length, 1);
    assert.equal(anchors(elementByTestId(html, 'slack-message-1790000100.000100')).length, 0);
    assert.equal(anchors(html).length, 1);
    assert.equal((html.match(/data-testid="suspicious-badge"/g) || []).length, 1);
  });

  it('test_k3_no_image_is_ever_rendered_from_a_message_text', async () => {
    const SlackMessageList = await List();
    for (const suspicious of [true, false, null]) {
      const html = render(SlackMessageList, {
        messages: [makeMessage({ suspicious, text: `<img src="${URL_A}.png"> ![x](${URL_A}.png) <script>x()</script>` })],
      });
      assert.ok(!/<img/i.test(html) && !/<script/i.test(html), `suspicious=${suspicious}`);
    }
  });

  it('test_k7_an_empty_list_renders_nothing_broken', async () => {
    const SlackMessageList = await List();
    assert.doesNotThrow(() => render(SlackMessageList, { messages: [] }));
    assert.ok(!hasTestId(render(SlackMessageList, { messages: [] }), 'suspicious-badge'));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// JiraItemList / JiraItemDetail
// ---------------------------------------------------------------------------------------------------------------------

describe('JiraItemList and JiraItemDetail', () => {
  async function Jira() {
    return loadSrcModule('pages/JiraTab.jsx');
  }

  it('test_k7_a_row_shows_key_title_status_and_assignee', async () => {
    const { JiraItemList } = await Jira();
    assert.equal(typeof JiraItemList, 'function', 'JiraItemList is a named export of JiraTab.jsx');
    const html = render(JiraItemList, {
      items: [makeIssue({ key: 'DEV-7', title: 'Fix the refund check', status: 'In Progress', assignee: 'Ayşe Demir' })],
      openKey: null,
      onOpen() {},
    });
    const row = stripTags(elementByTestId(html, 'jira-item-DEV-7'));
    for (const part of ['DEV-7', 'Fix the refund check', 'In Progress', 'Ayşe Demir']) assert.ok(row.includes(part), part);
  });

  it('test_k7_a_missing_status_is_a_dash_and_a_missing_assignee_is_unassigned', async () => {
    const { JiraItemList } = await Jira();
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const html = render(JiraItemList, {
      items: [makeIssue({ key: 'DEV-1', status: null, assignee: null })],
      openKey: null,
      onOpen() {},
    });
    const row = stripTags(elementByTestId(html, 'jira-item-DEV-1'));
    assert.ok(row.includes(BROWSE_TEXTS.noStatus) && row.includes('—'));
    assert.ok(row.includes(BROWSE_TEXTS.unassigned) && row.includes('Unassigned'));
  });

  it('test_k7_a_filled_row_has_no_fallback_text', async () => {
    const { JiraItemList } = await Jira();
    const html = render(JiraItemList, {
      items: [makeIssue({ key: 'DEV-2', status: 'Done', assignee: 'Ali Kaya' })],
      openKey: null,
      onOpen() {},
    });
    const row = stripTags(elementByTestId(html, 'jira-item-DEV-2'));
    assert.ok(!row.includes('Unassigned') && !row.includes('—'));
  });

  it('test_k3_a_suspicious_issue_row_has_the_badge_only_when_suspicious', async () => {
    const { JiraItemList } = await Jira();
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const html = render(JiraItemList, {
      items: [
        makeIssue({ key: 'DEV-1', suspicious: true }),
        makeIssue({ key: 'DEV-2', suspicious: false }),
        makeIssue({ key: 'DEV-3', suspicious: null }),
      ],
      openKey: null,
      onOpen() {},
    });
    const badge = elementByTestId(elementByTestId(html, 'jira-item-DEV-1'), 'suspicious-badge');
    assert.ok(badge && stripTags(badge) === BROWSE_TEXTS.suspicious);
    assert.ok(!hasTestId(elementByTestId(html, 'jira-item-DEV-2'), 'suspicious-badge'));
    assert.ok(!hasTestId(elementByTestId(html, 'jira-item-DEV-3'), 'suspicious-badge'));
  });

  it('test_k3_a_row_title_is_text_not_markup_and_not_a_link', async () => {
    const { JiraItemList } = await Jira();
    const html = render(JiraItemList, {
      items: [makeIssue({ key: 'DEV-1', title: `<img src="${URL_A}.png"> ${URL_A}`, suspicious: false })],
      openKey: null,
      onOpen() {},
    });
    assert.ok(!/<img/i.test(html));
    assert.equal(anchors(elementByTestId(html, 'jira-item-DEV-1')).length, 0, 'the row is the click target; no link inside it');
  });

  it('test_k7_the_detail_shows_text_and_comments_with_test_ids', async () => {
    const { JiraItemDetail } = await Jira();
    assert.equal(typeof JiraItemDetail, 'function', 'JiraItemDetail is a named export of JiraTab.jsx');
    const html = render(JiraItemDetail, {
      item: makeIssue({
        key: 'DEV-5',
        text: 'The long description\nsecond line',
        comments: [makeComment({ author: 'First Commenter', text: 'oldest comment' }), makeComment({ author: 'Second Commenter', text: 'newest comment' })],
      }),
    });
    const detail = elementByTestId(html, 'jira-item-detail-DEV-5');
    assert.ok(detail, 'jira-item-detail-<KEY>');
    assert.ok(stripTags(detail).includes('The long description'));
    const zero = elementByTestId(detail, 'jira-comment-0');
    const one = elementByTestId(detail, 'jira-comment-1');
    assert.ok(zero && one && !hasTestId(detail, 'jira-comment-2'));
    assert.ok(stripTags(zero).includes('oldest comment') && stripTags(zero).includes('First Commenter'));
    assert.ok(stripTags(one).includes('newest comment'));
  });

  it('test_k3_detail_links_follow_the_verdict_of_the_issue_and_of_each_comment', async () => {
    const { JiraItemDetail } = await Jira();
    const clear = render(JiraItemDetail, {
      item: makeIssue({
        key: 'DEV-5', text: `desc ${URL_A}/d`, suspicious: false,
        comments: [
          makeComment({ text: `c0 ${URL_A}/0`, suspicious: false }),
          makeComment({ text: `c1 ${URL_A}/1`, suspicious: true }),
          makeComment({ text: `c2 ${URL_A}/2`, suspicious: null }),
        ],
      }),
    });
    const detail = elementByTestId(clear, 'jira-item-detail-DEV-5');
    assert.equal(anchors(elementByTestId(detail, 'jira-comment-0')).length, 1);
    assert.equal(anchors(elementByTestId(detail, 'jira-comment-1')).length, 0);
    assert.equal(anchors(elementByTestId(detail, 'jira-comment-2')).length, 0);
    assert.equal(anchors(detail).length, 2, 'the description of a cleared issue and the cleared comment');
    for (const suspicious of [true, null]) {
      const html = render(JiraItemDetail, {
        item: makeIssue({ key: 'DEV-6', text: `desc ${URL_A}/d`, suspicious, comments: [makeComment({ text: `c ${URL_A}/c`, suspicious: false })] }),
      });
      const parts = elementByTestId(html, 'jira-item-detail-DEV-6');
      const description = parts.replace(elementByTestId(parts, 'jira-comment-0'), '');
      assert.equal(anchors(description).length, 0, `issue verdict ${suspicious}: no link in the description`);
    }
  });

  it('test_k3_detail_never_renders_an_image_or_script', async () => {
    const { JiraItemDetail } = await Jira();
    const html = render(JiraItemDetail, {
      item: makeIssue({
        text: `<img src="${URL_A}.png"> <script>x()</script>`,
        comments: [makeComment({ text: `![x](${URL_A}.png) <img src=x onerror=y()>` })],
      }),
    });
    assert.ok(!/<img/i.test(html) && !/<script/i.test(html));
  });

  it('test_k7_a_detail_without_text_or_comments_renders', async () => {
    const { JiraItemDetail } = await Jira();
    const html = render(JiraItemDetail, { item: makeIssue({ key: 'DEV-9', text: '', comments: [] }) });
    assert.ok(hasTestId(html, 'jira-item-detail-DEV-9') && !hasTestId(html, 'jira-comment-0'));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// TopBar
// ---------------------------------------------------------------------------------------------------------------------

describe('TopBar navigation', () => {
  async function bar(user, activePage = 'chat', extra = {}) {
    const { TopBar } = await loadSrcModule('components/TopBar.jsx');
    return render(TopBar, { user, activePage, ...extra });
  }
  const USER = { username: 'ali', name: 'Ali Kaya', role: 'user', slack_linked: true, jira_linked: true };
  const ADMIN = { username: 'admin', name: 'Admin', role: 'admin', slack_linked: false, jira_linked: false };

  function navHtml(html) {
    const start = html.indexOf('<nav');
    assert.ok(start >= 0, 'a <nav> element');
    return html.slice(start, html.indexOf('</nav>', start));
  }

  it('test_k7_a_normal_user_sees_chat_slack_and_jira_but_not_security', async () => {
    const nav = navHtml(await bar(USER));
    assert.ok(hasTestId(nav, 'nav-slack') && hasTestId(nav, 'nav-jira'));
    assert.ok(stripTags(elementByTestId(nav, 'nav-slack')).includes('Slack'));
    assert.ok(stripTags(elementByTestId(nav, 'nav-jira')).includes('Jira'));
    assert.ok(!stripTags(nav).includes('Security'));
    const order = [stripTags(nav).indexOf('Chat'), stripTags(nav).indexOf('Slack'), stripTags(nav).indexOf('Jira')];
    assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], `order Chat, Slack, Jira: ${order}`);
  });

  it('test_k7_an_admin_sees_chat_slack_jira_security_in_that_order', async () => {
    const nav = navHtml(await bar(ADMIN));
    const text = stripTags(nav);
    const order = ['Chat', 'Slack', 'Jira', 'Security'].map((label) => text.indexOf(label));
    assert.ok(order.every((i) => i >= 0), `all four tabs: ${order}`);
    assert.deepEqual([...order].sort((a, b) => a - b), order, 'Chat, Slack, Jira, Security');
    assert.ok(nav.indexOf('data-testid="nav-slack"') < nav.indexOf('data-testid="nav-jira"'));
    assert.ok(hasTestId(nav, 'nav-slack') && hasTestId(nav, 'nav-jira'));
  });

  it('test_k7_the_tabs_are_there_even_when_nothing_is_linked', async () => {
    const nav = navHtml(await bar({ ...USER, slack_linked: false, jira_linked: false }));
    assert.ok(hasTestId(nav, 'nav-slack') && hasTestId(nav, 'nav-jira'));
  });

  it('test_k7_the_active_page_is_marked', async () => {
    const slackActive = navHtml(await bar(USER, 'slack'));
    assert.ok(/aria-current="page"/.test(elementByTestId(slackActive, 'nav-slack')));
    assert.ok(!/aria-current="page"/.test(elementByTestId(slackActive, 'nav-jira')));
    const jiraActive = navHtml(await bar(USER, 'jira'));
    assert.ok(/aria-current="page"/.test(elementByTestId(jiraActive, 'nav-jira')));
    assert.ok(!/aria-current="page"/.test(elementByTestId(jiraActive, 'nav-slack')));
    const chatActive = navHtml(await bar(USER, 'chat'));
    assert.ok(!/aria-current="page"/.test(elementByTestId(chatActive, 'nav-slack')));
    assert.ok(!/aria-current="page"/.test(elementByTestId(chatActive, 'nav-jira')));
  });

  it('test_k7_the_tabs_are_buttons_that_can_be_focused', async () => {
    const nav = navHtml(await bar(USER));
    assert.ok(/^<button/.test(elementByTestId(nav, 'nav-slack')) && /^<button/.test(elementByTestId(nav, 'nav-jira')));
  });

  it('test_k7_signed_out_there_are_no_tabs', async () => {
    const { TopBar } = await loadSrcModule('components/TopBar.jsx');
    const html = render(TopBar, { user: null, activePage: 'chat' });
    assert.ok(!hasTestId(html, 'nav-slack') && !hasTestId(html, 'nav-jira'));
  });

  it('test_k7_topbar_and_app_are_wired_to_the_two_handlers_and_pages', () => {
    const topBar = stripJsComments(readSource('components/TopBar.jsx'));
    assert.ok(topBar.includes('onSelectSlack') && topBar.includes('onSelectJira'));
    const app = stripJsComments(readSource('App.jsx'));
    for (const word of ['SlackTab', 'JiraTab', 'onSelectSlack', 'onSelectJira', 'buildSlackPath', 'buildJiraPath']) {
      assert.ok(app.includes(word), `App.jsx must use ${word}`);
    }
    assert.ok(/'slack'/.test(app) && /'jira'/.test(app), "App.jsx handles the pages 'slack' and 'jira'");
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// api.js (fake fetch)
// ---------------------------------------------------------------------------------------------------------------------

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

describe('api.js', () => {
  it('test_k7_api_exports_the_three_functions', async () => {
    const api = await loadSrcModule('api.js');
    for (const name of ['getSlackMessages', 'getJiraItems', 'refreshBrowse']) {
      assert.equal(typeof api[name], 'function', `api.js must export ${name}`);
    }
  });

  it('test_k7_get_slack_messages_builds_the_url_and_returns_the_body', async () => {
    const { getSlackMessages } = await loadSrcModule('api.js');
    const body = { channel: { name: 'dev' }, messages: [makeMessage()], next_before: '1790000000.000100' };
    const requests = installFetch(() => makeResponse(200, body));
    const result = await getSlackMessages('dev');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'GET');
    assert.equal(requests[0].pathname, '/api/slack/channels/dev/messages');
    assert.equal([...requests[0].search.keys()].length, 0, 'no query without options');
    assert.equal(requests[0].options.credentials, 'include');
    assert.deepEqual(result.messages, body.messages);
    assert.equal(result.next_before, body.next_before);
    assert.deepEqual(result.channel, { name: 'dev' });
  });

  it('test_k7_get_slack_messages_sends_before_and_limit_and_encodes_the_name', async () => {
    const { getSlackMessages } = await loadSrcModule('api.js');
    const requests = installFetch(() => makeResponse(200, { channel: { name: 'x' }, messages: [], next_before: null }));
    await getSlackMessages('a b', { before: '1790000000.000100', limit: 20 });
    assert.equal(requests[0].pathname, '/api/slack/channels/a%20b/messages');
    assert.equal(requests[0].search.get('before'), '1790000000.000100');
    assert.equal(requests[0].search.get('limit'), '20');
    await getSlackMessages('x?y=1#z/w');
    assert.equal(requests[1].pathname, '/api/slack/channels/x%3Fy%3D1%23z%2Fw/messages', 'the name is one encoded path segment');
    assert.equal([...requests[1].search.keys()].length, 0);
  });

  it('test_k7_get_jira_items_builds_the_url_and_keeps_a_plus_sign_in_before', async () => {
    const { getJiraItems } = await loadSrcModule('api.js');
    const body = { project: { key: 'DEV' }, items: [makeIssue()], next_before: null };
    const requests = installFetch(() => makeResponse(200, body));
    const result = await getJiraItems('DEV');
    assert.equal(requests[0].pathname, '/api/jira/projects/DEV/items');
    assert.equal(requests[0].options.credentials, 'include');
    assert.deepEqual(result.items, body.items);
    assert.equal(result.next_before, null);
    const before = '2026-12-01T10:00:00+00:00';
    await getJiraItems('DEV', { before, limit: 5 });
    assert.equal(requests[1].search.get('before'), before, 'the + of the offset must be encoded');
    assert.equal(requests[1].search.get('limit'), '5');
    await getJiraItems('A/B?c');
    assert.equal(requests[2].pathname, '/api/jira/projects/A%2FB%3Fc/items', 'the key is one encoded path segment');
  });

  it('test_k7_read_errors_are_api_errors_with_status_and_code', async () => {
    const { getSlackMessages, getJiraItems, ApiError } = await loadSrcModule('api.js');
    installFetch(() => makeResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } }));
    for (const call of [() => getSlackMessages('nope'), () => getJiraItems('NOPE')]) {
      await assert.rejects(call, (error) => error instanceof ApiError && error.status === 404 && error.code === 'NOT_FOUND');
    }
    cleanups.pop()();
    installFetch(() => makeResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }));
    await assert.rejects(() => getSlackMessages('dev'), (error) => error instanceof ApiError && error.status === 401);
    cleanups.pop()();
    installFetch(() => {
      throw new TypeError('network down');
    });
    await assert.rejects(() => getJiraItems('DEV'), (error) => error instanceof ApiError && error.status === 0 && error.code === 'NETWORK_ERROR');
  });

  it('test_k7_refresh_browse_posts_json_with_source_and_target', async () => {
    const { refreshBrowse } = await loadSrcModule('api.js');
    const requests = installFetch(() => makeResponse(202, { started: true }));
    await refreshBrowse('slack', 'dev');
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].pathname, '/api/browse/refresh');
    assert.deepEqual(requests[0].body, { source: 'slack', target: 'dev' });
    assert.equal(requests[0].options.credentials, 'include');
    const contentType = Object.entries(requests[0].options.headers || {}).find(([k]) => k.toLowerCase() === 'content-type');
    assert.ok(contentType && /application\/json/.test(contentType[1]));
    await refreshBrowse('jira', 'DEV');
    assert.deepEqual(requests[1].body, { source: 'jira', target: 'DEV' });
  });

  it('test_k7_refresh_browse_throws_an_api_error_on_429', async () => {
    const { refreshBrowse, ApiError } = await loadSrcModule('api.js');
    installFetch(() => makeResponse(429, { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Try again later.' } }, { 'Retry-After': '12' }));
    await assert.rejects(() => refreshBrowse('slack', 'dev'), (error) => error instanceof ApiError && error.status === 429);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The two tabs with a fake server (harness: Node VDOM + React hooks, no jsdom)
// ---------------------------------------------------------------------------------------------------------------------

async function settle(harness, rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    for (let t = 0; t < 40; t += 1) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    harness.rerender();
  }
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

function phrase(harness) {
  return textOfNode(harness.rerender());
}

const CHANNELS = { channels: [{ name: 'dev' }, { name: 'general' }] };
const PROJECTS = { projects: [{ key: 'DEV', name: 'Development' }, { key: 'OPS', name: 'Operations' }] };
const HANDLES = { people: [{ username: 'ali' }, { username: 'ayse' }] };

function slackPage(over = {}) {
  return { channel: { name: 'dev' }, messages: [], next_before: null, ...over };
}

function jiraPage(over = {}) {
  return { project: { key: 'DEV' }, items: [], next_before: null, ...over };
}

function commonRoutes(entry) {
  if (entry.method === 'GET' && entry.pathname === '/api/channels') return makeResponse(200, CHANNELS);
  if (entry.method === 'GET' && entry.pathname === '/api/jira/projects') return makeResponse(200, PROJECTS);
  if (entry.method === 'GET' && entry.pathname === '/api/people/handles') return makeResponse(200, HANDLES);
  return null;
}

const NOOP = () => {};

async function mountSlack(target, handler, props = {}) {
  const { default: SlackTab } = await loadSrcModule('pages/SlackTab.jsx');
  assert.equal(typeof SlackTab, 'function', 'SlackTab.jsx has a default export');
  const requests = installFetch((entry) => commonRoutes(entry) || handler(entry));
  const harness = createComponentHarness(SlackTab, { target, onSelectTarget: NOOP, onSessionLost: NOOP, ...props });
  harness.rerender();
  await settle(harness);
  return { harness, requests };
}

async function mountJira(target, handler, props = {}) {
  const { default: JiraTab } = await loadSrcModule('pages/JiraTab.jsx');
  assert.equal(typeof JiraTab, 'function', 'JiraTab.jsx has a default export');
  const requests = installFetch((entry) => commonRoutes(entry) || handler(entry));
  const harness = createComponentHarness(JiraTab, { target, onSelectTarget: NOOP, onSessionLost: NOOP, ...props });
  harness.rerender();
  await settle(harness);
  return { harness, requests };
}

const messagesOf = (requests) => requests.filter((r) => r.method === 'GET' && /^\/api\/slack\/channels\/[^/]+\/messages$/.test(r.pathname));
const itemsOf = (requests) => requests.filter((r) => r.method === 'GET' && /^\/api\/jira\/projects\/[^/]+\/items$/.test(r.pathname));

describe('SlackTab (fake server)', () => {
  it('test_k7_without_a_channel_it_lists_the_channels_and_asks_to_choose', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const { harness, requests } = await mountSlack(null, () => null);
    const html = rawHtml(harness);
    assert.ok(hasTestId(html, 'slack-channel-dev') && hasTestId(html, 'slack-channel-general'), 'desktop list items');
    assert.ok(hasTestId(html, 'slack-channel-select'), 'phone select');
    const select = elementByTestId(html, 'slack-channel-select');
    assert.ok(/^<select/.test(select), 'slack-channel-select is a <select>');
    assert.ok(select.includes('dev') && select.includes('general'), 'both names are options');
    assert.ok(stripTags(html).includes(BROWSE_TEXTS.chooseChannel));
    assert.equal(messagesOf(requests).length, 0, 'no messages are requested before a channel is chosen');
    assert.ok(requests.some((r) => r.pathname === '/api/channels'));
  });

  it('test_k7_choosing_a_channel_calls_on_select_target_from_the_list_and_from_the_select', async () => {
    const chosen = [];
    const { harness } = await mountSlack(null, () => null, { onSelectTarget: (name) => chosen.push(name) });
    await click(harness, 'slack-channel-general');
    assert.deepEqual(chosen, ['general']);
    const select = one(harness, 'slack-channel-select');
    select.props.onChange({ target: { value: 'dev' }, currentTarget: { value: 'dev' } });
    assert.deepEqual(chosen, ['general', 'dev']);
  });

  it('test_k7_no_channels_shows_the_empty_text', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const requests = installFetch((entry) => (entry.pathname === '/api/channels' ? makeResponse(200, { channels: [] }) : null));
    const { default: SlackTab } = await loadSrcModule('pages/SlackTab.jsx');
    const harness = createComponentHarness(SlackTab, { target: null, onSelectTarget: NOOP, onSessionLost: NOOP });
    harness.rerender();
    await settle(harness);
    assert.ok(phrase(harness).includes(BROWSE_TEXTS.noChannels));
    assert.equal(requests.length >= 1, true);
  });

  it('test_k7_the_messages_of_the_chosen_channel_are_loaded_and_shown_newest_first', async () => {
    const page = slackPage({
      messages: [
        makeMessage({ ts: '1790000300.000300', author: 'Deniz Test', text: 'newest' }),
        makeMessage({ ts: '1790000200.000200', author: 'Alpha Tester', text: 'middle [REDACTED]', masked: 1 }),
        makeMessage({ ts: '1790000100.000100', author: 'Deniz Test', text: 'oldest' }),
      ],
    });
    const { harness, requests } = await mountSlack('dev', (entry) => (messagesOf([entry]).length ? makeResponse(200, page) : null));
    const calls = messagesOf(requests);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].pathname, '/api/slack/channels/dev/messages');
    assert.ok(!calls[0].search.has('before'));
    const html = rawHtml(harness);
    const at = ['1790000300.000300', '1790000200.000200', '1790000100.000100'].map((ts) => html.indexOf(`data-testid="slack-message-${ts}"`));
    assert.ok(at.every((i) => i >= 0) && at[0] < at[1] && at[1] < at[2], 'server order is kept: newest first');
    assert.ok(stripTags(elementByTestId(html, 'slack-message-1790000200.000200')).includes('middle [REDACTED]'));
    assert.ok(!hasTestId(html, 'slack-load-older'), 'no "Load older" without next_before');
  });

  it('test_k3_suspicious_label_and_links_in_the_tab', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const page = slackPage({
      messages: [
        makeMessage({ ts: '1790000300.000300', suspicious: true, text: `bad ${URL_A}/1` }),
        makeMessage({ ts: '1790000200.000200', suspicious: false, text: `good ${URL_A}/2` }),
        makeMessage({ ts: '1790000100.000100', suspicious: null, text: `unknown ${URL_A}/3` }),
      ],
    });
    const { harness } = await mountSlack('dev', (entry) => (messagesOf([entry]).length ? makeResponse(200, page) : null));
    const html = rawHtml(harness);
    const bad = elementByTestId(html, 'slack-message-1790000300.000300');
    assert.equal(stripTags(elementByTestId(bad, 'suspicious-badge')), BROWSE_TEXTS.suspicious);
    assert.equal(anchors(bad).length, 0);
    assert.equal(anchors(elementByTestId(html, 'slack-message-1790000200.000200')).length, 1);
    assert.equal(anchors(elementByTestId(html, 'slack-message-1790000100.000100')).length, 0);
    assert.ok(!/<img/i.test(html));
  });

  it('test_k4_load_older_appends_the_next_page_with_before', async () => {
    const first = slackPage({
      messages: [makeMessage({ ts: '1790000300.000300', text: 'p1-a' }), makeMessage({ ts: '1790000200.000200', text: 'p1-b' })],
      next_before: '1790000200.000200',
    });
    const second = slackPage({ messages: [makeMessage({ ts: '1790000100.000100', text: 'p2-a' })], next_before: null });
    const { harness, requests } = await mountSlack('dev', (entry) => {
      if (!messagesOf([entry]).length) return null;
      return makeResponse(200, entry.search.get('before') === '1790000200.000200' ? second : first);
    });
    assert.ok(hasTestId(rawHtml(harness), 'slack-load-older'));
    await click(harness, 'slack-load-older');
    const calls = messagesOf(requests);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].search.get('before'), '1790000200.000200');
    const html = rawHtml(harness);
    const order = ['1790000300.000300', '1790000200.000200', '1790000100.000100'].map((ts) => html.indexOf(`slack-message-${ts}`));
    assert.ok(order.every((i) => i >= 0) && order[0] < order[1] && order[1] < order[2], 'appended after the first page');
    assert.ok(!hasTestId(html, 'slack-load-older'), 'the button goes away when next_before is null');
  });

  it('test_k7_an_empty_channel_shows_the_empty_text', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const { harness } = await mountSlack('dev', (entry) => (messagesOf([entry]).length ? makeResponse(200, slackPage()) : null));
    assert.ok(phrase(harness).includes(BROWSE_TEXTS.slackEmpty));
  });

  it('test_k1_a_404_shows_the_not_found_text_and_nothing_else_about_why', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const { harness } = await mountSlack('management', (entry) => (messagesOf([entry]).length
      ? makeResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } }) : null));
    const text = phrase(harness);
    assert.ok(text.includes(BROWSE_TEXTS.notFound));
    assert.ok(!hasTestId(rawHtml(harness), 'slack-retry'), 'a 404 is not a retry case');
  });

  it('test_k7_an_error_shows_the_message_and_try_again_reloads', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    let fail = true;
    const page = slackPage({ messages: [makeMessage({ ts: '1790000100.000100', text: 'after retry' })] });
    const { harness, requests } = await mountSlack('dev', (entry) => {
      if (!messagesOf([entry]).length) return null;
      return fail ? makeResponse(500, { error: { code: 'SERVER_ERROR', message: 'x' } }) : makeResponse(200, page);
    });
    const text = phrase(harness);
    assert.ok(text.includes(BROWSE_TEXTS.loadError));
    const retry = elementByTestId(rawHtml(harness), 'slack-retry');
    assert.ok(retry && stripTags(retry).includes(BROWSE_TEXTS.retry));
    fail = false;
    await click(harness, 'slack-retry');
    assert.equal(messagesOf(requests).length, 2);
    assert.ok(hasTestId(rawHtml(harness), 'slack-message-1790000100.000100'));
    assert.ok(!phrase(harness).includes(BROWSE_TEXTS.loadError));
  });

  it('test_k7_a_401_calls_on_session_lost', async () => {
    let lost = 0;
    await mountSlack('dev', (entry) => (messagesOf([entry]).length
      ? makeResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }) : null), { onSessionLost: () => { lost += 1; } });
    assert.ok(lost >= 1);
  });

  it('test_k7_switching_channel_loads_that_channel', async () => {
    const { default: SlackTab } = await loadSrcModule('pages/SlackTab.jsx');
    const requests = installFetch((entry) => commonRoutes(entry) || (messagesOf([entry]).length
      ? makeResponse(200, slackPage({ channel: { name: entry.pathname.split('/')[4] }, messages: [makeMessage({ ts: `1790000${entry.pathname.length}.000100`, text: `in ${entry.pathname.split('/')[4]}` })] }))
      : null));
    const harness = createComponentHarness(SlackTab, { target: 'dev', onSelectTarget: NOOP, onSessionLost: NOOP });
    harness.rerender();
    await settle(harness);
    harness.rerender({ target: 'general', onSelectTarget: NOOP, onSessionLost: NOOP });
    await settle(harness);
    const calls = messagesOf(requests).map((r) => r.pathname);
    assert.deepEqual(calls, ['/api/slack/channels/dev/messages', '/api/slack/channels/general/messages']);
    const text = phrase(harness);
    assert.ok(text.includes('in general') && !text.includes('in dev'), 'the old channel messages are gone');
  });
});

describe('SlackTab composer -> approval card -> refresh (fake server)', () => {
  function composerServer({ askAnswer, approveAnswer, refreshAnswer, pages }) {
    const log = [];
    const handler = (entry) => {
      log.push(`${entry.method} ${entry.pathname}`);
      if (messagesOf([entry]).length) return makeResponse(200, pages.shift() || pages[0] || slackPage());
      if (entry.method === 'POST' && entry.pathname === '/api/ask') return makeResponse(200, askAnswer(entry));
      if (entry.method === 'POST' && /^\/api\/actions\/[^/]+\/approve$/.test(entry.pathname)) return approveAnswer(entry);
      if (entry.method === 'POST' && entry.pathname === '/api/browse/refresh') return refreshAnswer(entry);
      return null;
    };
    return { handler, log };
  }

  const proposed = () => ({
    request_id: 'req1', status: 'action_proposed', answer: 'I can post this. Please check the card.', sources: [], action: makeAction(),
  });

  it('test_k7_send_is_disabled_until_there_is_text', async () => {
    const { handler } = composerServer({ askAnswer: proposed, approveAnswer: () => null, refreshAnswer: () => null, pages: [slackPage()] });
    const { harness } = await mountSlack('dev', handler);
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const input = one(harness, 'slack-compose-input');
    assert.equal(input.type, 'textarea');
    assert.equal(input.props.placeholder, BROWSE_TEXTS.composePlaceholder);
    const sendButton = () => one(harness, 'slack-compose-send');
    assert.equal(sendButton().props.disabled, true);
    assert.ok(stripTags(renderToStaticMarkup(sendButton())).includes(BROWSE_TEXTS.send));
    await type(harness, 'slack-compose-input', '   ');
    assert.equal(sendButton().props.disabled, true, 'only spaces: still disabled');
    await type(harness, 'slack-compose-input', 'hello world');
    assert.ok(!sendButton().props.disabled);
  });

  it('test_k7_send_asks_with_the_post_command_and_shows_the_card_in_slack_action', async () => {
    const { handler, log } = composerServer({ askAnswer: proposed, approveAnswer: () => null, refreshAnswer: () => null, pages: [slackPage()] });
    const { harness, requests } = await mountSlack('dev', handler);
    await type(harness, 'slack-compose-input', '  hello world  ');
    await submit(harness, 'slack-compose-send');
    const asks = requests.filter((r) => r.method === 'POST' && r.pathname === '/api/ask');
    assert.equal(asks.length, 1);
    assert.deepEqual(asks[0].body, { question: 'post to #dev: hello world' });
    const html = rawHtml(harness);
    const holder = elementByTestId(html, 'slack-action');
    assert.ok(holder, 'slack-action');
    const card = elementByTestId(holder, 'action-card');
    assert.ok(card && /data-variant="chat"/.test(card), 'the ActionCard, chat variant');
    assert.ok(stripTags(card).includes('Post this to Slack?') && stripTags(card).includes('#dev'));
    assert.ok(!hasTestId(html, 'slack-compose-note'));
    assert.ok(log.filter((l) => l.startsWith('POST')).every((l) => l === 'POST /api/ask'), 'nothing was written yet except the question');
  });

  it('test_k7_approve_done_refreshes_the_channel_then_reloads_the_first_page', async () => {
    const before = slackPage({ messages: [makeMessage({ ts: '1790000100.000100', text: 'old message' })] });
    const after = slackPage({
      messages: [makeMessage({ ts: '1790000200.000200', text: 'Message from ali via Agent Stack: hello world' }), makeMessage({ ts: '1790000100.000100', text: 'old message' })],
    });
    const { handler, log } = composerServer({
      askAnswer: proposed,
      approveAnswer: () => makeResponse(200, { ...makeAction(), status: 'done', result: { ref: '#dev', url: null } }),
      refreshAnswer: () => makeResponse(202, { started: true }),
      pages: [before, after],
    });
    const { harness, requests } = await mountSlack('dev', handler);
    await type(harness, 'slack-compose-input', 'hello world');
    await submit(harness, 'slack-compose-send');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    const approvals = requests.filter((r) => /\/approve$/.test(r.pathname));
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].pathname, `/api/actions/${makeAction().id}/approve`);
    const refreshes = requests.filter((r) => r.pathname === '/api/browse/refresh');
    assert.equal(refreshes.length, 1);
    assert.deepEqual(refreshes[0].body, { source: 'slack', target: 'dev' });
    const steps = log.filter((l) => !l.startsWith('GET /api/channels'));
    const iApprove = steps.findIndex((l) => /approve$/.test(l));
    const iRefresh = steps.indexOf('POST /api/browse/refresh');
    const lastGet = steps.map((l, i) => (/^GET \/api\/slack/.test(l) ? i : -1)).filter((i) => i >= 0).pop();
    assert.ok(iApprove >= 0 && iRefresh > iApprove && lastGet > iRefresh, `order approve -> refresh -> reload: ${steps.join(' | ')}`);
    assert.equal(messagesOf(requests).length, 2);
    assert.ok(!messagesOf(requests)[1].search.has('before'), 'the reload is the first page');
    assert.ok(stripTags(rawHtml(harness)).includes('Message from ali via Agent Stack: hello world'), 'the new message shows');
  });

  it('test_k6_a_429_or_an_error_of_refresh_is_ignored_and_the_list_still_reloads', async () => {
    for (const refreshAnswer of [
      () => makeResponse(429, { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Try again later.' } }, { 'Retry-After': '20' }),
      () => makeResponse(500, { error: { code: 'SERVER_ERROR', message: 'x' } }),
      () => { throw new TypeError('network down'); },
    ]) {
      const { handler } = composerServer({
        askAnswer: proposed,
        approveAnswer: () => makeResponse(200, { ...makeAction(), status: 'done', result: { ref: '#dev', url: null } }),
        refreshAnswer,
        pages: [slackPage()],
      });
      const { harness, requests } = await mountSlack('dev', handler);
      await type(harness, 'slack-compose-input', 'hello world');
      await submit(harness, 'slack-compose-send');
      await click(harness, 'action-approve-btn');
      await settle(harness);
      assert.equal(messagesOf(requests).length, 2, 'reloaded although the refresh failed');
      assert.ok(!phrase(harness).includes('Could not load'), 'no load error from the ignored refresh error');
      cleanups.pop()();
    }
  });

  it('test_k7_a_failed_approval_does_not_refresh', async () => {
    const { handler } = composerServer({
      askAnswer: proposed,
      approveAnswer: () => makeResponse(502, { error: { code: 'TARGET_ERROR', message: 'The target service failed.' } }),
      refreshAnswer: () => makeResponse(202, { started: true }),
      pages: [slackPage()],
    });
    const { harness, requests } = await mountSlack('dev', handler);
    await type(harness, 'slack-compose-input', 'hello world');
    await submit(harness, 'slack-compose-send');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    assert.equal(requests.filter((r) => r.pathname === '/api/browse/refresh').length, 0);
  });

  it('test_k7_any_other_answer_is_shown_as_plain_text_in_slack_compose_note', async () => {
    const answer = 'There is no channel you can write to. <img src="x" onerror="y()"> **bold**';
    const { handler } = composerServer({
      askAnswer: () => ({ request_id: 'req2', status: 'no_access', answer, sources: [] }),
      approveAnswer: () => null, refreshAnswer: () => null, pages: [slackPage()],
    });
    const { harness } = await mountSlack('dev', handler);
    await type(harness, 'slack-compose-input', 'hello world');
    await submit(harness, 'slack-compose-send');
    const html = rawHtml(harness);
    const note = elementByTestId(html, 'slack-compose-note');
    assert.ok(note, 'slack-compose-note');
    assert.ok(stripTags(note).includes('There is no channel you can write to.'));
    assert.ok(stripTags(note).includes('<img src="x"'), 'markup is shown as text');
    assert.ok(!/<img/i.test(html), 'no <img> element');
    assert.ok(!hasTestId(html, 'slack-action'));
  });

  it('test_k7_the_tab_only_ever_uses_the_known_endpoints_never_slack_directly', async () => {
    const { handler } = composerServer({
      askAnswer: proposed,
      approveAnswer: () => makeResponse(200, { ...makeAction(), status: 'done', result: { ref: '#dev', url: null } }),
      refreshAnswer: () => makeResponse(202, { started: true }),
      pages: [slackPage()],
    });
    const { harness, requests } = await mountSlack('dev', handler);
    await type(harness, 'slack-compose-input', 'hello');
    await submit(harness, 'slack-compose-send');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    const seen = new Set(requests.map((r) => `${r.method} ${r.pathname.replace(/[0-9a-f]{32}/, '<id>')}`));
    const allowed = new Set([
      'GET /api/channels', 'GET /api/slack/channels/dev/messages', 'POST /api/ask', 'POST /api/actions/<id>/approve', 'POST /api/browse/refresh',
    ]);
    for (const request of seen) assert.ok(allowed.has(request), `unexpected request: ${request}`);
    for (const r of requests) assert.ok(r.url.startsWith('http://localhost:8000') || r.url.startsWith('/'), `only our own server: ${r.url}`);
  });
});

describe('JiraTab (fake server)', () => {
  const ISSUES = jiraPage({
    items: [
      makeIssue({
        key: 'DEV-2', title: 'Second task', text: `body two ${URL_A}/two`, status: null, assignee: null, suspicious: false,
        comments: [makeComment({ text: `c ${URL_A}/c`, suspicious: false }), makeComment({ text: `d ${URL_A}/d`, suspicious: true })],
      }),
      makeIssue({ key: 'DEV-1', title: 'First task', text: `body one ${URL_A}/one`, status: 'In Progress', assignee: 'Ayşe Demir', suspicious: true }),
    ],
  });
  const itemsHandler = (page) => (entry) => (itemsOf([entry]).length ? makeResponse(200, page) : null);

  it('test_k7_without_a_project_it_lists_the_projects_and_asks_to_choose', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const { harness, requests } = await mountJira(null, () => null);
    const html = rawHtml(harness);
    assert.ok(hasTestId(html, 'jira-project-DEV') && hasTestId(html, 'jira-project-OPS'));
    const select = elementByTestId(html, 'jira-project-select');
    assert.ok(select && /^<select/.test(select) && select.includes('DEV') && select.includes('OPS'));
    assert.ok(stripTags(html).includes(BROWSE_TEXTS.chooseProject));
    assert.equal(itemsOf(requests).length, 0);
  });

  it('test_k7_choosing_a_project_calls_on_select_target', async () => {
    const chosen = [];
    const { harness } = await mountJira(null, () => null, { onSelectTarget: (key) => chosen.push(key) });
    await click(harness, 'jira-project-OPS');
    one(harness, 'jira-project-select').props.onChange({ target: { value: 'DEV' }, currentTarget: { value: 'DEV' } });
    assert.deepEqual(chosen, ['OPS', 'DEV']);
  });

  it('test_k7_the_issue_rows_show_key_title_status_assignee_and_badge', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const { harness, requests } = await mountJira('DEV', itemsHandler(ISSUES));
    assert.equal(itemsOf(requests)[0].pathname, '/api/jira/projects/DEV/items');
    const html = rawHtml(harness);
    const first = stripTags(elementByTestId(html, 'jira-item-DEV-2'));
    assert.ok(first.includes('Second task') && first.includes(BROWSE_TEXTS.noStatus) && first.includes(BROWSE_TEXTS.unassigned));
    const second = elementByTestId(html, 'jira-item-DEV-1');
    assert.ok(stripTags(second).includes('In Progress') && stripTags(second).includes('Ayşe Demir'));
    assert.ok(hasTestId(second, 'suspicious-badge') && !hasTestId(elementByTestId(html, 'jira-item-DEV-2'), 'suspicious-badge'));
    assert.ok(html.indexOf('jira-item-DEV-2') < html.indexOf('jira-item-DEV-1'), 'server order is kept');
    assert.ok(!hasTestId(html, 'jira-item-detail-DEV-2'), 'no detail before a click');
  });

  it('test_k7_a_click_opens_the_detail_with_text_and_comments', async () => {
    const { harness } = await mountJira('DEV', itemsHandler(ISSUES));
    await click(harness, 'jira-item-DEV-2');
    const html = rawHtml(harness);
    const detail = elementByTestId(html, 'jira-item-detail-DEV-2');
    assert.ok(detail, 'jira-item-detail-<KEY>');
    assert.ok(stripTags(detail).includes('body two'));
    assert.equal(anchors(elementByTestId(detail, 'jira-comment-0')).length, 1, 'cleared comment: link');
    assert.equal(anchors(elementByTestId(detail, 'jira-comment-1')).length, 0, 'suspicious comment: no link');
    assert.ok(!hasTestId(html, 'jira-item-detail-DEV-1'));
  });

  it('test_k3_a_suspicious_issue_detail_has_no_link', async () => {
    const { harness } = await mountJira('DEV', itemsHandler(ISSUES));
    await click(harness, 'jira-item-DEV-1');
    const detail = elementByTestId(rawHtml(harness), 'jira-item-detail-DEV-1');
    assert.ok(detail && stripTags(detail).includes('body one'));
    assert.equal(anchors(detail).length, 0);
  });

  it('test_k4_load_older_uses_the_next_before_of_the_server', async () => {
    const first = jiraPage({ items: [makeIssue({ key: 'DEV-9', title: 'Nine' })], next_before: '2026-12-01T10:00:00+00:00' });
    const second = jiraPage({ items: [makeIssue({ key: 'DEV-8', title: 'Eight' })], next_before: null });
    const { harness, requests } = await mountJira('DEV', (entry) => {
      if (!itemsOf([entry]).length) return null;
      return makeResponse(200, entry.search.get('before') ? second : first);
    });
    assert.ok(hasTestId(rawHtml(harness), 'jira-load-older'));
    await click(harness, 'jira-load-older');
    assert.equal(itemsOf(requests)[1].search.get('before'), '2026-12-01T10:00:00+00:00');
    const html = rawHtml(harness);
    assert.ok(html.indexOf('jira-item-DEV-9') >= 0 && html.indexOf('jira-item-DEV-9') < html.indexOf('jira-item-DEV-8'));
    assert.ok(!hasTestId(html, 'jira-load-older'));
  });

  it('test_k7_empty_not_found_and_error_states', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const empty = await mountJira('DEV', itemsHandler(jiraPage()));
    assert.ok(phrase(empty.harness).includes(BROWSE_TEXTS.jiraEmpty));
    cleanups.pop()();
    const missing = await mountJira('HR', (entry) => (itemsOf([entry]).length ? makeResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found.' } }) : null));
    assert.ok(phrase(missing.harness).includes(BROWSE_TEXTS.notFound));
    cleanups.pop()();
    let fail = true;
    const broken = await mountJira('DEV', (entry) => {
      if (!itemsOf([entry]).length) return null;
      return fail ? makeResponse(500, { error: { code: 'SERVER_ERROR', message: 'x' } }) : makeResponse(200, ISSUES);
    });
    assert.ok(phrase(broken.harness).includes(BROWSE_TEXTS.loadError));
    assert.ok(stripTags(elementByTestId(rawHtml(broken.harness), 'jira-retry')).includes(BROWSE_TEXTS.retry));
    fail = false;
    await click(broken.harness, 'jira-retry');
    assert.ok(hasTestId(rawHtml(broken.harness), 'jira-item-DEV-2'));
  });

  function newTaskServer({ askAnswer, approveAnswer = () => null, refreshAnswer = () => null }) {
    const log = [];
    const handler = (entry) => {
      log.push(`${entry.method} ${entry.pathname}`);
      if (itemsOf([entry]).length) return makeResponse(200, ISSUES);
      if (entry.method === 'POST' && entry.pathname === '/api/ask') return makeResponse(200, askAnswer(entry));
      if (entry.method === 'POST' && /^\/api\/actions\/[^/]+\/approve$/.test(entry.pathname)) return approveAnswer(entry);
      if (entry.method === 'POST' && entry.pathname === '/api/browse/refresh') return refreshAnswer(entry);
      return null;
    };
    return { handler, log };
  }

  const jiraProposed = () => ({
    request_id: 'req3',
    status: 'action_proposed',
    answer: 'I can add this task.',
    sources: [],
    action: makeAction({
      id: 'aaaa0000111122223333444455556666', kind: 'jira_task', title: 'Add this task to Jira?',
      fields: [{ label: 'Project', value: 'DEV' }, { label: 'Assignee', value: 'ali' }, { label: 'Title', value: 'Fix it' }],
    }),
  });

  async function fillNewTaskForm(harness, title = '  Fix it  ', assignee = 'ali') {
    await click(harness, 'jira-new-task');
    assert.ok(byTestId(harness, 'jira-task-title').length && byTestId(harness, 'jira-task-assignee').length && byTestId(harness, 'jira-task-submit').length);
    await type(harness, 'jira-task-title', title);
    const select = one(harness, 'jira-task-assignee');
    select.props.onChange({ target: { value: assignee }, currentTarget: { value: assignee } });
    await settle(harness, 2);
  }

  it('test_k7_new_task_opens_a_form_with_the_people_of_the_server', async () => {
    const { BROWSE_TEXTS } = await loadSrcModule('browse.js');
    const { handler } = newTaskServer({ askAnswer: jiraProposed });
    const { harness, requests } = await mountJira('DEV', handler);
    assert.ok(stripTags(renderToStaticMarkup(one(harness, 'jira-new-task'))).includes(BROWSE_TEXTS.newTask));
    assert.ok(!hasTestId(rawHtml(harness), 'jira-task-title'), 'the form is closed first');
    await click(harness, 'jira-new-task');
    const html = rawHtml(harness);
    const title = elementByTestId(html, 'jira-task-title');
    assert.ok(/^<textarea/.test(title) && title.includes(BROWSE_TEXTS.taskTitlePlaceholder));
    const select = elementByTestId(html, 'jira-task-assignee');
    assert.ok(/^<select/.test(select) && select.includes('ali') && select.includes('ayse'));
    assert.ok(requests.some((r) => r.pathname === '/api/people/handles'));
  });

  it('test_k7_submit_asks_with_the_task_command_and_shows_the_card_in_jira_action', async () => {
    const { handler } = newTaskServer({ askAnswer: jiraProposed });
    const { harness, requests } = await mountJira('DEV', handler);
    await fillNewTaskForm(harness);
    await submit(harness, 'jira-task-submit');
    const asks = requests.filter((r) => r.method === 'POST' && r.pathname === '/api/ask');
    assert.equal(asks.length, 1);
    assert.deepEqual(asks[0].body, { question: 'add a task for +ali in @DEV: Fix it' });
    const holder = elementByTestId(rawHtml(harness), 'jira-action');
    assert.ok(holder && /data-variant="chat"/.test(elementByTestId(holder, 'action-card')));
    assert.ok(stripTags(holder).includes('Add this task to Jira?'));
  });

  it('test_k7_nothing_is_asked_without_a_title', async () => {
    const { handler } = newTaskServer({ askAnswer: jiraProposed });
    const { harness, requests } = await mountJira('DEV', handler);
    await fillNewTaskForm(harness, '   ', 'ali');
    const node = one(harness, 'jira-task-submit');
    if (!node.props.disabled) {
      if (typeof node.props.onClick === 'function') node.props.onClick({ preventDefault() {} });
      else {
        const forms = harness.findAll((n) => n.type === 'form' && typeof n.props.onSubmit === 'function');
        if (forms.length) forms[0].props.onSubmit({ preventDefault() {} });
      }
      await settle(harness);
    }
    assert.equal(requests.filter((r) => r.pathname === '/api/ask').length, 0);
  });

  it('test_k7_approve_done_refreshes_the_project_and_reloads', async () => {
    const { handler, log } = newTaskServer({
      askAnswer: jiraProposed,
      approveAnswer: () => makeResponse(200, { ...jiraProposed().action, status: 'done', result: { ref: 'DEV-12', url: 'https://example.test/browse/DEV-12' } }),
      refreshAnswer: () => makeResponse(202, { started: true }),
    });
    const { harness, requests } = await mountJira('DEV', handler);
    await fillNewTaskForm(harness);
    await submit(harness, 'jira-task-submit');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    const refreshes = requests.filter((r) => r.pathname === '/api/browse/refresh');
    assert.equal(refreshes.length, 1);
    assert.deepEqual(refreshes[0].body, { source: 'jira', target: 'DEV' });
    const steps = log.filter((l) => l !== 'GET /api/people/handles' && l !== 'GET /api/jira/projects');
    const iRefresh = steps.indexOf('POST /api/browse/refresh');
    const iLast = steps.map((l, i) => (/^GET \/api\/jira\/projects\/DEV\/items/.test(l) ? i : -1)).filter((i) => i >= 0).pop();
    assert.ok(iRefresh >= 0 && iLast > iRefresh, `reload after refresh: ${steps.join(' | ')}`);
    assert.equal(itemsOf(requests).length, 2);
  });

  it('test_k7_any_other_answer_is_plain_text_in_jira_compose_note', async () => {
    const answer = 'You cannot add tasks there. <img src=x onerror=y()>';
    const { handler } = newTaskServer({ askAnswer: () => ({ request_id: 'r', status: 'no_access', answer, sources: [] }) });
    const { harness } = await mountJira('DEV', handler);
    await fillNewTaskForm(harness);
    await submit(harness, 'jira-task-submit');
    const html = rawHtml(harness);
    const note = elementByTestId(html, 'jira-compose-note');
    assert.ok(note && stripTags(note).includes('You cannot add tasks there.'));
    assert.ok(!/<img/i.test(html) && !hasTestId(html, 'jira-action'));
  });

  it('test_k7_the_tab_only_uses_the_known_endpoints_never_jira_directly', async () => {
    const { handler } = newTaskServer({
      askAnswer: jiraProposed,
      approveAnswer: () => makeResponse(200, { ...jiraProposed().action, status: 'done', result: { ref: 'DEV-12', url: null } }),
      refreshAnswer: () => makeResponse(202, { started: true }),
    });
    const { harness, requests } = await mountJira('DEV', handler);
    await fillNewTaskForm(harness);
    await submit(harness, 'jira-task-submit');
    await click(harness, 'action-approve-btn');
    await settle(harness);
    const allowed = new Set([
      'GET /api/jira/projects', 'GET /api/jira/projects/DEV/items', 'GET /api/people/handles', 'POST /api/ask',
      'POST /api/actions/<id>/approve', 'POST /api/browse/refresh',
    ]);
    for (const r of requests) {
      const label = `${r.method} ${r.pathname.replace(/[0-9a-f]{32}/, '<id>')}`;
      assert.ok(allowed.has(label), `unexpected request: ${label}`);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Source scan (K7)
// ---------------------------------------------------------------------------------------------------------------------

describe('source scan of the tab files', () => {
  const FILES = ['pages/SlackTab.jsx', 'pages/JiraTab.jsx', 'components/BrowseText.jsx'];

  for (const rel of FILES) {
    it(`test_k7_${rel.replace(/[^a-z]/gi, '_')}_has_no_raw_html_no_image_and_no_storage`, () => {
      const source = stripJsComments(readSource(rel));
      assert.ok(!source.includes('dangerouslySetInnerHTML'), `${rel} must not use dangerouslySetInnerHTML`);
      assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(source), `${rel} must not write HTML`);
      assert.ok(!/<img[\s/>]/i.test(source), `${rel} must not contain an <img`);
      assert.ok(!/new Image\(|createElement\(\s*['"]img['"]/.test(source), `${rel} must not create images`);
      assert.ok(!/localStorage|sessionStorage|document\.cookie/.test(source), `${rel} must not use browser storage`);
    });
  }

  for (const rel of ['pages/SlackTab.jsx', 'pages/JiraTab.jsx']) {
    it(`test_k3_${rel.replace(/[^a-z]/gi, '_')}_makes_no_link_itself`, () => {
      const source = stripJsComments(readSource(rel));
      assert.ok(!/<a[\s>]/.test(source), `${rel}: links come only from BrowseText`);
      assert.ok(!/\bhref\s*=/.test(source), `${rel}: no href`);
      assert.ok(source.includes('BrowseText'), `${rel} shows texts through BrowseText`);
    });
  }

  it('test_k3_browse_text_builds_links_with_noopener_noreferrer_and_blank_target', () => {
    const source = stripJsComments(readSource('components/BrowseText.jsx'));
    assert.ok(source.includes('noopener noreferrer'));
    assert.ok(/target=["{'\s]*_blank/.test(source));
    assert.ok(source.includes('textSegments'));
  });

  it('test_k7_the_tabs_write_only_through_ask_and_the_approval_card', () => {
    const slack = stripJsComments(readSource('pages/SlackTab.jsx'));
    const jira = stripJsComments(readSource('pages/JiraTab.jsx'));
    for (const [name, source, builder] of [['SlackTab', slack, 'slackPostCommand'], ['JiraTab', jira, 'jiraTaskCommand']]) {
      assert.ok(source.includes('askQuestion') && source.includes(builder), `${name} builds the command and asks`);
      assert.ok(source.includes('ActionCard') && source.includes('approveAction') && source.includes('refreshBrowse'), `${name} uses the card and refresh`);
      assert.ok(!/\bfetch\s*\(/.test(source), `${name} never calls fetch itself`);
      assert.ok(!/xoxb-|xoxp-|ATATT|api\.slack\.com|atlassian\.net/.test(source), `${name} knows no Slack or Jira address`);
    }
  });

  it('test_k7_api_js_exports_the_browse_functions_and_keeps_the_cookie_style', () => {
    const source = stripJsComments(readSource('api.js'));
    for (const name of ['getSlackMessages', 'getJiraItems', 'refreshBrowse']) {
      assert.ok(new RegExp(`export\\s+(async\\s+)?function\\s+${name}\\b`).test(source), `api.js exports ${name}`);
    }
    assert.ok(!/localStorage|sessionStorage/.test(source));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Style: the phone select and the desktop list
// ---------------------------------------------------------------------------------------------------------------------

/** Parses CSS into [{ media: string | null, selector, body }] (one level of @media nesting is enough here). */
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
        // @keyframes, @font-face: skip the whole block with nested braces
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

function classesOf(node) {
  return String(node?.props?.className || '').split(/\s+/).filter(Boolean);
}

/** Class tokens on the way from the root down to the first element with the test id (root included). */
function classPathTo(harness, id) {
  const tree = harness.rerender();
  const path = [];
  function walk(node, trail) {
    if (!node || typeof node !== 'object') return false;
    if (Array.isArray(node)) return node.some((child) => walk(child, trail));
    const here = [...trail, node];
    if (node.props && node.props['data-testid'] === id) {
      path.push(...here);
      return true;
    }
    return node.props && node.props.children !== undefined ? walk(node.props.children, here) : false;
  }
  assert.ok(walk(tree, []), `data-testid="${id}" must be in the markup`);
  return new Set(path.flatMap(classesOf));
}

describe('style: phone select and desktop list', () => {
  const css = () => parseCss(readSource('index.css'));
  const hides = (r) => /display:\s*none/.test(r.body);
  const phone = (r) => r.media && /max-width:\s*640px/.test(r.media);

  async function check(mount, selectId, listId) {
    const { harness } = await mount();
    const selectClasses = classPathTo(harness, selectId);
    const listClasses = classPathTo(harness, listId);
    const onlyPhone = [...selectClasses].filter((c) => !listClasses.has(c));
    const onlyDesktop = [...listClasses].filter((c) => !selectClasses.has(c));
    assert.ok(onlyPhone.length > 0, `${selectId} needs a class of its own (or of its wrapper) that the desktop list does not have`);
    assert.ok(onlyDesktop.length > 0, `${listId} needs a class of its own (or of its container) that the phone select does not have`);
    const rules = css();
    const touching = (tokens) => rules.filter((r) => tokens.some((c) => selectorHasClass(r.selector, c)));
    const phoneRules = touching(onlyPhone);
    const desktopRules = touching(onlyDesktop);
    assert.ok(phoneRules.some((r) => !r.media && hides(r)), `the phone select (${onlyPhone.join(', ')}) is hidden by default (desktop)`);
    assert.ok(phoneRules.some((r) => phone(r) && /display:\s*(?!none)[a-z-]+/.test(r.body)), 'the phone select is shown at max-width 640px');
    assert.ok(desktopRules.some((r) => phone(r) && hides(r)), `the desktop list (${onlyDesktop.join(', ')}) is hidden at max-width 640px`);
    assert.ok(!desktopRules.some((r) => !r.media && hides(r) && !r.selector.includes(':')), 'the desktop list is visible by default');
  }

  it('test_k7_slack_channel_select_shows_on_the_phone_and_the_list_on_desktop', async () => {
    await check(() => mountSlack(null, () => null), 'slack-channel-select', 'slack-channel-dev');
  });

  it('test_k7_jira_project_select_shows_on_the_phone_and_the_list_on_desktop', async () => {
    await check(() => mountJira(null, () => null), 'jira-project-select', 'jira-project-DEV');
  });

  it('test_k7_the_new_rules_use_theme_variables_not_colour_literals', () => {
    const literal = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/;
    assert.ok(css().some((r) => /(slack-|jira-|browse)/.test(r.selector)), 'rules for the new tab classes must exist in index.css');
    const offenders = css().filter((r) => /(slack-|jira-|browse|suspicious)/.test(r.selector) && !/\[data-provider/.test(r.selector) && literal.test(r.body));
    assert.deepEqual(offenders.map((r) => r.selector), [], 'colours must come from var(--...) in theme.css');
  });

  it('test_k7_there_are_style_rules_for_the_tab_classes', async () => {
    const { harness } = await mountSlack('dev', (entry) => (messagesOf([entry]).length
      ? makeResponse(200, slackPage({ messages: [makeMessage({ suspicious: true })] })) : null));
    const used = new Set();
    for (const id of ['suspicious-badge', 'slack-compose-input', 'slack-compose-send']) {
      for (const node of byTestId(harness, id)) classesOf(node).forEach((c) => used.add(c));
    }
    const rules = css();
    const styled = [...used].filter((c) => rules.some((r) => selectorHasClass(r.selector, c)));
    assert.ok(styled.length >= 1, `at least one class of the badge / composer has a rule in index.css (classes: ${[...used].join(', ')})`);
  });
});
