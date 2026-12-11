// S6-02 addition (section 12b): notice after Add, last sync line, Connect GitHub card text, menu order.
// Written from S6-02-TEKNIK-ARAYUZ section 12b before the code exists. No network, no DOM library: components are
// rendered with renderToStaticMarkup, and click handlers are found by expanding the element tree (no hooks needed).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(TESTS_DIR, '..', 'src');

const moduleCache = new Map();

async function loadSrcModule(relFromSrc) {
  const absPath = path.join(SRC_DIR, relFromSrc);
  assert.ok(fs.existsSync(absPath), `Expected module web/src/${relFromSrc} to exist`);
  if (!moduleCache.has(absPath)) {
    const loaded = await runnerImport(`./src/${relFromSrc}`);
    moduleCache.set(absPath, loaded.module);
  }
  return moduleCache.get(absPath);
}

function decodeHtml(html) {
  return html
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

function render(Component, props) {
  return decodeHtml(renderToStaticMarkup(React.createElement(Component, props)));
}

/** Plain text of markup, tags removed. */
function textOf(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

const PAYMENTS = {
  repo_id: '5001',
  full_name: 'acme-test/payments',
  status: 'allowed',
  map_status: 'none',
  map_updated_at: null,
  files: 0,
  skipped: 0,
  collaborators: 4,
};

const STARTED_TEXT = 'Added. Collaborators are being read from GitHub; people can ask about it in a moment.';
const RUNNING_TEXT = 'Added. A sync is already running; collaborators arrive with the next sync (within 5 minutes).';
const ERROR_KIND = 'rate_limited_xyz';

function run(overrides = {}) {
  return {
    source: 'github',
    trigger: 'scheduled',
    started_at: '2026-12-11T10:00:00Z',
    finished_at: '2026-12-11T10:01:30Z',
    result: 'ok',
    error_kind: null,
    ok_count: 3,
    failed_count: 0,
    ...overrides,
  };
}

function resource(overrides = {}) {
  return {
    status: 'ok',
    error: null,
    data: {
      configured: true,
      org: 'acme-test',
      last_sync: null,
      blocked_count: 0,
      repos: [PAYMENTS],
      ...overrides,
    },
  };
}

async function reposModule() {
  return loadSrcModule('pages/security/Repositories.jsx');
}

/** Texts of every element carrying role="status" in a markup string. */
function statusTexts(html) {
  const found = [];
  for (const match of html.matchAll(/<([a-zA-Z0-9]+)\b[^>]*\brole="status"[^>]*>([\s\S]*?)<\/\1>/g)) {
    found.push(textOf(match[2]));
  }
  return found;
}

/** The free time part of a last sync text, between the prefix and the final " · Word". */
function timePart(text) {
  const match = /^Last sync: ([\s\S]*) · (OK|Error|Skipped|Running)$/.exec(text);
  assert.ok(match, `unexpected last sync text: ${text}`);
  return match[1];
}

describe('S6-02 addNoticeText', () => {
  it('started true: the collaborators are being read', async () => {
    const mod = await reposModule();
    assert.equal(typeof mod.addNoticeText, 'function', 'Repositories.jsx must export addNoticeText');
    assert.equal(mod.addNoticeText(true), STARTED_TEXT);
  });

  it('anything else: a sync is already running', async () => {
    const mod = await reposModule();
    assert.equal(typeof mod.addNoticeText, 'function', 'Repositories.jsx must export addNoticeText');
    for (const value of [false, undefined, null, 'true', 1, 0]) {
      assert.equal(mod.addNoticeText(value), RUNNING_TEXT, `value ${String(value)}`);
    }
  });
});

describe('S6-02 lastSyncText', () => {
  it('null and undefined: never', async () => {
    const mod = await reposModule();
    assert.equal(typeof mod.lastSyncText, 'function', 'Repositories.jsx must export lastSyncText');
    assert.equal(mod.lastSyncText(null), 'Last sync: never');
    assert.equal(mod.lastSyncText(undefined), 'Last sync: never');
  });

  it('result words: ok, error, skipped, running', async () => {
    const mod = await reposModule();
    assert.equal(typeof mod.lastSyncText, 'function', 'Repositories.jsx must export lastSyncText');
    const cases = [
      [run({ result: 'ok' }), 'OK'],
      [run({ result: 'error', error_kind: ERROR_KIND, failed_count: 2 }), 'Error'],
      [run({ result: 'skipped' }), 'Skipped'],
      [run({ result: null, finished_at: null }), 'Running'],
    ];
    for (const [value, word] of cases) {
      const text = mod.lastSyncText(value);
      assert.equal(typeof text, 'string');
      assert.ok(text.startsWith('Last sync: '), text);
      assert.ok(text.endsWith(` · ${word}`), `${text} should end with " · ${word}"`);
    }
  });

  it('the time part is never empty (finished runs and a running one)', async () => {
    const mod = await reposModule();
    assert.equal(typeof mod.lastSyncText, 'function', 'Repositories.jsx must export lastSyncText');
    const runs = [
      run({ result: 'ok' }),
      run({ result: 'error', error_kind: ERROR_KIND }),
      run({ result: 'skipped' }),
      run({ result: null, finished_at: null }),
    ];
    for (const value of runs) {
      const part = timePart(mod.lastSyncText(value)).trim();
      assert.ok(part.length > 0, 'time part must not be empty');
      assert.ok(!/Invalid Date|undefined|null|NaN/.test(part), `time part looks unformatted: ${part}`);
    }
  });

  it('never shows the error kind', async () => {
    const mod = await reposModule();
    assert.equal(typeof mod.lastSyncText, 'function', 'Repositories.jsx must export lastSyncText');
    for (const result of ['error', 'skipped', 'ok']) {
      const text = mod.lastSyncText(run({ result, error_kind: ERROR_KIND, failed_count: 1 }));
      assert.ok(!text.includes(ERROR_KIND), `${result}: error_kind leaked: ${text}`);
      assert.ok(!text.includes('rate_limited'), `${result}: error_kind leaked: ${text}`);
    }
  });
});

describe('S6-02 ReposTab notice and last sync', () => {
  async function tab() {
    const mod = await reposModule();
    assert.equal(typeof mod.ReposTab, 'function');
    return mod.ReposTab;
  }

  it('a non-empty notice is rendered inside an element with role="status"', async () => {
    const ReposTab = await tab();
    for (const notice of [STARTED_TEXT, RUNNING_TEXT, 'Some other notice']) {
      const html = render(ReposTab, { repos: resource(), onAdd() {}, onRemove() {}, notice });
      assert.ok(
        statusTexts(html).some((t) => t.includes(notice)),
        `notice "${notice}" must be inside role="status"`,
      );
    }
  });

  it('no notice (null, missing, empty string): the notice text is not on the screen', async () => {
    const ReposTab = await tab();
    for (const props of [{ notice: null }, {}, { notice: '' }]) {
      const html = render(ReposTab, { repos: resource(), onAdd() {}, onRemove() {}, ...props });
      const text = textOf(html);
      assert.ok(!text.includes(STARTED_TEXT) && !text.includes(RUNNING_TEXT));
      assert.ok(
        statusTexts(html).every((t) => t.trim() !== ''),
        'no empty role="status" element for an empty notice',
      );
    }
  });

  it('configured: the last sync text of the run is shown', async () => {
    const ReposTab = await tab();
    const mod = await reposModule();
    assert.equal(typeof mod.lastSyncText, 'function');
    for (const last of [run({ result: 'ok' }), run({ result: 'error', error_kind: ERROR_KIND }), run({ result: null, finished_at: null })]) {
      const html = render(ReposTab, { repos: resource({ last_sync: last }), onAdd() {}, onRemove() {} });
      const text = textOf(html);
      assert.ok(text.includes(mod.lastSyncText(last)), `expected "${mod.lastSyncText(last)}" in the tab`);
      assert.ok(!text.includes(ERROR_KIND), 'error_kind is not on the screen');
    }
  });

  it('configured with no run yet: Last sync: never', async () => {
    const ReposTab = await tab();
    const html = render(ReposTab, { repos: resource({ last_sync: null }), onAdd() {}, onRemove() {} });
    assert.ok(textOf(html).includes('Last sync: never'));
  });

  it('not configured: no last sync text at all', async () => {
    const ReposTab = await tab();
    for (const last of [null, run({ result: 'ok' })]) {
      const html = render(ReposTab, {
        repos: resource({ configured: false, org: '', repos: [], last_sync: last }),
        onAdd() {},
        onRemove() {},
      });
      assert.ok(!textOf(html).includes('Last sync'), 'no last sync text when GitHub is not set up');
      assert.ok(textOf(html).includes('GitHub is not set up on the server.'));
    }
  });
});

describe('S6-02 Connect GitHub card text and menu order', () => {
  it('the GitHub card explains that repo: needs GitHub', async () => {
    const mod = await loadSrcModule('components/ConnectCard.jsx');
    const html = render(mod.ConnectCard, {
      user: { username: 'ali', name: 'Ali Kaya', role: 'user', slack_linked: true, jira_linked: true, github_linked: false },
      apiUrl: 'http://api.example.test',
    });
    assert.ok(html.includes('Connect GitHub'));
    assert.ok(textOf(html).includes('repo:'), 'the GitHub card text mentions repo:');
  });

  it('repositories comes right after channels in the security menu', async () => {
    const router = await loadSrcModule('router.js');
    const channels = router.SECURITY_SECTIONS.indexOf('channels');
    const repositories = router.SECURITY_SECTIONS.indexOf('repositories');
    assert.ok(channels >= 0, 'channels entry exists');
    assert.ok(repositories >= 0, 'repositories entry exists');
    assert.equal(repositories, channels + 1);
  });
});
