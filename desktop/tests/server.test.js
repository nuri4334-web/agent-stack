const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { serverCommand, startServer, READY_LINE } = require('../lib/server');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentstack-server-'));
fs.mkdirSync(path.join(root, 'server'));
const quiet = { write() {} };

const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

async function start(script, extra = {}) {
  const env = { ...process.env, AGENTSTACK_SERVER_CMD: JSON.stringify([process.execPath, '-e', script, '--']) };
  return startServer({ root, port: await freePort(), log: quiet, env, ...extra });
}

test('the command uses the project Python and the runner module', () => {
  assert.deepEqual(serverCommand('/p', 8000, {}, 'linux'),
    [path.join('/p', 'server', '.venv', 'bin', 'python'), '-m', 'app.desktop_run', '--port', '8000']);
  assert.ok(serverCommand('/p', 8000, {}, 'win32')[0].endsWith(path.join('Scripts', 'python.exe')));
});

const SERVE = `
const http = require('node:http');
http.createServer((q, r) => r.end()).listen(Number(process.argv.at(-1)), '127.0.0.1', () => console.log('${READY_LINE}'));
`;

test('ready comes from our child, and "stop" on its input ends it', async () => {
  const server = await start(`${SERVE}process.stdin.on('data', (d) => String(d).includes('stop') && process.exit(0));`);
  assert.equal(await server.ready, true);
  await server.stop();
  assert.equal(server.child.exitCode, 0);
});

test('a child that does not stop is killed', async () => {
  const server = await start(SERVE, { stopTimeoutMs: 300 });
  assert.equal(await server.ready, true);
  await server.stop();
  assert.equal(server.gone, true);
});

test('a child that ends or stays silent is not ready', async () => {
  const gone = await start('process.exit(3)');
  assert.equal(await gone.ready, false);
  const silent = await start('setInterval(() => {}, 1000)', { startTimeoutMs: 300, stopTimeoutMs: 300 });
  assert.equal(await silent.ready, false);
  await silent.stop();
});
