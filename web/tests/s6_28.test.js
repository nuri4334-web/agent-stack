// S6-28 tests (K7): the GitHub tab file view and the change proposal (approval card -> pull request).
// Parts: browse.js helpers (the changed block is checked by applying it to the file), api.js, GitHubTab and GitHubFile with a
// fake server, source scan. All data is synthetic. Nothing goes to a real server: fetch is replaced in every test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';
import { createComponentHarness } from './s6_07_chat_harness.js';

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const h = React.createElement;
const NOOP = () => {};

const cache = new Map();
async function load(rel) {
  if (!cache.has(rel)) cache.set(rel, (await runnerImport(`./src/${rel}`)).module);
  return cache.get(rel);
}

function source(rel) {
  return fs.readFileSync(path.join(SRC_DIR, rel), 'utf8');
}

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).map((l) => l.replace(/(^|[^:\\])\/\/.*$/, '$1')).join('\n');
}

function textOf(markup) {
  return markup.replace(/<[^>]*>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

// --- fake fetch ------------------------------------------------------------------------------------------------------
const cleanups = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

function respond(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name] ?? null },
    async json() {
      return JSON.parse(JSON.stringify(body));
    },
  };
}

function installFetch(handler) {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url), 'http://localhost:8000');
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    const entry = { method: (options.method || 'GET').toUpperCase(), pathname: parsed.pathname, search: parsed.searchParams, body, options };
    requests.push(entry);
    return (await handler(entry)) || respond(404, { error: { code: 'NOT_FOUND', message: 'There is no such repository.' } });
  };
  cleanups.push(() => {
    globalThis.fetch = original;
  });
  return requests;
}

async function settle(harness, rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    for (let t = 0; t < 40; t += 1) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    harness.rerender();
  }
}

function html(harness) {
  const tree = harness.rerender();
  return renderToStaticMarkup(Array.isArray(tree) ? h(React.Fragment, null, ...tree) : tree);
}

const byId = (harness, id) => harness.findAll((n) => n.props && n.props['data-testid'] === id);

async function click(harness, id) {
  const root = byId(harness, id)[0];
  assert.ok(root, `no ${id}`);
  const target = typeof root.props.onClick === 'function' ? root : harness.findAll((n) => typeof n.props?.onClick === 'function', root)[0];
  await target.props.onClick({ preventDefault() {}, stopPropagation() {} });
  await settle(harness);
}

async function type(harness, id, value) {
  byId(harness, id)[0].props.onChange({ target: { value }, currentTarget: { value } });
  await settle(harness);
}

// --- data ------------------------------------------------------------------------------------------------------------
const MAP = {
  repo: 'payments',
  map_status: 'ready',
  map_updated_at: '2026-12-17T08:30:00+00:00',
  lines: [
    { path: '', line: 'Payments service: charges and refunds.' },
    { path: 'src/', line: 'Application code.' },
    { path: 'src/refunds/', line: 'Refund handling.' },
    { path: 'src/refunds/service.py', line: 'Refund maths.' },
    { path: 'src/trap.py', line: '(withheld by the security check)' },
    { path: 'src/redacted.py', line: 'Settings.' },
  ],
};
const SERVICE_LINES = ['def refund_ratio(refund, total):', '    # the ratio of the refund', '    return total / refund', '', '', 'def charge(amount):', '    return amount'];
const FILE = { repo: 'payments', path: 'src/refunds/service.py', status: 'ok', lines: SERVICE_LINES, can_edit: true, edit_note: null };
const CARD = {
  id: 'b'.repeat(32), kind: 'github_pr', origin: 'command', status: 'pending', created_at: '2026-12-17T10:00:00+00:00',
  expires_at: '2099-12-31T23:59:59+00:00', title: 'Open this pull request?',
  fields: [{ label: 'Repository', value: 'acme-test/payments' }, { label: 'File', value: 'src/refunds/service.py' }],
  diff: { path: 'src/refunds/service.py', old: '    return total / refund', new: '    return total / refund if refund else 0' },
  warnings: [], can_approve: true,
};

function routes(over = {}) {
  return (entry) => {
    if (entry.pathname === '/api/github/repos') return respond(200, { repos: [{ name: 'payments' }] });
    if (entry.pathname === '/api/github/repos/payments/map') return respond(200, MAP);
    if (entry.pathname === '/api/github/repos/payments/file') {
      if (over.file) return over.file(entry);
      const file = (over.files || {})[entry.search.get('path')] || (entry.search.get('path') === FILE.path ? FILE : null);
      return file ? respond(200, file) : respond(404, { error: { code: 'NOT_FOUND', message: 'There is no such repository.' } });
    }
    if (entry.pathname === '/api/github/repos/payments/edit') {
      return over.edit ? over.edit(entry) : respond(200, { request_id: 'x', status: 'action_proposed', answer: 'Please check.', action: CARD });
    }
    if (/^\/api\/actions\/[0-9a-f]{32}\/approve$/.test(entry.pathname)) {
      return over.approve ? over.approve(entry) : respond(200, { action: { ...CARD, status: 'done', can_approve: false, result: { ref: 'PR #12', url: 'https://github.com/acme-test/payments/pull/12' } } });
    }
    if (/^\/api\/actions\/[0-9a-f]{32}\/cancel$/.test(entry.pathname)) return respond(204, null);
    return null;
  };
}

async function mount(over = {}, props = {}) {
  const { default: GitHubTab } = await load('pages/GitHubTab.jsx');
  const requests = installFetch(routes(over));
  const calls = { lost: 0 };
  const harness = createComponentHarness(GitHubTab, { target: 'payments', onSelectTarget: NOOP, onSessionLost: () => { calls.lost += 1; }, ...props });
  harness.rerender();
  await settle(harness);
  return { harness, requests, calls };
}

async function openFile(over, filePath = FILE.path) {
  const world = await mount(over);
  await click(world.harness, `github-open-${filePath}`);
  return world;
}

// --- helpers ---------------------------------------------------------------------------------------------------------
describe('S6-28 changedBlock', () => {
  it('a changed line that occurs once is the whole block', async () => {
    const { changedBlock } = await load('browse.js');
    const after = [...SERVICE_LINES];
    after[2] = '    return total / refund if refund else 0';
    const block = changedBlock(SERVICE_LINES, after);
    assert.deepEqual([block.old, block.new, block.firstLine, block.lastLine], ['    return total / refund', '    return total / refund if refund else 0', 3, 3]);
  });

  it('a line that is not unique is widened with its neighbours until it is', async () => {
    const { changedBlock } = await load('browse.js');
    const before = ['x = 1', 'y = 2', 'x = 1', 'z = 3'];
    const block = changedBlock(before, ['x = 1', 'y = 2', 'x = 9', 'z = 3']);
    assert.ok(block.old.includes('\n') && block.old.includes('x = 1'));
    assert.equal(before.join('\n').split(block.old).length, 2, 'the old block occurs once');
  });

  it('a pure insertion and a pure deletion keep a neighbouring line so that old and new are both not empty', async () => {
    const { changedBlock } = await load('browse.js');
    const inserted = changedBlock(['a', 'b', 'c'], ['a', 'b', 'new', 'c']);
    assert.ok(inserted.old.length > 0 && inserted.new.length > 0 && inserted.new.includes('new'));
    const deleted = changedBlock(['a', 'b', 'c'], ['a', 'c']);
    assert.ok(deleted.old.includes('b') && deleted.new.length > 0 && !deleted.new.includes('b'));
    const first = changedBlock(['a', 'b'], ['new', 'a', 'b']);
    assert.ok(first.old.length > 0 && first.new.includes('new'));
  });

  it('applying the block to the file gives exactly the new text (many random changes)', async () => {
    const { changedBlock, countOccurrences } = await load('browse.js');
    let seed = 12345;
    const random = (n) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const alphabet = ['a', 'b', 'c', 'ab', '', 'a b'];
    let checked = 0;
    for (let round = 0; round < 800; round += 1) {
      const before = Array.from({ length: random(8) + 1 }, () => alphabet[random(alphabet.length)]);
      const after = [...before];
      for (let edits = random(3); edits >= 0; edits -= 1) {
        const at = random(after.length + 1);
        const kind = random(3);
        if (kind === 0) after.splice(at, 0, alphabet[random(alphabet.length)]);
        else if (kind === 1 && after.length > 1) after.splice(Math.min(at, after.length - 1), 1);
        else if (after.length > 0) after[Math.min(at, after.length - 1)] = alphabet[random(alphabet.length)];
      }
      const block = changedBlock(before, after);
      if (block.error) continue;
      checked += 1;
      const text = before.join('\n');
      assert.equal(countOccurrences(text, block.old), 1);
      assert.equal(text.replace(block.old, () => block.new), after.join('\n'));
    }
    assert.ok(checked > 400, `only ${checked} changes were checked`);
  });

  it('reports no change, an empty file and deleting everything; a long block is not limited', async () => {
    const { changedBlock } = await load('browse.js');
    assert.equal(changedBlock(['a'], ['a']).error, 'same');
    assert.equal(changedBlock([], ['a']).error, 'empty');
    assert.equal(changedBlock(['a', 'b'], ['']).error === undefined, true);
    assert.equal(changedBlock(['a', 'b'], []).error, 'ambiguous');
    const big = Array.from({ length: 60 }, (_, i) => `line ${i}`);
    const block = changedBlock(big, big.map((line) => `${line}!`));
    assert.equal(block.error, undefined);
    assert.equal(block.old.split('\n').length, 60);
  });

  it('a block that touches a masked line is found', async () => {
    const { changedBlock, blockTouchesRedacted } = await load('browse.js');
    const before = ['a', 'key = [REDACTED]', 'b'];
    assert.equal(blockTouchesRedacted(changedBlock(before, ['a', 'key = 1', 'b'])), true);
    assert.equal(blockTouchesRedacted(changedBlock(before, ['a', 'key = [REDACTED]', 'c'])), false);
    assert.equal(blockTouchesRedacted({}), false);
  });

  it('the refusal texts are fixed sentences and an unknown code falls back to the general one', async () => {
    const { editRefusalText, GITHUB_FILE_TEXTS: T } = await load('browse.js');
    assert.equal(T.redactedLines, 'Lines with hidden secrets cannot be changed here.');
    assert.equal(editRefusalText('NOT_EDITABLE'), 'This file cannot be changed from Agent Stack.');
    assert.equal(editRefusalText('NO_WRITE_PERMISSION'), T.refused.NO_WRITE_PERMISSION);
    assert.equal(editRefusalText('whatever <b>x</b>'), T.refused.NOT_EDITABLE);
    assert.equal(editRefusalText(undefined), T.refused.NOT_EDITABLE);
  });

  it('numberedLines gives stable numbers and plain strings', async () => {
    const { numberedLines } = await load('browse.js');
    assert.deepEqual(numberedLines(['a', '']), [{ no: 1, text: 'a' }, { no: 2, text: '' }]);
    assert.deepEqual(numberedLines(undefined), []);
  });
});

describe('S6-28 api', () => {
  it('getGithubFile encodes the path and keeps only the fixed fields', async () => {
    const { getGithubFile, ApiError } = await load('api.js');
    const requests = installFetch(() => respond(200, { ...FILE, extra: 'x', blob_sha: 'y' }));
    const file = await getGithubFile('payments', 'src/a b#c.py');
    assert.equal(requests[0].pathname, '/api/github/repos/payments/file');
    assert.equal(requests[0].search.get('path'), 'src/a b#c.py');
    assert.equal(requests[0].options.credentials, 'include');
    assert.deepEqual(Object.keys(file).sort(), ['can_edit', 'edit_note', 'lines', 'path', 'repo', 'status']);
    cleanups.pop()();
    installFetch(() => respond(200, { ...FILE, status: 'withheld', lines: ['secret text'], can_edit: true, edit_note: 'x' }));
    const withheld = await getGithubFile('payments', 'a');
    assert.deepEqual([withheld.status, withheld.lines, withheld.can_edit], ['withheld', [], false]);
    cleanups.pop()();
    installFetch(() => respond(404, { error: { code: 'NOT_FOUND', message: 'x' } }));
    await assert.rejects(() => getGithubFile('payments', 'a'), (e) => e instanceof ApiError && e.status === 404);
  });

  it('proposeGithubEdit posts exactly path, old and new and returns only the status and the card', async () => {
    const { proposeGithubEdit, ApiError } = await load('api.js');
    const requests = installFetch(() => respond(200, { request_id: 'r', status: 'action_proposed', answer: 'x', action: CARD, security: {} }));
    const answer = await proposeGithubEdit('payments', { path: 'a.py', old: 'o', new: 'n' });
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].pathname, '/api/github/repos/payments/edit');
    assert.deepEqual(requests[0].body, { path: 'a.py', old: 'o', new: 'n' });
    assert.equal(requests[0].options.credentials, 'include');
    assert.deepEqual(Object.keys(answer).sort(), ['action', 'status']);
    cleanups.pop()();
    installFetch(() => respond(422, { error: { code: 'RISKY_CHANGE', message: 'm' } }));
    await assert.rejects(() => proposeGithubEdit('payments', { path: 'a', old: 'o', new: 'n' }), (e) => e instanceof ApiError && e.status === 422 && e.code === 'RISKY_CHANGE');
    cleanups.pop()();
    installFetch(() => respond(429, { error: { code: 'TOO_MANY_REQUESTS', message: 'm' } }, { 'Retry-After': '90' }));
    await assert.rejects(() => proposeGithubEdit('payments', { path: 'a', old: 'o', new: 'n' }), (e) => e.status === 429 && e.retryAfterSeconds === 90);
  });
});

// --- the screen ------------------------------------------------------------------------------------------------------
describe('S6-28 file view', () => {
  it('a file row of the map opens the file with line numbers; folders are not buttons', async () => {
    const { harness, requests } = await mount();
    const map = html(harness);
    assert.ok(map.includes('data-testid="github-open-src/refunds/service.py"'));
    assert.ok(!map.includes('github-open-src/refunds/"') && !map.includes('github-open-src/"'));
    assert.equal(requests.filter((r) => r.pathname.endsWith('/file')).length, 0, 'no file is read before a click');
    await click(harness, 'github-open-src/refunds/service.py');
    const out = html(harness);
    assert.deepEqual(
      requests.filter((r) => r.pathname.endsWith('/file')).map((r) => [r.method, r.search.get('path')]),
      [['GET', 'src/refunds/service.py']],
    );
    assert.ok(out.includes('data-testid="github-file"') && !out.includes('data-testid="github-map"'));
    assert.ok(textOf(out).includes('Back to map'));
    assert.ok(out.includes('data-testid="github-file-path"') && textOf(out).includes('src/refunds/service.py'));
    const lines = byId(harness, 'github-file-lines')[0];
    assert.ok(lines && lines.type === 'pre');
    for (let no = 1; no <= SERVICE_LINES.length; no += 1) assert.ok(out.includes(`data-testid="github-file-line-${no}"`), `line ${no}`);
    assert.ok(textOf(out).includes('return total / refund'));
  });

  it('Back to map shows the map again', async () => {
    const { harness } = await openFile();
    await click(harness, 'github-file-back');
    const out = html(harness);
    assert.ok(out.includes('data-testid="github-map"') && !out.includes('data-testid="github-file"'));
  });

  it('a withheld file shows the fixed text and no content; a skipped file shows the short reason', async () => {
    const files = {
      'src/trap.py': { ...FILE, path: 'src/trap.py', status: 'withheld', lines: [], can_edit: false, edit_note: 'This file is not shown because of the security check.' },
      'src/redacted.py': { ...FILE, path: 'src/redacted.py', status: 'skipped', lines: [], can_edit: false, edit_note: 'This file is not shown because it is not a text file.' },
    };
    const trap = await openFile({ files }, 'src/trap.py');
    const out = html(trap.harness);
    assert.ok(textOf(out).includes('(withheld by the security check)'));
    assert.ok(!out.includes('github-file-lines') && !out.includes('github-file-edit"'));
    cleanups.pop()();
    const skipped = await openFile({ files }, 'src/redacted.py');
    const out2 = html(skipped.harness);
    assert.ok(textOf(out2).includes('This file is not shown because it is not a text file.'));
    assert.ok(!out2.includes('github-file-lines') && !out2.includes('github-file-edit"'));
  });

  it('text with HTML, a link or an image stays plain text', async () => {
    const evil = ['<b>bold</b> <img src=x onerror=alert(1)>', 'see https://example.invalid/x [md](https://example.invalid)', '<script>alert(1)</script>'];
    const { harness } = await openFile({ files: { [FILE.path]: { ...FILE, lines: evil } } });
    const out = html(harness);
    assert.ok(!out.includes('<b>bold') && !out.includes('<img') && !out.includes('<a ') && !out.includes('<script'));
    assert.ok(textOf(out).includes('<b>bold</b>') && textOf(out).includes('https://example.invalid/x'));
  });

  it('Edit is shown only when can_edit; otherwise the note is shown', async () => {
    const readOnly = { ...FILE, can_edit: false, edit_note: 'You need write access on this repository to change files.' };
    const a = await openFile({ files: { [FILE.path]: readOnly } });
    const out = html(a.harness);
    assert.ok(!out.includes('data-testid="github-file-edit"'));
    assert.ok(textOf(out).includes('You need write access on this repository to change files.'));
    cleanups.pop()();
    const b = await openFile();
    assert.ok(html(b.harness).includes('data-testid="github-file-edit"'));
  });

  it('a 404 shows "This is not available."', async () => {
    const { harness } = await openFile({ files: {} }, 'src/redacted.py');
    assert.ok(textOf(html(harness)).includes('This is not available.'));
    assert.ok(!html(harness).includes('github-file-lines'));
  });

  it('a server error offers a retry that reads the file again', async () => {
    let fail = true;
    const { harness, requests } = await openFile({
      file: () => (fail ? respond(500, { error: { code: 'SERVER_ERROR', message: 'x' } }) : respond(200, FILE)),
    });
    assert.ok(textOf(html(harness)).includes('Could not load. Try again.'));
    fail = false;
    await click(harness, 'github-file-retry');
    assert.ok(html(harness).includes('github-file-lines'));
    assert.equal(requests.filter((r) => r.pathname.endsWith('/file')).length, 2);
  });

  it('a 401 on the file calls onSessionLost', async () => {
    const { calls } = await openFile({ file: () => respond(401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }) });
    assert.equal(calls.lost, 1);
  });
});

describe('S6-28 change proposal', () => {
  const EDITED = SERVICE_LINES.map((line, i) => (i === 2 ? '    return total / refund if refund else 0' : line)).join('\n');

  async function startEdit(over) {
    const world = await openFile(over);
    await click(world.harness, 'github-file-edit');
    return world;
  }

  it('Edit turns the content into an editable box with the file text; Cancel goes back', async () => {
    const { harness } = await startEdit();
    const editor = byId(harness, 'github-file-editor')[0];
    assert.equal(editor.type, 'textarea');
    assert.equal(editor.props.value, SERVICE_LINES.join('\n'));
    assert.ok(!html(harness).includes('github-file-lines'));
    await click(harness, 'github-file-cancel-edit');
    assert.ok(html(harness).includes('github-file-lines') && !html(harness).includes('github-file-editor"'));
  });

  it('Propose change sends the changed block only, then shows the existing approval card', async () => {
    const { harness, requests } = await startEdit();
    await type(harness, 'github-file-editor', EDITED);
    await click(harness, 'github-file-propose');
    const post = requests.find((r) => r.method === 'POST');
    assert.equal(post.pathname, '/api/github/repos/payments/edit');
    assert.deepEqual(post.body, { path: 'src/refunds/service.py', old: '    return total / refund', new: '    return total / refund if refund else 0' });
    const out = html(harness);
    assert.ok(out.includes('data-testid="action-card"') && out.includes('data-action-kind="github_pr"'));
    assert.ok(textOf(out).includes('Open this pull request?') && textOf(out).includes('acme-test/payments'));
    assert.ok(out.includes('data-testid="action-diff"'));
    assert.ok(!out.includes('github-file-editor"'), 'the editor closes when the card is shown');
  });

  it('Yes calls the existing approve endpoint and shows the pull request link', async () => {
    const { harness, requests } = await startEdit();
    await type(harness, 'github-file-editor', EDITED);
    await click(harness, 'github-file-propose');
    await click(harness, 'action-approve-btn');
    const approve = requests.filter((r) => r.pathname === `/api/actions/${CARD.id}/approve`);
    assert.equal(approve.length, 1);
    assert.equal(approve[0].method, 'POST');
    assert.equal(approve[0].options.body, undefined);
    const out = html(harness);
    assert.ok(textOf(out).includes('PR #12 opened'));
    assert.ok(/<a [^>]*href="https:\/\/github\.com\/acme-test\/payments\/pull\/12"[^>]*rel="noopener noreferrer"/.test(out));
    assert.deepEqual(requests.filter((r) => r.method !== 'GET').map((r) => r.pathname), ['/api/github/repos/payments/edit', `/api/actions/${CARD.id}/approve`]);
  });

  it('a change without a difference sends nothing', async () => {
    const { harness, requests } = await startEdit();
    await click(harness, 'github-file-propose');
    assert.equal(requests.filter((r) => r.method === 'POST').length, 0);
    assert.ok(textOf(html(harness)).includes('There is no change to propose.'));
  });

  it('a change that touches a masked line is warned about and not sent', async () => {
    const lines = ['api_key = [REDACTED]', "name = 'shop'", 'mode = live'];
    const files = { 'src/redacted.py': { ...FILE, path: 'src/redacted.py', lines } };
    const world = await openFile({ files }, 'src/redacted.py');
    await click(world.harness, 'github-file-edit');
    await type(world.harness, 'github-file-editor', ['api_key = 1', "name = 'shop'", 'mode = live'].join('\n'));
    await click(world.harness, 'github-file-propose');
    assert.equal(world.requests.filter((r) => r.method === 'POST').length, 0);
    assert.ok(textOf(html(world.harness)).includes('Lines with hidden secrets cannot be changed here.'));
    await type(world.harness, 'github-file-editor', ['api_key = [REDACTED]', "name = 'shop'", 'mode = test'].join('\n'));
    await click(world.harness, 'github-file-propose');
    const post = world.requests.find((r) => r.method === 'POST');
    assert.ok(post, 'a change next to a masked line is sent');
    assert.ok(!post.body.old.includes('[REDACTED]'));
  });

  it('a block over 40 lines is sent as it is (no client-side line limit)', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `line ${i}`);
    const world = await openFile({ files: { [FILE.path]: { ...FILE, lines } } });
    await click(world.harness, 'github-file-edit');
    await type(world.harness, 'github-file-editor', lines.map((l) => `${l}!`).join('\n'));
    await click(world.harness, 'github-file-propose');
    const post = world.requests.find((r) => r.method === 'POST');
    assert.ok(post && post.body.old.split('\n').length === 60);
    assert.ok(!textOf(html(world.harness)).includes('at most 40 lines'));
  });

  for (const [status, code, text] of [
    [422, 'RISKY_CHANGE', 'This file or change cannot be changed from Agent Stack.'],
    [422, 'NO_WRITE_PERMISSION', 'You need write access on this repository to change files.'],
    [422, 'PATCH_NOT_APPLICABLE', 'This change cannot be applied to the file.'],
    [422, 'NOT_EDITABLE', 'This file cannot be changed from Agent Stack.'],
    [429, 'TOO_MANY_REQUESTS', 'Too many proposals. Try again later.'],
    [404, 'NOT_FOUND', 'This is not available.'],
    [500, 'SERVER_ERROR', 'Could not load. Try again.'],
  ]) {
    it(`a ${status} ${code} answer shows a fixed sentence and no card`, async () => {
      const { harness } = await startEdit({ edit: () => respond(status, { error: { code, message: 'text from the server <b>x</b>' } }) });
      await type(harness, 'github-file-editor', EDITED);
      await click(harness, 'github-file-propose');
      const out = html(harness);
      assert.ok(textOf(out).includes(text), text);
      assert.ok(!out.includes('<b>x</b>') && !out.includes('data-testid="action-card"'));
      assert.ok(out.includes('github-file-editor"'), 'the box stays so the person can change the text');
    });
  }

  it('a card that cannot be approved (a secret in the text) shows the warning and no Yes button', async () => {
    const warn = { ...CARD, id: null, can_approve: false, warnings: ['SECRET_IN_ACTION'], diff: null };
    const { harness } = await startEdit({ edit: () => respond(200, { request_id: 'x', status: 'action_proposed', answer: 'x', action: warn }) });
    await type(harness, 'github-file-editor', EDITED);
    await click(harness, 'github-file-propose');
    const out = html(harness);
    assert.ok(out.includes('data-warning-code="SECRET_IN_ACTION"') && !out.includes('action-approve-btn'));
  });

  it('a 401 on the proposal calls onSessionLost', async () => {
    const { harness, calls } = await startEdit({ edit: () => respond(401, { error: { code: 'UNAUTHENTICATED', message: 'x' } }) });
    await type(harness, 'github-file-editor', EDITED);
    await click(harness, 'github-file-propose');
    assert.equal(calls.lost, 1);
  });

  it('a second click while a proposal is on its way sends only one request', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { harness, requests } = await startEdit({ edit: async () => { await gate; return respond(200, { status: 'action_proposed', action: CARD }); } });
    await type(harness, 'github-file-editor', EDITED);
    const button = byId(harness, 'github-file-propose')[0];
    button.props.onClick();
    harness.rerender();
    byId(harness, 'github-file-propose')[0].props.onClick();
    release();
    await settle(harness);
    assert.equal(requests.filter((r) => r.method === 'POST').length, 1);
  });
});

// --- phone, source scan and style ------------------------------------------------------------------------------------
describe('S6-28 phone view and source scan', () => {
  it('the phone view keeps the repository select and gives the file view its own small-screen rules', async () => {
    const { harness } = await mount();
    assert.ok(html(harness).includes('data-testid="github-repo-select"'));
    const css = source('index.css');
    const block = css.slice(css.indexOf('S6-28: GitHub tab file view'));
    assert.ok(block.includes('@media (max-width: 640px)') && block.includes('.github-file-code') && block.includes('overflow-x: auto'));
    assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(block), 'theme variables only');
  });

  it('the editor box rules beat textarea.browse-input and keep the box tall (desktop and phone)', () => {
    const css = source('index.css');
    const block = css.slice(css.indexOf('S6-28: GitHub tab file view'));
    const rules = [...block.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
    const editors = rules.filter((r) => /(^|\s)(textarea\.browse-input\.github-file-editor|\.github-file-editor)\s*$/.test(r.selector) && r.body.includes('min-height'));
    assert.equal(editors.length, 2, 'a desktop rule and a phone rule');
    for (const rule of editors) assert.ok(rule.selector.endsWith('textarea.browse-input.github-file-editor'), rule.selector);
    assert.ok(editors[0].body.includes('min-height: max(320px, 60vh)'));
    assert.ok(editors[1].body.includes('min-height: max(240px, 50vh)'));
    assert.ok(editors[0].body.includes('resize: vertical') && editors[0].body.includes('white-space: pre'));
    const base = css.match(/textarea\.browse-input\s*\{[^}]*min-height:\s*72px/);
    assert.ok(base, 'the base rule this guards against still exists');
  });

  it('the two files have no dangerouslySetInnerHTML, innerHTML, images, anchors or hard-coded colors', () => {
    for (const file of ['pages/GitHubTab.jsx', 'components/GitHubFile.jsx']) {
      const code = stripComments(source(file));
      assert.ok(!/dangerouslySetInnerHTML|innerHTML|<img|<a[\s>]|#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(code), file);
    }
  });

  it('the proposal is sent only by api.js proposeGithubEdit; the tab file does not write by itself', () => {
    const tab = stripComments(source('pages/GitHubTab.jsx'));
    assert.ok(!/method:\s*'(POST|PUT|PATCH|DELETE)'/i.test(tab) && !tab.includes('askQuestion'));
    const file = stripComments(source('components/GitHubFile.jsx'));
    assert.ok(!/fetch\(/.test(file) && file.includes('proposeGithubEdit') && file.includes('ActionCard'));
  });

  it('App.jsx stays small and unchanged in wiring (the file view is inside the tab)', () => {
    assert.ok(source('App.jsx').split(/\r?\n/).length < 200);
  });
});
