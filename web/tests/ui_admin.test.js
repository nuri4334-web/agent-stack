import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { runnerImport } from 'vite';

import {
  NO_MESSAGES_ANSWER,
  buildAnswerJourney,
  buildVerdict,
  detectorSummary,
  requestHeadline,
  sessionTimeLeft,
  summarizeAiCalls,
} from '../src/explain.js';

const ok = (security, extra = {}) => ({
  request_id: 'aaa',
  status: 'ok',
  answer: 'Done.',
  sources: [{ id: 'C1:1', channel: 'dev', author: 'Deniz', time: '2026-11-27T09:00:00+00:00', text: 'hi' }],
  security: { blocked: 0, masked: 0, suspicious: 0, alarm: false, ...security },
  ...extra,
});

function states(answer) {
  return buildAnswerJourney(answer).map((step) => step.state);
}

describe('Plain-words layer and proposed admin views', () => {
  let getAdminAiCalls;
  let getAdminDetector;

  before(async () => {
    const apiModule = await runnerImport('./src/api.js');
    ({ getAdminAiCalls, getAdminDetector } = apiModule.module);
  });

  it('safety steps: no access stops at "What you can see" and nothing after it runs', () => {
    const journey = buildAnswerJourney({ ...ok({}), status: 'no_access', sources: [] });
    assert.equal(journey[1].label, 'What you can see');
    assert.deepEqual(journey.map((s) => s.state), ['done', 'stopped', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped']);
  });

  it('safety steps: ALARM marks "Hiding secrets", a removed link marks "Checking the answer"', () => {
    assert.deepEqual(states(ok({ masked: 2, alarm: true, blocked: 1 })), ['done', 'done', 'done', 'alert', 'done', 'note', 'done']);
  });

  it('safety steps: all messages suspicious ends at "Hiding secrets"; no match ends at "Finding messages"', () => {
    const allSuspicious = ok({ suspicious: 3 }, { answer: NO_MESSAGES_ANSWER, sources: [] });
    assert.deepEqual(states(allSuspicious), ['done', 'done', 'done', 'ended', 'skipped', 'skipped', 'skipped']);
    const nothing = ok({}, { answer: NO_MESSAGES_ANSWER, sources: [] });
    assert.deepEqual(states(nothing), ['done', 'done', 'ended', 'skipped', 'skipped', 'skipped', 'skipped']);
  });

  it('verdict: only for answers without their own warning box', () => {
    assert.equal(buildVerdict(ok({ alarm: true, masked: 1 })), null);
    assert.equal(buildVerdict(ok({ suspicious: 1 })), null);
    assert.equal(buildVerdict({ ...ok({}), status: 'no_access' }), null);
    assert.equal(buildVerdict(ok({})).title, 'All 7 safety checks passed');
    assert.equal(buildVerdict(ok({ masked: 1 })).title, 'Answer ready · 1 private value hidden');
    assert.equal(buildVerdict(ok({ blocked: 2 })).tone, 'warn');
  });

  it('request headline: plain sentence, chip and reason for every kind of row', () => {
    const stopped = requestHeadline({
      person: 'ali', channel: 'yonetim', decision: 'stopped', reason_code: 'NOT_CHANNEL_MEMBER',
      steps: [{ step: 'authorization' }],
    });
    assert.deepEqual(stopped, { title: 'ali asked about #yonetim', chip: 'Stopped', tone: 'stop', reason: 'Not a member of the channel' });
    const anonymous = requestHeadline({ person: null, decision: 'stopped', reason_code: 'UNAUTHENTICATED', steps: [{ step: 'identity' }] });
    assert.equal(anonymous.title, 'Someone without a session tried to ask');
    const hidden = requestHeadline({ person: 'ali', channel: 'dev', decision: 'passed', masked_kinds: { slack_token: 2 }, steps: [{ step: 'sanitization' }] });
    assert.equal(hidden.reason, 'Hidden: 2 × Slack token');
    const login = requestHeadline({ person: 'ali', decision: 'stopped', reason_code: 'TOO_MANY_ATTEMPTS', steps: [{ step: 'login' }] });
    assert.equal(login.title, 'ali tried to sign in');
  });

  it('AI usage summary counts tokens, failures and models; missing tokens count as 0', () => {
    const summary = summarizeAiCalls([
      { model: 'm1', result: 'ok', duration_ms: 1000, input_tokens: 100, output_tokens: 20 },
      { model: 'm1', result: 'timeout', duration_ms: 3000, input_tokens: null, output_tokens: null },
    ]);
    assert.deepEqual(summary, { count: 2, ok: 1, failed: 1, inputTokens: 100, outputTokens: 20, avgMs: 2000, models: [{ model: 'm1', count: 2 }] });
  });

  it('session time left is counted against the 8-hour limit', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    assert.deepEqual(sessionTimeLeft('2026-11-28T14:00:00Z', now), { label: '4 h 0 min left', fraction: 0.5, expired: false });
    assert.equal(sessionTimeLeft('2026-11-28T09:00:00Z', now).expired, true);
  });

  it('detector summary shows counts only and never test item ids', () => {
    const det = detectorSummary({
      status: 'ready',
      measurement: { measured_at: 'x', total: 100, true_positives: 45, false_positives: 1, false_negatives: 5, false_positive_ids: ['t-7'] },
    });
    assert.equal(det.ready, true);
    assert.equal(det.measurement.injections, 50);
    assert.equal(det.measurement.normal, 50);
    assert.equal(det.measurement.catchRate, 0.9);
    assert.equal(JSON.stringify(det).includes('t-7'), false);
    assert.equal(detectorSummary({ status: 'unavailable' }).tone, 'stop');
  });

  it('a proposed endpoint the server does not have yet becomes NOT_AVAILABLE, not a crash', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => new Response('{"detail":"Not Found"}', { status: 404 });
      await assert.rejects(getAdminAiCalls(), (err) => err.code === 'NOT_AVAILABLE' && err.status === 404);
      globalThis.fetch = async () => new Response(JSON.stringify({ status: 'ready' }), { status: 200 });
      assert.deepEqual(await getAdminDetector(), { status: 'ready' });
      globalThis.fetch = async () => new Response('', { status: 401 });
      await assert.rejects(getAdminDetector(), (err) => err.code === 'UNAUTHENTICATED');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
