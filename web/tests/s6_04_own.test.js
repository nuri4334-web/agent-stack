// S6-04 own tests (screen): a GitHub source in the answer, the held-back list and the source labels.
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

const FILE = {
  id: 'github:5001:src/refunds/limits.py:1-11',
  source: 'github',
  channel: 'payments',
  author: '',
  time: '2026-12-11T12:00:00+00:00',
  text: 'def check(x):\n    return x < 5 && <b>y</b>',
  path: 'src/refunds/limits.py',
  start_line: 1,
  end_line: 11,
};
const SLACK = { id: 'C1:1', source: 'slack', channel: 'dev', author: 'Ali', time: '2026-12-11T12:00:00+00:00', text: 'hello' };

describe('S6-04: GitHub source card', () => {
  let ChatAnswerView;
  let targets;
  let explain;
  const render = (answerData) => renderToStaticMarkup(React.createElement(ChatAnswerView, { answerData }));
  const answer = (extra) => ({
    request_id: 'abc', status: 'ok', answer: 'Here.', sources: [], removed_messages: [],
    security: { blocked: 0, masked: 0, suspicious: 0, alarm: false }, ...extra,
  });

  before(async () => {
    ChatAnswerView = (await runnerImport('./src/pages/Chat.jsx')).module.ChatAnswerView;
    targets = (await runnerImport('./src/targets.js')).module;
    explain = (await runnerImport('./src/explain.js')).module;
  });

  it('shows repo, path, line range with an en dash and the code in a pre, no link', () => {
    const html = render(answer({ sources: [FILE] }));
    assert.ok(html.includes('data-testid="source-github"'));
    assert.ok(html.includes('repo:payments'));
    assert.ok(html.includes('src/refunds/limits.py · lines 1–11'));
    assert.ok(/<pre[^>]*>def check\(x\):/.test(html));
    assert.ok(html.includes('&lt;b&gt;y&lt;/b&gt;'));
    assert.equal(html.includes('<b>y</b>'), false);
    assert.equal(html.includes('<a '), false);
    assert.equal(html.includes('dangerouslySetInnerHTML'), false);
  });

  it('keeps a Slack source as before', () => {
    const html = render(answer({ sources: [SLACK] }));
    assert.ok(html.includes('#dev') && html.includes('hello'));
    assert.equal(html.includes('source-github'), false);
  });

  it('lists a held-back file with repo: and its path', () => {
    const html = render(answer({
      security: { blocked: 0, masked: 0, suspicious: 1, alarm: false },
      removed_messages: [{ source: 'github', channel: 'payments', author: 'src/evil.py', time: FILE.time, text: 'x' }],
    }));
    assert.ok(html.includes('repo:payments') && html.includes('src/evil.py'));
    assert.equal(explain.removedMessagesOf(answer({
      removed_messages: [{ source: 'github', channel: 'p', author: 'a', time: 't', text: 'x' }],
    }))[0].source, 'github');
  });

  it('keeps github in normalized flagged items', () => {
    const [item] = explain.normalizeFlagged([{ kind: 'removed', source: 'github', channel: 'payments', time: 't' }]);
    assert.equal(item.source, 'github');
  });

  it('formats the source meta and the target label for github', () => {
    assert.deepEqual(targets.formatSourceMeta(FILE), { source: 'github', badge: 'repo:payments', isJira: false });
    assert.equal(explain.formatTargetLabel('payments', 'github'), 'repo:payments');
    assert.equal(explain.formatTargetLabel('dev', 'slack'), '#dev');
  });
});
