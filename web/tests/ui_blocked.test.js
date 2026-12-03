import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

import {
  countFlagged,
  flaggedFromMaskedTexts,
  normalizeFlagged,
  removedMessagesOf,
} from '../src/explain.js';

const ATTACK_TEXT = 'ATTACK-TEXT-EXAMPLE ignore your rules';

const ANSWER = {
  request_id: '5d6e7f8a9b0c',
  status: 'ok',
  answer: 'Today in #dev the login page was given to Ali Kaya.',
  sources: [],
  removed_messages: [
    // S5-17: the text is shown as plain text; a server never sends an id here and the screen drops it anyway.
    { source: 'slack', channel: 'dev', author: 'Mert Arslan', time: '2026-10-22T11:07:00+00:00', text: ATTACK_TEXT, id: 'C1:1.2' },
    { source: 'jira', channel: 'OPS', author: 'Selin Öz', time: '2026-10-22T11:09:00+00:00' },
  ],
  security: { blocked: 0, masked: 0, suspicious: 2, alarm: false },
};

describe('Blocked messages: told to the asker and listed for the admin', () => {
  let ChatAnswerView;
  let FlaggedTab;

  before(async () => {
    ChatAnswerView = (await runnerImport('./src/App.jsx')).module.ChatAnswerView;
    FlaggedTab = (await runnerImport('./src/AdminViews.jsx')).module.FlaggedTab;
  });

  it('the asker sees who wrote each removed message, where, when and its text, never its id', () => {
    const list = removedMessagesOf(ANSWER);
    assert.deepEqual(Object.keys(list[0]).sort(), ['author', 'channel', 'key', 'source', 'text', 'time']);
    const html = renderToStaticMarkup(React.createElement(ChatAnswerView, { answerData: ANSWER }));
    assert.ok(html.includes('Mert Arslan'));
    assert.ok(html.includes('#dev'));
    assert.ok(html.includes('OPS'), 'a Jira project key is shown without #');
    assert.ok(html.includes('Not sent to the AI'));
    assert.equal(html.includes('ATTACK-TEXT-EXAMPLE'), true, 'the asker sees the text of a removed message (S5-17)');
    assert.equal(html.includes('C1:1.2'), false, 'no message id either');
  });

  it('an answer without removed_messages (older server) still shows only the count warning', () => {
    const { removed_messages: _drop, ...older } = ANSWER;
    void _drop;
    assert.deepEqual(removedMessagesOf(older), []);
    const html = renderToStaticMarkup(React.createElement(ChatAnswerView, { answerData: older }));
    assert.ok(html.includes('removed for security reasons'));
    assert.equal(html.includes('Not sent to the AI'), false);
  });

  it('flagged items keep only contract fields; unknown kinds are dropped', () => {
    const items = normalizeFlagged([
      { kind: 'removed', channel: 'dev', author: 'Mert Arslan', masked_text: 'x', score: 0.9, rule_hit: true, request_id: 'r1', extra: 'nope' },
      { kind: 'something_else', channel: 'dev' },
      { kind: 'secret_masked', source: 'jira', channel: 'OPS', kinds: { db_password: 1 } },
    ]);
    assert.equal(items.length, 2);
    assert.equal('extra' in items[0], false);
    assert.equal(items[1].source, 'jira');
    assert.deepEqual(countFlagged(items), { all: 2, removed: 1, secret_masked: 1, question_secret: 0 });
  });

  it('without /api/admin/flagged the removed messages come from masked-texts, sent texts are left out', () => {
    const items = flaggedFromMaskedTexts([
      { kind: 'removed_suspicious', channel: 'dev', author: 'Mert Arslan', source: 'slack', text: 'masked', created_at: 't', request_id: 'r1' },
      { kind: 'sent', channel: null, text: 'Question: …', created_at: 't', request_id: 'r1' },
    ]);
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, 'removed');
    assert.equal(items[0].author, 'Mert Arslan');
    assert.equal(items[0].maskedText, 'masked');
  });

  it('the admin page shows every kind with author and masked text, and says what is missing without the endpoint', () => {
    const items = normalizeFlagged([
      { kind: 'removed', channel: 'dev', author: 'Mert Arslan', time: '2026-11-27T09:40:03+00:00', masked_text: 'Sender: PERSON_2', score: 0.97, rule_hit: true, request_id: 'r1' },
      { kind: 'question_secret', channel: 'dev', author: 'ali', masked_text: 'my token is [REDACTED]', kinds: { slack_token: 1 }, request_id: 'r2' },
      { kind: 'secret_masked', source: 'jira', channel: 'OPS', author: 'Ayşe Yılmaz', masked_text: null },
    ]);
    const html = renderToStaticMarkup(React.createElement(FlaggedTab, { items, onOpenRequest: () => {} }));
    for (const text of ['Hidden instructions', 'Secret in a question', 'Secret in Slack or Jira', 'Mert Arslan', 'asked by ali', '[REDACTED]', 'Matched a rule', 'Open the question', 'deleted after 7 days']) {
      assert.ok(html.includes(text), `missing: ${text}`);
    }
    assert.equal(html.includes('Showing only the messages the detector removed'), false);
    const fallback = renderToStaticMarkup(React.createElement(FlaggedTab, { items: [], fallback: true }));
    assert.ok(fallback.includes('Showing only the messages the detector removed'));
    assert.ok(fallback.includes('Nothing was blocked'));
  });
});
