// S6-02 own tests (screen): the Repositories tab, the Connect GitHub card and the connect helpers.
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';


const REPO = (extra) => ({
  repo_id: '5001', full_name: 'acme/payments', status: 'excluded', map_status: 'none', map_updated_at: null,
  files: 0, skipped: 0, collaborators: 3, ...extra,
});
const ok = (data) => ({ status: 'ok', data, error: null });

describe('S6-02: Repositories tab', () => {
  let ReposTab;
  let ConnectCard;
  let api;
  let connectErrors;
  let router;
  const render = (props) => renderToStaticMarkup(React.createElement(ReposTab, props));

  before(async () => {
    ReposTab = (await runnerImport('./src/pages/security/Repositories.jsx')).module.ReposTab;
    api = (await runnerImport('./src/api.js')).module;
    connectErrors = (await runnerImport('./src/connectErrors.js')).module;
    router = (await runnerImport('./src/router.js')).module;
    ConnectCard = (await runnerImport('./src/components/ConnectCard.jsx')).module.ConnectCard;
  });

  it('shows name, status, collaborators and the right button', () => {
    const html = render({
      repos: ok({ configured: true, blocked_count: 0, repos: [REPO(), REPO({ repo_id: '5002', full_name: 'acme/infra', status: 'allowed' })] }),
    });
    assert.ok(html.includes('acme/payments') && html.includes('Not added') && html.includes('>Add<'));
    assert.ok(html.includes('acme/infra') && html.includes('Allowed') && html.includes('>Remove<'));
    assert.ok(html.includes('3 collaborators'));
    assert.equal(html.includes('dangerouslySetInnerHTML'), false);
    assert.equal(html.includes('href='), false);
  });

  it('disables only the busy repository button', () => {
    const html = render({
      repos: ok({ configured: true, blocked_count: 0, repos: [REPO(), REPO({ repo_id: '5002', full_name: 'acme/infra' })] }),
      busyRepoId: '5001',
    });
    assert.equal((html.match(/disabled/g) || []).length, 1);
  });

  it('blocked count is only a number', () => {
    const one = render({ repos: ok({ configured: true, blocked_count: 1, repos: [] }) });
    const two = render({ repos: ok({ configured: true, blocked_count: 2, repos: [REPO()] }) });
    assert.ok(one.includes('1 blocked repository') && !one.includes('1 blocked repositories'));
    assert.ok(two.includes('2 blocked repositories'));
  });

  it('not configured: the message and no buttons; empty list: the empty text', () => {
    const off = render({ repos: ok({ configured: false, blocked_count: 0, repos: [REPO()] }) });
    assert.ok(off.includes('GitHub is not set up on the server.'));
    assert.equal(off.includes('<button'), false);
    const empty = render({ repos: ok({ configured: true, blocked_count: 0, repos: [] }) });
    assert.ok(empty.includes('No repositories yet. They appear after the next sync.'));
  });

  it('Connect GitHub card only for a strict false', () => {
    const card = (user) => renderToStaticMarkup(React.createElement(ConnectCard, { user, apiUrl: 'http://x' }));
    const slackJira = { slack_linked: true, jira_linked: true };
    assert.equal(card({ ...slackJira }), '');
    assert.equal(card({ ...slackJira, github_linked: true }), '');
    const html = card({ ...slackJira, github_linked: false });
    assert.ok(html.includes('Connect GitHub') && html.includes('http://x/api/github/connect'));
  });

  it('add notice and last sync texts', async () => {
    const mod = (await runnerImport('./src/pages/security/Repositories.jsx')).module;
    assert.ok(mod.addNoticeText(true).startsWith('Added. Collaborators are being read'));
    assert.ok(mod.addNoticeText(false).includes('A sync is already running'));
    assert.ok(mod.addNoticeText(undefined).includes('A sync is already running'));
    assert.equal(mod.lastSyncText(null), 'Last sync: never');
    const base = { started_at: '2026-12-01T09:00:00+00:00', finished_at: '2026-12-01T09:01:00+00:00' };
    assert.ok(mod.lastSyncText({ ...base, result: 'ok' }).endsWith(' · OK'));
    assert.ok(mod.lastSyncText({ ...base, result: 'error', error_kind: 'SECRET_KIND' }).endsWith(' · Error'));
    assert.ok(!mod.lastSyncText({ ...base, result: 'error', error_kind: 'SECRET_KIND' }).includes('SECRET_KIND'));
    assert.ok(mod.lastSyncText({ ...base, result: 'skipped' }).endsWith(' · Skipped'));
    const running = mod.lastSyncText({ started_at: base.started_at, finished_at: null, result: null });
    assert.ok(running.startsWith('Last sync: ') && running.endsWith(' · Running') && !running.includes('—'));
  });

  it('notice has role status; last sync only when configured', () => {
    const data = { configured: true, blocked_count: 0, last_sync: null, repos: [REPO()] };
    const html = render({ repos: ok(data), notice: 'Added. hello' });
    assert.ok(/role="status"[^>]*>Added\. hello/.test(html));
    assert.ok(html.includes('Last sync: never'));
    assert.equal(render({ repos: ok(data) }).includes('role="status"'), false);
    assert.equal(render({ repos: ok({ ...data, configured: false }) }).includes('Last sync'), false);
  });

  it('connect helpers and the route', () => {
    assert.equal(api.getConnectUrl('github', 'http://x/'), 'http://x/api/github/connect');
    assert.equal(api.getGithubConnectUrl('http://x'), 'http://x/api/github/connect');
    assert.equal(api.getConnectUrl('gitlab'), '');
    assert.equal(connectErrors.parseConnectQuery('?connected=github').notice.message, 'GitHub connected');
    assert.ok(router.SECURITY_SECTIONS.includes('repositories'));
    assert.equal(router.parseRoute('/security/repositories').section, 'repositories');
  });
});
