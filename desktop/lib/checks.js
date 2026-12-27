// What has to be there before the server is started. Each problem is the name of a status page text.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { readCommit } = require('./commit');

function pythonPath(root, env, platform) {
  if (env.AGENTSTACK_PYTHON) return env.AGENTSTACK_PYTHON;
  const parts = platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
  return path.join(root, 'server', '.venv', ...parts);
}

/** True when something already answers on the port of this computer (IPv4 or IPv6). */
function portInUse(port) {
  const answers = (host) =>
    new Promise((resolve) => {
      const socket = net.connect({ port, host });
      const done = (result) => {
        socket.destroy();
        resolve(result);
      };
      socket.setTimeout(1000, () => done(false));
      socket.once('connect', () => done(true));
      socket.once('error', () => done(false));
    });
  return Promise.all([answers('127.0.0.1'), answers('::1')]).then((results) => results.some(Boolean));
}

/** 'build', 'outdated' or null. Without a git folder the age of the build is not checked. */
function buildProblem(root) {
  const dist = path.join(root, 'web', 'dist');
  if (!fs.existsSync(path.join(dist, 'index.html'))) return 'build';
  const current = readCommit(root);
  if (!current) return null;
  let built = '';
  try {
    built = fs.readFileSync(path.join(dist, 'build-commit.txt'), 'utf-8').trim();
  } catch {
    // Built before the commit was recorded.
  }
  return built === current ? null : 'outdated';
}

/** The first problem as 'python', 'env', 'build', 'outdated' or 'port'; null when the server can be started. */
async function preflight({ root, port, env = process.env, platform = process.platform }) {
  if (!fs.existsSync(pythonPath(root, env, platform))) return 'python';
  if (!fs.existsSync(path.join(root, '.env'))) return 'env';
  return buildProblem(root) || ((await portInUse(port)) ? 'port' : null);
}

module.exports = { pythonPath, portInUse, buildProblem, preflight };
