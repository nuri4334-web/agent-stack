const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { buildProblem, portInUse, preflight } = require('../lib/checks');
const { readCommit } = require('../lib/commit');
const { createLog } = require('../lib/log');
const { restoreBounds, readState, writeState, DEFAULT } = require('../lib/window-state');

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agentstack test ğüş-'));
const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test('the commit is read from .git without the git program', () => {
  const root = temp();
  assert.equal(readCommit(root), null);
  put(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  put(path.join(root, '.git', 'packed-refs'), `# pack-refs\n${A} refs/heads/main\n`);
  assert.equal(readCommit(root), A);
  put(path.join(root, '.git', 'refs', 'heads', 'main'), `${B}\n`);
  assert.equal(readCommit(root), B);
  const tree = temp();
  put(path.join(tree, '.git'), `gitdir: ${path.join(root, '.git', 'worktrees', 'w')}\n`);
  put(path.join(root, '.git', 'worktrees', 'w', 'HEAD'), 'ref: refs/heads/main\n');
  put(path.join(root, '.git', 'worktrees', 'w', 'commondir'), '../..\n');
  assert.equal(readCommit(tree), B);
});

test('a missing or old build is noticed; without git the age is not checked', () => {
  const root = temp();
  assert.equal(buildProblem(root), 'build');
  put(path.join(root, 'web', 'dist', 'index.html'), 'x');
  assert.equal(buildProblem(root), null);
  put(path.join(root, '.git', 'HEAD'), A);
  assert.equal(buildProblem(root), 'outdated');
  put(path.join(root, 'web', 'dist', 'build-commit.txt'), `${B}\n`);
  assert.equal(buildProblem(root), 'outdated');
  put(path.join(root, 'web', 'dist', 'build-commit.txt'), `${A}\n`);
  assert.equal(buildProblem(root), null);
});

test('preflight names the first thing that is missing, then the busy port', async () => {
  const root = temp();
  const other = net.createServer();
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  const { port } = other.address();
  const run = () => preflight({ root, port, env: { AGENTSTACK_PYTHON: path.join(root, 'python') } });
  assert.equal(await run(), 'python');
  put(path.join(root, 'python'), '');
  assert.equal(await run(), 'env');
  put(path.join(root, '.env'), '');
  assert.equal(await run(), 'build');
  put(path.join(root, 'web', 'dist', 'index.html'), 'x');
  assert.equal(await run(), 'port');
  await new Promise((resolve) => other.close(resolve));
  assert.equal(await portInUse(port), false);
  assert.equal(await run(), null);
});

test('the log is rotated and keeps one older file', () => {
  const file = path.join(temp(), 'logs', 'server.log');
  const log = createLog(file, 10);
  for (const text of ['11111111', '22222222', '33333333']) log.write(Buffer.from(text));
  assert.equal(fs.readFileSync(file, 'utf-8'), '33333333');
  assert.equal(fs.readFileSync(`${file}.1`, 'utf-8'), '22222222');
});

test('window bounds come back only when they are still on a screen', () => {
  const areas = [{ x: 0, y: 0, width: 1920, height: 1040 }];
  const saved = { x: 100, y: 50, width: 800, height: 600 };
  assert.deepEqual(restoreBounds(saved, areas), saved);
  assert.deepEqual(restoreBounds({ ...saved, x: 5000 }, areas), { width: 800, height: 600 });
  assert.deepEqual(restoreBounds({ ...saved, width: 10, height: 10 }, areas), { x: 100, y: 50, width: 360, height: 560 });
  assert.deepEqual(restoreBounds(undefined, areas), DEFAULT);
  const file = path.join(temp(), 'window.json');
  writeState(file, { bounds: saved });
  writeState(file, { trayHintShown: true });
  assert.deepEqual(readState(file), { bounds: saved, trayHintShown: true });
});
