// S6-07 own tests: state texts, retry buttons, map warning, picker keys, folder ranking, Activity log names, CSS limit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { before, describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

const ok = (data) => ({ status: 'ok', data, error: null });
const failed = { status: 'error', data: null, error: { code: 'SERVER_ERROR', message: 'boom stack trace' } };
const LINES = [{ path: 'src/', line: 'Source code.', edited: false, file_changed: false, updated_at: 'x' }];

describe('S6-07: states and texts', () => {
  let map;
  let repos;
  let texts;
  before(async () => {
    map = (await runnerImport('./src/pages/security/RepoMap.jsx')).module;
    repos = (await runnerImport('./src/pages/security/Repositories.jsx')).module;
    texts = (await runnerImport('./src/uiTexts.js')).module;
  });

  it('constants', () => {
    assert.equal(texts.MAP_ERROR_WARNING, 'Could not update the map. Showing the last good version.');
    assert.equal(map.MAP_ERROR_WARNING, texts.MAP_ERROR_WARNING);
    assert.equal(map.MAP_EMPTY_TEXT, 'No map yet.');
    assert.equal(texts.LOAD_ERROR_TEXT, 'Could not load. Try again.');
    assert.equal(texts.LOADING_TEXT, 'Loading…');
    assert.equal(texts.ASSISTANT_EMPTY_TEXT, 'Nothing new.');
  });

  it('map error with lines shows the lines and the warning; without lines only the empty text', () => {
    const view = (data) => renderToStaticMarkup(React.createElement(map.RepoMapView, { repo: { full_name: 'a/b' }, map: ok(data) }));
    const withLines = view({ map_status: 'error', lines: LINES, updates: [] });
    assert.ok(withLines.includes('data-testid="map-error-warning"') && withLines.includes('role="status"'));
    assert.ok(withLines.includes(map.MAP_ERROR_WARNING) && withLines.includes('Source code.'));
    const without = view({ map_status: 'error', lines: [], updates: [] });
    assert.equal(without.includes('map-error-warning'), false);
    assert.ok(without.includes('No map yet.'));
    assert.equal(view({ map_status: 'ready', lines: LINES, updates: [] }).includes('map-error-warning'), false);
  });

  it('a load error shows one sentence and a Try again button, never the server message', () => {
    const mapHtml = renderToStaticMarkup(
      React.createElement(map.RepoMapView, { repo: { full_name: 'a/b' }, map: failed, onRetry: () => {} }),
    );
    assert.ok(mapHtml.includes('Could not load. Try again.') && mapHtml.includes('data-testid="repo-map-retry"'));
    assert.equal(mapHtml.includes('boom') || mapHtml.includes('SERVER_ERROR'), false);
    const reposHtml = renderToStaticMarkup(React.createElement(repos.ReposTab, { repos: failed, onRetry: () => {} }));
    assert.ok(reposHtml.includes('data-testid="repositories-retry"') && !reposHtml.includes('boom'));
  });

  it('loading shows the text', () => {
    const html = renderToStaticMarkup(
      React.createElement(repos.ReposTab, { repos: { status: 'loading' }, onRetry: () => {} }),
    );
    assert.ok(html.includes('Loading…'));
  });

  it('the long code box limit and the phone rules are in the CSS; no raw hex in the new block', () => {
    const css = fs.readFileSync('src/index.css', 'utf8');
    assert.match(css, /--action-diff-max-lines:\s*15/);
    assert.match(css, /\.action-diff-code\s*\{[^}]*max-height:\s*calc\(var\(--action-diff-max-lines\)[^}]*overflow:\s*auto/s);
    const block = css.slice(css.indexOf('/* S6-07:'));
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(block), false);
  });
});

describe('S6-07: picker and folders', () => {
  let t;
  before(async () => {
    t = (await runnerImport('./src/targets.js')).module;
  });
  it('Tab in an empty open list closes without handling the key', () => {
    assert.deepEqual(t.resolveTargetPickerKey('Tab', { open: true, items: [], shiftKey: false }), {
      handled: false,
      action: 'close',
    });
    assert.deepEqual(t.resolveTargetPickerKey('Tab', { open: false, items: [] }), { handled: false });
  });
  it('folder ranking', () => {
    assert.deepEqual(t.filterFolders(['src/', 'src/refunds/'], 'r'), ['src/refunds/', 'src/']);
    assert.deepEqual(t.filterFolders(['src/', 'src/refunds/'], 's'), ['src/', 'src/refunds/']);
    assert.deepEqual(t.filterFolders(['a/xr/b/', 'r/', 'xrr/'], 'r'), ['r/', 'a/xr/b/', 'xrr/']);
  });
});

describe('S6-07: Activity log names', () => {
  let e;
  let a;
  before(async () => {
    e = (await runnerImport('./src/explain.js')).module;
    a = (await runnerImport('./src/actions.js')).module;
  });
  it('step labels', () => {
    assert.equal(e.stepLabel('github_sync'), 'GitHub sync');
    assert.equal(e.stepLabel('repo_map'), 'Repo map');
    assert.equal(e.stepLabel('assistant'), 'Assistant');
    for (const step of ['github_sync', 'repo_map', 'assistant']) assert.ok(e.stepDetail(step).length > 10);
  });
  it('reasons have texts and unknown codes stay visible', () => {
    for (const code of ['DAILY_LIMIT', 'SAME_FILE_RECENT', 'AI_ERROR', 'BAD_AI_OUTPUT', 'PATCH_NOT_APPLICABLE', 'RISKY_CHANGE', 'NO_GITHUB_ACCOUNT', 'REPO_NOT_ALLOWED', 'NO_WRITE_PERMISSION', 'FILE_CHANGED']) {
      assert.equal(e.isUnknownReasonCode(code), false, code);
      assert.notEqual(e.explainReason(code, 'stopped').short, 'Unknown code');
    }
    assert.equal(e.explainReason('SOMETHING_NEW', 'stopped').code, 'SOMETHING_NEW');
    assert.ok(e.isUnknownReasonCode('SOMETHING_NEW'));
  });
  it('github_pr actions are labelled Pull request', () => {
    assert.equal(a.formatActionKindLabel('github_pr'), 'Pull request');
  });
});

describe('S6-07: browser scenario file', () => {
  it('exists, is mocked inside, reads no demo data and holds no real-looking secret', () => {
    const script = fs.readFileSync('e2e/s6_07_github_flow.py', 'utf8');
    assert.ok(fs.existsSync('e2e/README.md'));
    assert.ok(script.includes('page.route') && script.includes('src/refunds/service.py') && script.includes('payments'));
    assert.equal(/demo[-_]data/i.test(script), false);
    for (const pattern of [/xox[bp]-/, /ATATT/, /AIza/, /ghp_/, /github_pat_/, /-----BEGIN/, /AKIA[0-9A-Z]{16}/]) {
      assert.equal(pattern.test(script), false, String(pattern));
    }
  });
});

describe('S6-07 (S6-K30): the mention shows its message', () => {
  it('helpers, preview limit and CSS clamp', async () => {
    const a = (await runnerImport('./src/assistant.js')).module;
    assert.equal(a.NOTIFICATION_TEXT_PREVIEW, 160);
    assert.equal(a.notificationText({ text: 'hi' }), 'hi');
    assert.equal(a.notificationText({ text: null }), '');
    assert.equal(a.notificationText({}), '');
    assert.equal(a.notificationTextIsLong('x'.repeat(160)), false);
    assert.equal(a.notificationTextIsLong('x'.repeat(161)), true);
    const css = fs.readFileSync('src/index.css', 'utf8');
    assert.match(css, /\.assistant-item-text\s*\{[^}]*-webkit-line-clamp:\s*3/s);
    const src = fs.readFileSync('src/components/Assistant.jsx', 'utf8');
    assert.ok(src.includes('assistant-notification-text-') && src.includes('assistant-notification-more-'));
    assert.equal(src.includes('dangerouslySetInnerHTML'), false);
  });
});

describe('S6-07 review round 1', () => {
  it('the repo map shows Loading… while loading or idle, without a retry handler too', async () => {
    const map = (await runnerImport('./src/pages/security/RepoMap.jsx')).module;
    for (const status of ['loading', 'idle']) {
      const html = renderToStaticMarkup(React.createElement(map.RepoMapView, { repo: { full_name: 'a/b' }, map: { status } }));
      assert.ok(html.includes('Loading…'), status);
    }
  });
  it('blank notification text is no text', async () => {
    const a = (await runnerImport('./src/assistant.js')).module;
    for (const text of ['', '   \n', null, undefined, 5]) assert.equal(a.notificationText({ text }), '');
  });
});
