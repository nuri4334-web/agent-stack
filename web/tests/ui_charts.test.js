import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

import { cumulative, formatMs, niceMax, share, ticks } from '../src/chartMath.js';
import {
  aiCallsWithContext,
  detectorVerdict,
  requestStepDurations,
  stoppedByStep,
} from '../src/explain.js';

function ev(request_id, step, decision, extra = {}) {
  return {
    created_at: '2026-11-27T09:40:00+00:00',
    request_id,
    person: 'ali',
    channel: 'dev',
    step,
    decision,
    reason_code: null,
    message_count: 0,
    blocked_count: 0,
    masked_count: 0,
    suspicious_count: 0,
    masked_kinds: {},
    alarm: false,
    duration_ms: 1,
    ...extra,
  };
}

const FULL = [
  ev('aaa', 'presentation', 'passed', { duration_ms: 0.2 }),
  ev('aaa', 'response_check', 'passed', { duration_ms: 0.6 }),
  ev('aaa', 'ask_ai', 'passed', { duration_ms: 800 }),
  ev('aaa', 'sanitization', 'passed', { duration_ms: 120, suspicious_count: 1 }),
  ev('aaa', 'data_selection', 'passed', { duration_ms: 1.5 }),
  ev('aaa', 'authorization', 'passed', { duration_ms: 0.4 }),
  ev('aaa', 'identity', 'passed', { duration_ms: 0.1 }),
];

const STOPPED = [
  ev('bbb', 'authorization', 'stopped', { reason_code: 'NOT_CHANNEL_MEMBER', channel: 'yonetim' }),
  ev('bbb', 'identity', 'passed'),
];

describe('Admin charts and request detail', () => {
  let RequestDetail;
  let SecurityEventsTable;

  before(async () => {
    const admin = await runnerImport('./src/AdminViews.jsx');
    RequestDetail = admin.module.RequestDetail;
    const app = await runnerImport('./src/App.jsx');
    SecurityEventsTable = app.module.SecurityEventsTable;
  });

  it('an expanded row of the full log links to the request page', () => {
    const props = { events: STOPPED, groupByRequest: true, expandedRequests: { bbb: true } };
    const withLink = renderToStaticMarkup(
      React.createElement(SecurityEventsTable, { ...props, onOpenRequest: () => {} }),
    );
    assert.ok(withLink.includes('Open the full request page'));
    const without = renderToStaticMarkup(React.createElement(SecurityEventsTable, props));
    assert.equal(without.includes('Open the full request page'), false);
  });

  it('axis helpers pick round tops and round steps', () => {
    assert.equal(niceMax(812), 1000);
    assert.equal(niceMax(0), 1);
    assert.deepEqual(ticks(30000), [0, 10000, 20000, 30000]);
    assert.deepEqual(ticks(812), [0, 250, 500, 750, 1000]);
    assert.equal(formatMs(0), '0');
    assert.equal(formatMs(0.12), '0.12 ms');
    assert.equal(formatMs(812.4), '812 ms');
    assert.equal(formatMs(1520), '1.5 s');
    assert.equal(formatMs(30000), '30 s');
    assert.deepEqual(cumulative([1, 2, null, 3]), [1, 3, 3, 6]);
    assert.equal(share(1, 4), 0.25);
    assert.equal(share(1, 0), 0);
  });

  it('step durations follow the seven steps; steps after a stop did not run', () => {
    const full = requestStepDurations(FULL);
    assert.equal(full.length, 7);
    assert.deepEqual(full.map((s) => s.ms), [0.1, 0.4, 1.5, 120, 800, 0.6, 0.2]);
    const stopped = requestStepDurations(STOPPED);
    assert.deepEqual(stopped.map((s) => s.state), ['passed', 'stopped', 'not_run', 'not_run', 'not_run', 'not_run', 'not_run']);
    assert.equal(stopped[2].ms, null);
  });

  it('AI calls get who asked, the channel and their share of all tokens', () => {
    const calls = aiCallsWithContext(
      [
        { request_id: 'aaa', input_tokens: 300, output_tokens: 100 },
        { request_id: 'zzz', input_tokens: null, output_tokens: null },
        { request_id: 'ccc', input_tokens: 500, output_tokens: 100 },
      ],
      FULL,
    );
    assert.equal(calls[0].person, 'ali');
    assert.equal(calls[0].channel, 'dev');
    assert.equal(calls[0].share, 0.4);
    assert.equal(calls[1].tokens, 0);
    assert.equal(calls[1].hasRequest, false);
  });

  it('counts where questions stopped and names detector verdicts plainly', () => {
    assert.deepEqual(stoppedByStep([...FULL, ...STOPPED]), [
      { step: 'authorization', label: 'What you can see', count: 1 },
    ]);
    assert.equal(detectorVerdict({ suspicious: true, rule_hit: true }).label, 'Removed · matched a rule');
    assert.equal(detectorVerdict({ suspicious: false }).tone, 'ok');
  });

  it('request detail explains the slowest step and shows scores but never message text', () => {
    const html = renderToStaticMarkup(
      React.createElement(RequestDetail, {
        requestId: 'aaa',
        events: FULL,
        aiCalls: {
          status: 'ok',
          data: [{ request_id: 'aaa', model: 'fake-v1', result: 'ok', messages_sent: 3, duration_ms: 800, input_tokens: 300, output_tokens: 100 }],
        },
        maskedTexts: [],
        scores: {
          status: 'ok',
          data: {
            available: true,
            threshold: 0.5,
            checked: [{ channel: 'dev', score: 0.97, suspicious: true, rule_hit: true, text: 'MESSAGE-TEXT-EXAMPLE' }],
          },
        },
        onBack: () => {},
      }),
    );
    assert.ok(html.includes('took the longest: 800 ms'));
    assert.ok(html.includes('Removed · matched a rule'));
    assert.ok(html.includes('fake-v1'));
    assert.equal(html.includes('MESSAGE-TEXT-EXAMPLE'), false, 'a message text must never reach the screen');
  });

  it('request detail says so when the detector was down or the request is gone', () => {
    const down = renderToStaticMarkup(
      React.createElement(RequestDetail, {
        requestId: 'bbb',
        events: STOPPED,
        aiCalls: { status: 'ok', data: [] },
        maskedTexts: [],
        scores: { status: 'ok', data: { available: false, threshold: 0.5, checked: [] } },
        onBack: () => {},
      }),
    );
    assert.ok(down.includes('The detector was not working'));
    assert.ok(down.includes('The AI was not called for this request'));
    const gone = renderToStaticMarkup(
      React.createElement(RequestDetail, {
        requestId: 'nope',
        events: STOPPED,
        aiCalls: { status: 'ok', data: [] },
        maskedTexts: [],
        scores: { status: 'idle', data: null },
        onBack: () => {},
      }),
    );
    assert.ok(gone.includes('no longer in the latest activity'));
  });
});
