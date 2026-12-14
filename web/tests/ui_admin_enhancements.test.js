import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

import {
  describeMiniStepsStatus,
  extractStoppedRequests,
  filterActivityGroups,
  filterStoppedRequests,
  summarizeTokenUsage,
} from '../src/explain.js';
import { buildSecurityPath, parseRoute } from '../src/router.js';
import { groupEventsByRequestId } from '../src/security.js';

function ev(request_id, step, decision, extra = {}) {
  return {
    created_at: '2026-11-29T22:30:00+00:00',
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
    duration_ms: 1.0,
    ...extra,
  };
}

const SAMPLE_EVENTS = [
  // 1. Clean pass
  ev('req-clean', 'presentation', 'passed', { created_at: '2026-11-29T22:35:00+00:00' }),
  ev('req-clean', 'response_check', 'passed'),
  ev('req-clean', 'ask_ai', 'passed'),
  ev('req-clean', 'sanitization', 'passed'),
  ev('req-clean', 'data_selection', 'passed', { message_count: 2 }),
  ev('req-clean', 'authorization', 'passed'),
  ev('req-clean', 'identity', 'passed'),
  // 2. Stopped (not a channel member)
  ev('req-stopped', 'authorization', 'stopped', {
    created_at: '2026-11-29T22:31:00+00:00',
    channel: 'yonetim',
    reason_code: 'NOT_CHANNEL_MEMBER',
  }),
  ev('req-stopped', 'identity', 'passed', { channel: 'yonetim' }),
  // 3. Alarm + masked
  ev('req-alarm', 'presentation', 'passed', { created_at: '2026-11-29T22:28:00+00:00', person: 'ayse' }),
  ev('req-alarm', 'response_check', 'passed', { person: 'ayse', blocked_count: 1 }),
  ev('req-alarm', 'ask_ai', 'passed', { person: 'ayse' }),
  ev('req-alarm', 'sanitization', 'passed', {
    person: 'ayse',
    masked_count: 2,
    masked_kinds: { slack_token: 1, person: 1 },
    alarm: true,
  }),
  ev('req-alarm', 'data_selection', 'passed', { person: 'ayse', message_count: 3 }),
  ev('req-alarm', 'authorization', 'passed', { person: 'ayse' }),
  ev('req-alarm', 'identity', 'passed', { person: 'ayse' }),
  // 4. Sign-in event (non-gateway)
  ev(null, 'login', 'passed', { created_at: '2026-11-29T22:32:00+00:00', person: 'admin', channel: null }),
  // 5. Failed login (stopped auth)
  ev(null, 'login', 'stopped', {
    created_at: '2026-11-29T22:20:00+00:00',
    person: 'unknown_user',
    channel: null,
    reason_code: 'INVALID_CREDENTIALS',
  }),
];

describe('Admin screen enhancements (KPI filters, MiniSteps tooltips, Stopped requests, Token graphs)', () => {
  let OverviewTab;
  let StoppedRequestsTab;
  let AiUsageTab;
  let RequestDetail;
  let MiniSteps;
  let SideNav;
  let StatTile;

  before(async () => {
    const admin = await runnerImport('./src/AdminViews.jsx');
    ({ OverviewTab, StoppedRequestsTab, AiUsageTab, RequestDetail } = admin.module);
    const explainMod = await runnerImport('./src/SecurityExplain.jsx');
    ({ MiniSteps } = explainMod.module);
    const sideNavMod = await runnerImport('./src/components/SideNav.jsx');
    SideNav = sideNavMod.module.SideNav;
    const tileMod = await runnerImport('./src/components/StatTile.jsx');
    StatTile = tileMod.module.StatTile;
  });

  describe('1. Clickable Overview KPI tiles & activity filtering', () => {
    it('filterActivityGroups filters questions, stopped, alarms, and masked accurately', () => {
      assert.equal(filterActivityGroups(SAMPLE_EVENTS, null).length, 5);
      assert.deepEqual(
        filterActivityGroups(SAMPLE_EVENTS, 'questions').map((g) => g.request_id),
        ['req-clean', 'req-stopped', 'req-alarm'],
      );
      assert.deepEqual(
        filterActivityGroups(SAMPLE_EVENTS, 'stopped').map((g) => g.request_id),
        ['req-stopped'],
      );
      assert.deepEqual(
        filterActivityGroups(SAMPLE_EVENTS, 'alarms').map((g) => g.request_id),
        ['req-alarm'],
      );
      assert.deepEqual(
        filterActivityGroups(SAMPLE_EVENTS, 'masked').map((g) => g.request_id),
        ['req-alarm'],
      );
    });

    it('StatTile renders a keyboard-accessible button with aria-pressed when clickable', () => {
      const clickableHtml = renderToStaticMarkup(
        React.createElement(StatTile, {
          label: 'Stopped',
          value: 1,
          tone: 'stop',
          selected: true,
          onClick: () => {},
        }),
      );
      assert.ok(clickableHtml.includes('<button'));
      assert.ok(clickableHtml.includes('aria-pressed="true"'));
      assert.ok(clickableHtml.includes('tile-selected'));

      const staticHtml = renderToStaticMarkup(React.createElement(StatTile, { label: 'Info', value: 2 }));
      assert.ok(staticHtml.startsWith('<div'));
    });

    it('OverviewTab renders clickable KPI buttons for Questions asked, Stopped, Secrets, and Values hidden', () => {
      const html = renderToStaticMarkup(
        React.createElement(OverviewTab, {
          events: SAMPLE_EVENTS,
          eventsLoading: false,
          aiCalls: { status: 'ok', data: [] },
          detector: { status: 'ok', data: { status: 'ready' } },
          sync: { status: 'ok', data: {} },
          onOpen: () => {},
          onOpenRequest: () => {},
        }),
      );
      assert.ok(html.includes('Questions asked'));
      assert.ok(html.includes('tile-interactive'));
      assert.ok(html.includes('aria-pressed="false"'));
    });
  });

  describe('2. MiniSteps 7-dot hover status report tooltip', () => {
    it('describeMiniStepsStatus generates distinct, accurate reports for stopped, alarm, masked, and clean requests', () => {
      const groups = groupEventsByRequestId(SAMPLE_EVENTS);
      const stoppedGroup = groups.find((g) => g.request_id === 'req-stopped');
      const alarmGroup = groups.find((g) => g.request_id === 'req-alarm');
      const cleanGroup = groups.find((g) => g.request_id === 'req-clean');

      const stoppedReport = describeMiniStepsStatus(stoppedGroup);
      assert.equal(stoppedReport.tone, 'stop');
      assert.ok(stoppedReport.headline.includes('What you can see'));
      assert.ok(stoppedReport.summary.includes('#yonetim'));
      assert.ok(stoppedReport.summary.includes('not a member'));
      assert.ok(stoppedReport.summary.includes('AI was not called'));
      assert.equal(stoppedReport.steps.length, 7);

      const alarmReport = describeMiniStepsStatus(alarmGroup);
      assert.equal(alarmReport.tone, 'stop');
      assert.ok(alarmReport.headline.includes('ALARM'));
      assert.ok(alarmReport.summary.includes('Slack token'));

      const cleanReport = describeMiniStepsStatus(cleanGroup);
      assert.equal(cleanReport.tone, 'ok');
      assert.equal(cleanReport.headline, 'All 7 safety checks passed');
      assert.ok(cleanReport.summary.includes('Answered normally'));
    });

    it('MiniSteps renders hover tooltip markup and native title with the status report', () => {
      const stoppedGroup = groupEventsByRequestId(SAMPLE_EVENTS).find((g) => g.request_id === 'req-stopped');
      const html = renderToStaticMarkup(
        React.createElement(MiniSteps, { steps: stoppedGroup.steps, group: stoppedGroup }),
      );
      assert.ok(html.includes('data-testid="mini-steps"'));
      assert.ok(html.includes('role="tooltip"'));
      assert.ok(html.includes('#yonetim'));
      assert.ok(html.includes('What you can see'));
    });
  });

  describe('3. Stopped requests Monitoring section and filters', () => {
    it('SideNav lists Stopped requests under Monitoring and router maps /security/stopped', () => {
      assert.deepEqual(parseRoute('/security/stopped'), {
        page: 'security',
        target: null,
        section: 'stopped',
        requestId: null,
        inviteToken: null,
      });
      assert.equal(buildSecurityPath('stopped'), '/security/stopped');

      const navHtml = renderToStaticMarkup(
        React.createElement(SideNav, { active: 'stopped', counts: { stopped: 2 } }),
      );
      assert.ok(navHtml.includes('Stopped requests'));
      assert.ok(navHtml.includes('aria-current="page"'));
    });

    it('extractStoppedRequests and filterStoppedRequests filter by category, person, channel, and search query', () => {
      const items = extractStoppedRequests(SAMPLE_EVENTS, []);
      assert.equal(items.length, 2);

      const accessOnly = filterStoppedRequests(items, { category: 'access' });
      assert.equal(accessOnly.length, 1);
      assert.equal(accessOnly[0].requestId, 'req-stopped');
      assert.ok(accessOnly[0].attemptedAction.includes('ali asked the AI about #yonetim'));
      assert.equal(accessOnly[0].reasonCode, 'NOT_CHANNEL_MEMBER');
      assert.equal(accessOnly[0].aiCalled, false);

      const authOnly = filterStoppedRequests(items, { category: 'auth' });
      assert.equal(authOnly.length, 1);
      assert.equal(authOnly[0].reasonCode, 'INVALID_CREDENTIALS');

      const byChannel = filterStoppedRequests(items, { channel: 'yonetim' });
      assert.equal(byChannel.length, 1);

      const byQuery = filterStoppedRequests(items, { query: 'not_channel_member' });
      assert.equal(byQuery.length, 1);
    });

    it('StoppedRequestsTab renders stopped details, privacy explanation, and inspect button', () => {
      const html = renderToStaticMarkup(
        React.createElement(StoppedRequestsTab, {
          events: SAMPLE_EVENTS,
          maskedTexts: [],
          loading: false,
          onOpenRequest: () => {},
        }),
      );
      assert.ok(html.includes('Stopped requests'));
      assert.ok(html.includes('ali asked the AI about #yonetim'));
      assert.ok(html.includes('NOT_CHANNEL_MEMBER'));
      assert.ok(html.includes('Question text is never stored when a request is stopped before sanitization'));
      assert.ok(html.includes('Inspect request'));
    });
  });

  describe('4. AI token usage: total, today, daily breakdown, and per-request chart', () => {
    const NOW = new Date('2026-11-29T23:00:00').getTime();
    const CALLS = [
      {
        request_id: 'req-yesterday',
        created_at: '2026-11-28T14:00:00',
        model: 'gemini-2.5-flash',
        result: 'ok',
        messages_sent: 2,
        duration_ms: 420,
        input_tokens: 400,
        output_tokens: 100,
      },
      {
        request_id: 'req-clean',
        created_at: '2026-11-29T10:15:00',
        model: 'gemini-2.5-flash',
        result: 'ok',
        messages_sent: 2,
        duration_ms: 350,
        input_tokens: 250,
        output_tokens: 50,
      },
      {
        request_id: 'req-alarm',
        created_at: '2026-11-29T18:45:00',
        model: 'gemini-2.5-flash',
        result: 'ok',
        messages_sent: 3,
        duration_ms: 500,
        input_tokens: 180,
        output_tokens: 20,
      },
    ];

    it('summarizeTokenUsage calculates total tokens, today tokens, daily buckets, and request share', () => {
      const stats = summarizeTokenUsage(CALLS, { now: NOW, requestId: 'req-clean' });
      assert.equal(stats.totalTokens, 1000);
      assert.equal(stats.totalInput, 830);
      assert.equal(stats.totalOutput, 170);
      assert.equal(stats.todayTokens, 500);
      assert.equal(stats.todayCalls, 2);
      assert.equal(stats.todayShare, 0.5);
      assert.equal(stats.byDay.length, 2);
      assert.equal(stats.byDay[1].isToday, true);
      assert.equal(stats.byDay[1].label, 'Today');
      assert.equal(stats.byDay[1].totalTokens, 500);
      assert.equal(stats.requestFound, true);
      assert.equal(stats.requestTokens, 300);
      assert.equal(stats.requestInput, 250);
      assert.equal(stats.requestOutput, 50);
      assert.equal(stats.requestShareOfTotal, 0.3);
      assert.equal(stats.requestShareOfToday, 0.6);
    });

    it('AiUsageTab displays Total tokens, Used today, and Per call / By day chart toggles', () => {
      const html = renderToStaticMarkup(
        React.createElement(AiUsageTab, {
          resource: { status: 'ok', data: CALLS },
          events: SAMPLE_EVENTS,
          onOpenRequest: () => {},
        }),
      );
      assert.ok(html.includes('Total tokens'));
      assert.ok(html.includes('Used today'));
      assert.ok(html.includes('Per call'));
      assert.ok(html.includes('By day'));
      assert.ok(html.includes('data-testid="ai-token-summary"'));
    });

    it('RequestDetail displays the request-specific token chart compared against today and total', () => {
      const html = renderToStaticMarkup(
        React.createElement(RequestDetail, {
          requestId: 'req-clean',
          events: SAMPLE_EVENTS,
          aiCalls: { status: 'ok', data: CALLS },
          maskedTexts: [],
          scores: { status: 'ok', data: { available: true, threshold: 0.5, checked: [] } },
          onBack: () => {},
        }),
      );
      assert.ok(html.includes('data-testid="request-token-summary"'));
      assert.ok(html.includes('data-testid="request-token-chart"'));
      assert.ok(html.includes('This request'));
      assert.ok(html.includes('Used today'));
      assert.ok(html.includes('Total tokens'));
      assert.ok(html.includes('300'));
    });
  });
});
