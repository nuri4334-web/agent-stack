// S6-03 own tests (screen): the repo map view, the status text, the update texts and the api helpers.
import assert from 'node:assert/strict';
import { afterEach, before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

const ok = (data) => ({ status: 'ok', data, error: null });
const REPO = { repo_id: '5001', full_name: 'acme/payments', status: 'allowed', map_status: 'ready', collaborators: 2 };
const LINES = [
  { path: '', line: 'A demo payments service.', edited: false, file_changed: false, updated_at: 'x' },
  { path: 'src/', line: 'Source code.', edited: false, file_changed: false, updated_at: 'x' },
  { path: 'src/a.py', line: 'Handles a.', edited: true, file_changed: true, updated_at: 'x' },
];

describe('S6-03: repo map screen', () => {
  let view;
  let repos;
  let api;
  const render = (props) => renderToStaticMarkup(React.createElement(view.RepoMapView, { repo: REPO, ...props }));

  before(async () => {
    view = (await runnerImport('./src/pages/security/RepoMap.jsx')).module;
    repos = (await runnerImport('./src/pages/security/Repositories.jsx')).module;
    api = (await runnerImport('./src/api.js')).module;
  });

  it('status texts', () => {
    assert.equal(repos.mapStatusText('building'), 'Writing the repo map…');
    assert.equal(repos.mapStatusText('ready'), 'Repo map ready');
    assert.equal(repos.mapStatusText('error'), 'Repo map failed');
    assert.equal(repos.mapStatusText('none'), '');
    assert.equal(repos.mapStatusText(undefined), '');
  });

  it('an allowed repo row has the open button and the status; an excluded one is plain text', () => {
    const html = renderToStaticMarkup(
      React.createElement(repos.ReposTab, {
        repos: ok({ configured: true, repos: [REPO, { ...REPO, repo_id: '5002', full_name: 'acme/infra', status: 'excluded' }] }),
      }),
    );
    assert.equal((html.match(/data-testid="repo-open-map"/g) || []).length, 1);
    assert.ok(html.includes('Repo map ready'));
    assert.ok(html.includes('<strong>acme/infra</strong>'));
  });

  it('shows lines, badges, edit buttons and the history', () => {
    const html = render({
      map: ok({
        map_status: 'ready',
        lines: LINES,
        updates: [
          { id: 2, created_at: '2026-12-01T14:05:00Z', trigger: 'auto', files_new: 1, files_changed: 0, files_deleted: 0, result: 'ok', ai_calls: 1 },
        ],
      }),
    });
    assert.equal((html.match(/data-testid="map-line"/g) || []).length, 3);
    assert.ok(html.includes('Repository') && html.includes('edited by admin') && html.includes('file changed since your edit'));
    assert.ok(html.includes('>Back<') && html.includes('>Rebuild<') && html.includes('Repo map ready'));
    assert.ok(html.includes('data-testid="map-update"') && html.includes('Updated · 1 new file'));
    assert.equal(html.includes('dangerouslySetInnerHTML'), false);
    assert.equal(html.includes('href='), false);
  });

  it('the editor, the save error and the disabled buttons', () => {
    const html = render({
      map: ok({ map_status: 'ready', lines: LINES, updates: [] }),
      editingPath: 'src/a.py',
      savingPath: 'src/a.py',
      rebuildBusy: true,
      saveError: { code: 'MAP_LINE_REFUSED', message: 'x' },
    });
    assert.ok(html.includes('<textarea') && html.includes('Handles a.') && html.includes('>Save<') && html.includes('>Cancel<'));
    assert.ok(html.includes(view.MAP_LINE_REFUSED_TEXT));
    assert.equal((html.match(/disabled=""/g) || []).length, 2);
  });

  it('empty states', () => {
    assert.ok(render({ map: ok({ map_status: 'building', lines: [], updates: [] }) }).includes('Writing the repo map…'));
    assert.ok(render({ map: ok({ map_status: 'none', lines: [], updates: [] }) }).includes('No repo map yet.'));
  });

  it('update texts', () => {
    const base = { created_at: '2026-12-01T14:05:00Z', files_new: 0, files_changed: 0, files_deleted: 0 };
    const t = (extra) => view.updateText({ ...base, ...extra });
    assert.ok(t({ trigger: 'added', result: 'ok', files_new: 6 }).startsWith('Built · 6 new files · '));
    assert.ok(t({ trigger: 'auto', result: 'ok', files_changed: 1, files_deleted: 2 }).startsWith('Updated · 1 changed file, 2 deleted files · '));
    assert.ok(t({ trigger: 'rebuild', result: 'ok' }).startsWith('Rebuilt · no file changes · '));
    assert.ok(t({ trigger: 'auto', result: 'limit' }).startsWith('Daily limit reached · '));
    assert.ok(t({ trigger: 'rebuild', result: 'error' }).startsWith('Rebuilt failed · '));
  });

  describe('api helpers', () => {
    const real = globalThis.fetch;
    afterEach(() => {
      globalThis.fetch = real;
    });
    it('call the right paths and bodies', async () => {
      const calls = [];
      globalThis.fetch = async (url, init) => {
        calls.push([url, init.method || 'GET', init.body]);
        return new Response(init.method === 'PUT' ? null : JSON.stringify({ started: true, lines: [] }), {
          status: init.method === 'PUT' ? 204 : 200,
        });
      };
      await api.getAdminRepoMap('50 01');
      await api.saveAdminRepoMapLine('5001', 'src/a.py', 'Line');
      await api.rebuildAdminRepoMap('5001');
      assert.ok(calls[0][0].endsWith('/api/admin/repos/50%2001/map') && calls[0][1] === 'GET');
      assert.ok(calls[1][0].endsWith('/api/admin/repos/5001/map') && calls[1][1] === 'PUT');
      assert.deepEqual(JSON.parse(calls[1][2]), { path: 'src/a.py', line: 'Line' });
      assert.ok(calls[2][0].endsWith('/api/admin/repos/5001/rebuild') && calls[2][1] === 'POST' && calls[2][2] === '{}');
    });
  });
});
