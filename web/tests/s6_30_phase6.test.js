// S6-30 phase 6 tests (K-C): Security pages in the new look (donut, recent activity table, shared CSS). Presentation only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const h = React.createElement;
const ev = (rid, step, decision, extra = {}) => ({
  created_at: '2026-12-17T14:30:00+00:00', request_id: rid, person: 'ali', channel: 'dev', step, decision, reason_code: null,
  message_count: 0, blocked_count: 0, masked_count: 0, suspicious_count: 0, masked_kinds: {}, alarm: false, duration_ms: 1, ...extra,
});
const EVENTS = [ev('r1', 'presentation', 'passed'), ev('r1', 'identity', 'passed'), ev('r2', 'authorization', 'stopped', { reason_code: 'NOT_CHANNEL_MEMBER' }), ev('r2', 'identity', 'passed')];

describe('S6-30 Security pages', () => {
  it('DonutChart draws one arc per non-zero part from the same numbers and shows the total', async () => {
    const { DonutChart } = (await runnerImport('./src/Charts.jsx')).module;
    const html = renderToStaticMarkup(h(DonutChart, { label: 'x', centerLabel: 'requests', parts: [
      { key: 'a', label: 'Answered', value: 120, tone: 'ok' }, { key: 'b', label: 'Stopped', value: 8, tone: 'stop' }, { key: 'c', label: 'None', value: 0, tone: 'warn' }] }));
    assert.equal((html.match(/class="donut-seg /g) || []).length, 2);
    assert.ok(html.includes('>128<') && html.includes('requests') && html.includes('>120<'));
    assert.equal(renderToStaticMarkup(h(DonutChart, { label: 'x', parts: [{ key: 'a', label: 'A', value: 0, tone: 'ok' }] })), '');
  });

  it('the Overview shows the recent activity as a table that keeps the request rows and the safety checks', async () => {
    const { OverviewTab } = (await runnerImport('./src/AdminViews.jsx')).module;
    const html = renderToStaticMarkup(h(OverviewTab, { events: EVENTS, eventsLoading: false, aiCalls: { status: 'ok', data: [] }, detector: { status: 'ok', data: { status: 'ready' } }, sync: { status: 'ok', data: {} }, onOpen() {}, onOpenRequest() {} }));
    assert.ok(html.includes('data-testid="recent-activity-table"') && html.includes('Latest activity'));
    assert.ok(html.includes('data-testid="mini-steps"') && html.includes('NOT_CHANNEL_MEMBER') === false);
    assert.equal((html.match(/request-row /g) || []).length, 2);
  });

  it('the Security stylesheet is loaded and uses only theme variables; every old sub page is still routed', () => {
    const css = read('redesign-security.css');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(css));
    assert.ok(read('main.jsx').includes('redesign-security.css'));
    const sec = read('pages/Security.jsx');
    for (const id of ['overview', 'stopped', 'activity', 'flagged', 'ai', 'actions', 'detector', 'channels', 'repositories', 'people', 'sync', 'request']) assert.ok(sec.includes(`'${id}'`), id);
  });
});
