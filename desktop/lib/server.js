// The server as a child process of the app. Its standard input is the leash: "stop" or a closed pipe ends it.
const { spawn, execFile } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const { pythonPath } = require('./checks');

const READY_LINE = 'AGENTSTACK_READY';
const START_TIMEOUT_MS = 180000; // loading the detector model takes a while
const STOP_TIMEOUT_MS = 12000; // the server ends itself after 10 s if a graceful stop hangs

/** The command and its arguments. AGENTSTACK_SERVER_CMD (a JSON list) replaces it in tests. */
function serverCommand(root, port, env = process.env, platform = process.platform) {
  const command = env.AGENTSTACK_SERVER_CMD
    ? JSON.parse(env.AGENTSTACK_SERVER_CMD)
    : [pythonPath(root, env, platform), '-m', 'app.desktop_run'];
  return [...command, '--port', String(port)];
}

function healthy(port) {
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 2000 }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

/**
 * Starts the server. `ready` resolves true when this child says it is listening and /health answers,
 * false when it ends or takes too long first. `exited` resolves when the child is gone.
 */
function startServer({ root, port, log, env = process.env, startTimeoutMs = START_TIMEOUT_MS,
  stopTimeoutMs = STOP_TIMEOUT_MS }) {
  const [file, ...args] = serverCommand(root, port, env);
  const child = spawn(file, args, {
    cwd: path.join(root, 'server'),
    env: {
      ...env,
      SERVE_WEB: 'true',
      PUBLIC_BASE_URL: `http://localhost:${port}`,
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdin.on('error', () => {}); // the child may be gone already

  let stopping = false;
  let gone = false;
  let report;
  const ready = new Promise((resolve) => {
    report = resolve;
  });
  const exited = new Promise((resolve) => {
    const done = () => {
      gone = true;
      report(false);
      resolve();
    };
    child.once('exit', done);
    child.once('error', (error) => {
      log.write(Buffer.from(`The server could not be started: ${error.code || error.name}\n`));
      done();
    });
  });

  let tail = '';
  child.stdout.on('data', (chunk) => {
    log.write(chunk);
    const lines = (tail + chunk.toString('utf-8')).split(/\r?\n/);
    tail = lines.pop();
    if (lines.includes(READY_LINE)) healthy(port).then(report);
  });
  child.stderr.on('data', (chunk) => log.write(chunk));
  const slow = setTimeout(() => report(false), startTimeoutMs);
  ready.then(() => clearTimeout(slow));

  function killTree() {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => child.kill());
    } else {
      child.kill('SIGKILL');
    }
  }

  function stop() {
    if (!stopping && !gone) {
      stopping = true;
      child.stdin.end('stop\n');
      const force = setTimeout(killTree, stopTimeoutMs);
      exited.then(() => clearTimeout(force));
    }
    return exited;
  }

  return { child, ready, exited, stop, get stopping() { return stopping; }, get gone() { return gone; } };
}

module.exports = { serverCommand, startServer, healthy, READY_LINE };
