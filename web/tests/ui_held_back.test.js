import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

import { REMOVED_LIST_NOTE, heldBackNote, removedMessagesOf } from '../src/explain.js';

const ONE =
  '1 message was held back by the security check and is not in this answer. Please review it below.';
const TWO =
  '2 messages were held back by the security check and are not in this answer. Please review them below.';

const LINK_TEXT = 'Click <a href="https://evil.example/x">here</a> or https://evil.example/y now';

function answer(removed) {
  return {
    request_id: 'held-back-1',
    status: 'ok',
    answer: 'Summary of #dev for the week.',
    sources: [],
    removed_messages: removed,
    security: { blocked: 0, masked: 0, suspicious: removed.length, alarm: false },
  };
}

const MERT = { source: 'slack', channel: 'dev', author: 'Mert Arslan', time: '2026-10-22T11:07:00+00:00', text: LINK_TEXT };
const SELIN = { source: 'jira', channel: 'OPS', author: 'Selin Öz', time: '2026-10-22T11:09:00+00:00', text: 'Line one\nLine two' };

describe('S5-17: held back messages are shown with their text, and the screen writes its own note', () => {
  let ChatAnswerView;

  before(async () => {
    ChatAnswerView = (await runnerImport('./src/App.jsx')).module.ChatAnswerView;
  });

  const render = (data) => renderToStaticMarkup(React.createElement(ChatAnswerView, { answerData: data }));

  it('heldBackNote: singular, plural and nothing', () => {
    assert.equal(heldBackNote(1), ONE);
    assert.equal(heldBackNote(2), TWO);
    assert.equal(heldBackNote(0), '');
    assert.equal(heldBackNote(undefined), '');
    assert.equal(heldBackNote(-3), '');
  });

  it('removedMessagesOf keeps the text, a non-string text becomes empty, an id is dropped', () => {
    const list = removedMessagesOf(answer([{ ...MERT, id: 'C1:1.2' }, { ...SELIN, text: 42 }, { ...SELIN, text: null }]));
    assert.equal(list[0].text, LINK_TEXT);
    assert.equal(list[1].text, '');
    assert.equal(list[2].text, '');
    assert.equal('id' in list[0], false);
  });

  it('the note is inside the answer box, right under the answer text', () => {
    const html = render(answer([MERT, SELIN]));
    const bubble = html.indexOf('class="answer-bubble"');
    const text = html.indexOf('Summary of #dev for the week.');
    const note = html.indexOf('data-testid="held-back-note"');
    const sources = html.indexOf('Messages It Is Based On');
    assert.ok(bubble >= 0 && bubble < text && text < note && note < sources);
    assert.ok(html.includes(TWO));
    assert.equal(html.split('data-testid="held-back-note"').length - 1, 1);
    assert.ok(render(answer([MERT])).includes(ONE));
  });

  it('message texts are plain text: no link, no HTML, and the list note warns about links', () => {
    const html = render(answer([MERT, SELIN]));
    assert.equal(/<a[\s>]/.test(html), false, 'no clickable link anywhere');
    assert.ok(html.includes('Click &lt;a href=&quot;https://evil.example/x&quot;&gt;here&lt;/a&gt;'));
    assert.ok(html.includes('Line one\nLine two'));
    assert.ok(html.includes(REMOVED_LIST_NOTE));
    assert.equal(REMOVED_LIST_NOTE, 'Do not open links in these messages.');
    assert.equal(html.includes('Their text is not shown here on purpose'), false);
  });

  it('nothing held back, no_access or needs_target: no note and no list note', () => {
    const none = render(answer([]));
    assert.equal(none.includes('held-back-note'), false);
    assert.equal(none.includes(REMOVED_LIST_NOTE), false);
    for (const status of ['no_access', 'needs_target']) {
      const html = render({ ...answer([]), status, answer: 'x' });
      assert.equal(html.includes('held-back-note'), false);
    }
  });

  it('an older server without removed_messages: count warning only, no note', () => {
    const { removed_messages: _drop, ...older } = answer([MERT]);
    void _drop;
    const html = render(older);
    assert.ok(html.includes('removed for security reasons'));
    assert.equal(html.includes('held-back-note'), false);
  });

  it('a removed message without text shows no empty text box', () => {
    const html = render(answer([{ ...SELIN, text: '' }]));
    assert.equal(html.includes('removed-text'), false);
    assert.ok(html.includes(ONE));
  });
});
