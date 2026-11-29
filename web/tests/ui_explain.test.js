import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

import {
  ALARM_EXPLANATION,
  GATEWAY_STEPS,
  NO_ACCESS_EXPLANATION,
  NO_MESSAGES_ANSWER,
  buildRequestTimeline,
  buildSecurityChecks,
  describeMaskedKinds,
  explainError,
  explainReason,
  explainRequest,
  splitPlaceholders,
  summarizeEvents,
  wasAiCalled,
} from '../src/explain.js';

const AUTHORIZATION_CODES = ['NO_SLACK_ACCOUNT', 'NOT_CHANNEL_MEMBER', 'CHANNEL_NOT_ALLOWED'];

const NO_ACCESS = {
  request_id: '9a1b2c3d4e5f',
  status: 'no_access',
  answer: 'There is no channel you can ask about with this name.',
  sources: [],
  security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
};

function ev(step, decision, extra = {}) {
  return {
    created_at: '2026-11-27T09:12:00+00:00',
    request_id: '9a1b2c3d4e5f',
    person: 'ali',
    channel: 'yonetim',
    step,
    decision,
    reason_code: null,
    message_count: 0,
    blocked_count: 0,
    masked_count: 0,
    suspicious_count: 0,
    masked_kinds: {},
    alarm: false,
    duration_ms: 0.4,
    ...extra,
  };
}

describe('UI explanations (Vercel style copy)', () => {
  let ChatAnswerView;
  let SecurityEventsTable;

  before(async () => {
    const appModule = await runnerImport('./src/App.jsx');
    ChatAnswerView = appModule.module.ChatAnswerView;
    SecurityEventsTable = appModule.module.SecurityEventsTable;
  });

  describe('reason codes', () => {
    it('explains every contract reason code', () => {
      for (const code of [
        'UNAUTHENTICATED',
        'INVALID_CREDENTIALS',
        'TOO_MANY_ATTEMPTS',
        ...AUTHORIZATION_CODES,
        'NO_SLACK_DATA',
        'NO_MESSAGES',
        'SECURITY_CHECK_UNAVAILABLE',
        'PROVIDER_ERROR',
        'TIMEOUT',
      ]) {
        const reason = explainReason(code, 'stopped');
        assert.equal(reason.code, code);
        assert.notEqual(reason.short, 'Unknown code', `${code} must have its own explanation`);
        assert.ok(reason.detail.length > 20);
      }
    });

    it('a stopped step without a code is an unexpected error; a passed step needs no note', () => {
      assert.equal(explainReason(null, 'stopped').short, 'Unexpected error');
      assert.equal(explainReason(null, 'passed'), null);
      assert.equal(explainReason('SOMETHING_NEW', 'stopped').short, 'Unknown code');
    });

    it('explains every error code of section 10', () => {
      for (const code of ['SECURITY_CHECK_UNAVAILABLE', 'FORBIDDEN', 'TOO_MANY_ATTEMPTS', 'TIMEOUT']) {
        assert.notEqual(explainError(code).title, 'Something went wrong');
      }
      assert.equal(explainError('NOT_A_CODE').title, 'Something went wrong');
    });
  });

  describe('masked kinds', () => {
    it('lists secrets first and keeps only kinds and positive counts', () => {
      const rows = describeMaskedKinds({ person: 3, email: 1, slack_token: 2, bad: 0, worse: 'x' });
      assert.deepEqual(
        rows.map((r) => [r.kind, r.count, r.group]),
        [
          ['slack_token', 2, 'secret'],
          ['email', 1, 'personal'],
          ['person', 3, 'name'],
        ],
      );
      assert.equal(rows[0].placeholder, '[REDACTED]');
      assert.equal(rows[2].placeholder, 'PERSON_1');
      assert.deepEqual(describeMaskedKinds(null), []);
      assert.deepEqual(describeMaskedKinds([]), []);
    });
  });

  describe('chat answer', () => {
    it('no_access lists the possible reasons but never names the one that applied', () => {
      const checks = buildSecurityChecks(NO_ACCESS);
      assert.equal(checks.find((c) => c.id === 'authorization').tone, 'danger');

      const html = renderToStaticMarkup(React.createElement(ChatAnswerView, { answerData: NO_ACCESS }));
      assert.ok(html.includes('Access Restricted:'));
      assert.ok(html.includes(NO_ACCESS_EXPLANATION));
      for (const code of AUTHORIZATION_CODES) {
        assert.equal(html.includes(code), false, `${code} must not reach the user screen`);
      }
    });

    it('alarm shows the English contract text and the Turkish explanation above the answer', () => {
      const answerData = {
        request_id: '7c2e9a0b1d3f',
        status: 'ok',
        answer: 'The deploy failed because the token was refused.',
        sources: [],
        security: { blocked: 0, masked: 2, suspicious: 0, alarm: true },
      };
      const html = renderToStaticMarkup(React.createElement(ChatAnswerView, { answerData }));
      const explanationIndex = html.indexOf(ALARM_EXPLANATION);
      assert.ok(explanationIndex !== -1 && explanationIndex < html.indexOf(answerData.answer));
      assert.ok(html.includes('At least one of them was in your question (ALARM).'));
    });

    it('all messages suspicious: the AI was not called and the screen says so', () => {
      const answerData = {
        request_id: '1a2b3c4d5e6f',
        status: 'ok',
        answer: NO_MESSAGES_ANSWER,
        sources: [],
        security: { blocked: 0, masked: 0, suspicious: 3, alarm: false },
      };
      assert.equal(wasAiCalled(answerData), false);
      const html = renderToStaticMarkup(React.createElement(ChatAnswerView, { answerData }));
      assert.ok(html.includes('the AI was not called at all'));
      assert.ok(html.includes('3 messages were removed for security reasons.'));
    });

    it('marks placeholders without changing the text', () => {
      const text = 'PERSON_1: deploy failed, token is [REDACTED] — link removed EMAIL_2';
      const parts = splitPlaceholders(text);
      assert.equal(parts.map((p) => p.text).join(''), text);
      assert.deepEqual(
        parts.filter((p) => p.kind).map((p) => p.kind),
        ['name', 'secret', 'removed', 'personal'],
      );
      assert.deepEqual(splitPlaceholders(''), []);
    });
  });

  describe('security panel', () => {
    it('timeline: steps after the stop did not run', () => {
      const timeline = buildRequestTimeline([
        ev('authorization', 'stopped', { reason_code: 'NOT_CHANNEL_MEMBER' }),
        ev('identity', 'passed'),
      ]);
      assert.equal(timeline.length, GATEWAY_STEPS.length);
      assert.deepEqual(
        timeline.map((t) => t.state),
        ['passed', 'stopped', 'not_run', 'not_run', 'not_run', 'not_run', 'not_run'],
      );
      assert.deepEqual(buildRequestTimeline([ev('login', 'passed')]), []);
    });

    it('explains a stopped request and says the AI was not called', () => {
      const sentences = explainRequest({
        person: 'ali',
        channel: 'yonetim',
        steps: [ev('authorization', 'stopped', { reason_code: 'NOT_CHANNEL_MEMBER' }), ev('identity', 'passed')],
        masked_kinds: {},
      });
      assert.equal(sentences[0], 'ali asked a question about #yonetim.');
      assert.ok(sentences.some((s) => s.includes('It stopped at the "What you can see" check: Not a member of the channel.')));
      assert.equal(sentences.at(-1), 'The AI was not called.');
    });

    it('expanded request row shows the explanation; only kinds and counts appear', () => {
      const events = [
        ev('ask_ai', 'passed', { request_id: '7c2e9a0b1d3f', channel: 'dev' }),
        ev('sanitization', 'passed', {
          request_id: '7c2e9a0b1d3f',
          channel: 'dev',
          masked_count: 5,
          masked_kinds: { slack_token: 2, person: 3 },
          alarm: true,
        }),
      ];
      const html = renderToStaticMarkup(
        React.createElement(SecurityEventsTable, {
          events,
          groupByRequest: true,
          expandedRequests: { '7c2e9a0b1d3f': true },
        }),
      );
      assert.ok(html.includes('data-testid="request-explanation"'));
      assert.ok(html.includes('Masked: 2 × Slack token, 3 × Person name.'));
      assert.ok(html.includes('The AI was called and saw only the sanitized text.'));
      assert.ok(html.includes('2 slack_token, 3 person'), 'raw kind format stays');
    });

    it('summary counts requests, stops, alarms and failed logins', () => {
      const summary = summarizeEvents([
        ev('authorization', 'stopped', { reason_code: 'NOT_CHANNEL_MEMBER' }),
        ev('identity', 'passed'),
        ev('sanitization', 'passed', { request_id: 'aaa', masked_count: 2, alarm: true, suspicious_count: 1 }),
        ev('response_check', 'passed', { request_id: 'aaa', blocked_count: 1 }),
        ev('login', 'stopped', { request_id: null, reason_code: 'TOO_MANY_ATTEMPTS' }),
      ]);
      assert.deepEqual(summary, {
        requests: 2,
        stoppedRequests: 1,
        alarms: 1,
        masked: 2,
        suspicious: 1,
        blocked: 1,
        failedLogins: 1,
      });
    });
  });
});
