import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const t = (await runnerImport('./src/targets.js', { root: WEB_DIR })).module;

const STATE = {
  'repo:': { items: ['payments', 'Docs-site'], loaded: true },
};

describe('S6-02b own: repo: source', () => {
  it('filters repos: starts first, then contains, case-insensitive', () => {
    assert.deepEqual(t.filterRepos(['my-pay', 'payments', 'Pay2'], 'PAY'), ['payments', 'Pay2', 'my-pay']);
    assert.deepEqual(t.filterRepos([{ name: 'a' }, { name: 'b' }], ''), [{ name: 'a' }, { name: 'b' }]);
  });
  it('repo:p + Tab completes with one space', () => {
    const text = 'see repo:p';
    const r = t.completeTargetSelection(text, 'payments', text.length, t.TARGET_SOURCES, STATE);
    assert.equal(r.text, 'see repo:payments ');
    assert.equal(r.cursor, r.text.length);
  });
  it('active query carries source, context null and cacheKey', () => {
    const a = t.getActiveTargetQuery('repo:pa', 7, t.TARGET_SOURCES, STATE);
    assert.equal(a.trigger, 'repo:');
    assert.equal(a.query, 'pa');
    assert.equal(a.context, null);
    assert.equal(a.cacheKey, 'repo:');
  });
});

describe('S6-02b own: / folder source', () => {
  it('opens after a known repo token with context and cacheKey', () => {
    const text = 'repo:Payments. /r';
    const a = t.getActiveTargetQuery(text, text.length, t.TARGET_SOURCES, STATE);
    assert.equal(a.trigger, '/');
    assert.equal(a.query, 'r');
    assert.deepEqual(a.context, { repo: 'payments' });
    assert.equal(a.cacheKey, '/:{"repo":"payments"}');
  });
  it('never opens without a repo token before it, or for an unknown repo', () => {
    for (const text of ['a /b', '/x', 'a/b', 'http://x', 'repo:payments x /b', 'repo:nope /b', 'myrepo:payments /b']) {
      const a = t.getActiveTargetQuery(text, text.length, t.TARGET_SOURCES, STATE);
      assert.equal(a, null, text);
    }
  });
  it('does not open while the repo list is not loaded', () => {
    const a = t.getActiveTargetQuery('repo:payments /s', 16, t.TARGET_SOURCES, {});
    assert.equal(a, null);
  });
  it('completes the folder with a leading slash and one space', () => {
    const text = 'repo:payments \t/r';
    const r = t.completeTargetSelection(text, 'src/refunds/', text.length, t.TARGET_SOURCES, STATE);
    assert.equal(r.text, 'repo:payments \t/src/refunds/ ');
  });
  it('filters folders by prefix, then contains', () => {
    assert.deepEqual(t.filterFolders(['src/', 'src/refunds/', 'docs/src/'], 'src'), [
      'src/',
      'docs/src/',
      'src/refunds/',
    ]); // S6-07: last-folder-name group first
    assert.deepEqual(t.filterFolders(['src/', 'x/refunds/'], 'ref'), ['x/refunds/']);
  });
  it('row label and value', () => {
    const row = t.TARGET_SOURCES.find((s) => s.trigger === '/');
    assert.equal(row.label('src/'), '/src/');
    assert.equal(row.value('src/'), 'src/');
  });
});

describe('S6-02b own: tokens and texts', () => {
  it('repoNamesInText follows the server rule', () => {
    assert.deepEqual(t.repoNamesInText('REPO:Pay. and repo:pay and repo:b.c myrepo:x 2repo:y repo: z'), ['pay', 'b.c']);
  });
  it('colours known repos blue and unknown red; plain cases stay plain', () => {
    const segs = t.tokenizeQuestionTargets('repo:payments repo:nope myrepo:x repo: x /src/a', {
      repos: ['payments'],
    });
    const coloured = segs.filter((s) => s.color);
    assert.deepEqual(coloured.map((s) => [s.text, s.color, s.kind, s.repo]), [
      ['repo:payments', 'blue', 'github', 'payments'],
      ['repo:nope', 'red', 'github', 'nope'],
    ]);
    assert.equal(segs.map((s) => s.text).join(''), 'repo:payments repo:nope myrepo:x repo: x /src/a');
  });
  it('texts', () => {
    assert.equal(
      t.TARGET_PICKER_HINT,
      'Pick a Slack channel with #, a Jira project with @, a repository with repo: or a person with +.',
    );
    assert.equal(t.EMPTY_FOLDERS_MESSAGE, 'No folders found.');
    assert.equal(
      t.EMPTY_REPOS_MESSAGE,
      'No repositories you can ask about. Use Connect GitHub on your profile first.',
    );
  });
});
