// End-to-end run of the desktop app with fakes (see ../README.md). Linux: `xvfb-run -a node e2e/run.e2e.js`.
// Playwright comes from web/node_modules, Electron from desktop/node_modules.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const DESKTOP = path.resolve(__dirname, '..');
const REPO = path.resolve(DESKTOP, '..');
const { _electron } = require(path.join(REPO, 'web', 'node_modules', '@playwright', 'test'));
const { portInUse } = require('../lib/checks');

const PYTHON = process.env.E2E_PYTHON || path.join(REPO, 'server', '.venv', 'bin', 'python');
const PORT = Number(process.env.E2E_APP_PORT) || 18123;
const SHOTS = process.env.E2E_SHOTS || '';
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'agentstack-desktop-e2e-'));
const DATABASE = path.join(TEMP, 'e2e.db');
const PASSWORD = `e2e-${crypto.randomBytes(12).toString('hex')}-EXAMPLE`;
const ROOT = path.join(TEMP, 'project'); // a project folder with its own .env and a copy of the built screen

fs.mkdirSync(path.join(ROOT, 'server'), { recursive: true });
fs.mkdirSync(path.join(ROOT, 'web'));
fs.writeFileSync(path.join(ROOT, '.env'), '');
fs.cpSync(path.join(REPO, 'web', 'dist'), path.join(ROOT, 'web', 'dist'), { recursive: true });

const ENV = {
  ...process.env,
  AGENTSTACK_ROOT: ROOT,
  AGENTSTACK_PORT: String(PORT),
  AGENTSTACK_PYTHON: PYTHON,
  AGENTSTACK_SERVER_CMD: JSON.stringify([PYTHON, path.join(__dirname, 'fake_server.py')]),
  AGENTSTACK_USER_DATA: path.join(TEMP, 'user-data'),
  AGENTSTACK_TEST: '1',
  AGENTSTACK_POLL_MS: '600000', // the test asks for each round itself
  AI_PROVIDER: 'fake',
  DATABASE_PATH: DATABASE,
  E2E_TEST_LOGIN_CODE: PASSWORD,
  SESSION_COOKIE_SECURE: 'false',
};
// root in a container needs --no-sandbox; this is for the test command only.
const ARGS = [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), DESKTOP];
const ELECTRON = require(path.join(DESKTOP, 'node_modules', 'electron'));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, check, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(100);
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const launch = () => _electron.launch({ executablePath: ELECTRON, args: ARGS, env: ENV, timeout: 60000 });
const main = (app, fn, arg) => app.evaluate(fn, arg);
const visible = (app) => main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
const closeWindow = (app) => main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
const sent = (app) => main(app, () => globalThis.agentStack.sent.slice());
const poll = (app) => main(app, () => globalThis.agentStack.poll());

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function step(name, fn) {
  process.stdout.write(`- ${name} ... `);
  await fn();
  console.log('ok');
}

async function appPage(app) {
  const page = await app.firstWindow();
  await page.waitForURL(`http://localhost:${PORT}/**`, { timeout: 60000 });
  return page;
}

(async () => {
  let app = await launch();
  let page;
  const problems = [];

  await step('starting page, then the app from our own server', async () => {
    page = await app.firstWindow();
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
    await page.waitForSelector('#title');
    await shot(page, '1-starting');
    await page.waitForURL(`http://localhost:${PORT}/**`, { timeout: 60000 });
    await page.getByRole('button', { name: /sign in/i }).waitFor();
    await shot(page, '2-sign-in');
    assert.equal(await main(app, ({ Menu }) => Menu.getApplicationMenu()), null);
    const size = await main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getMinimumSize());
    assert.deepEqual(size, [360, 560]);
    assert.equal(await page.evaluate(() => typeof window.agentStack + typeof window.require), 'undefinedundefined');
  });

  await step('sign in and ask', async () => {
    await page.getByLabel(/username/i).fill('ali');
    await page.getByLabel(/password/i).first().fill(PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    const box = page.getByRole('textbox', { name: 'Your question', exact: true });
    await box.waitFor();
    await box.fill('#dev what was decided?');
    const answer = page.waitForResponse((r) => r.url().endsWith('/api/ask'));
    await box.press('Enter');
    assert.equal((await answer).status(), 200);
    await sleep(500);
    await shot(page, '3-window');
    for (const name of ['Slack', 'Jira', 'GitHub', 'Chat']) {
      await page.getByRole('button', { name, exact: true }).or(page.getByRole('link', { name, exact: true })).first().click();
      await sleep(400);
    }
  });

  await step('narrowest window', async () => {
    await main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(360, 560));
    await sleep(500);
    await shot(page, '4-window-small');
    await main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1000, 700));
  });

  await step('other addresses stay out of the window; the clipboard still works', async () => {
    await main(app, ({ shell }) => {
      globalThis.opened = [];
      shell.openExternal = async (url) => globalThis.opened.push(url);
    });
    await page.evaluate(() => {
      window.open('https://example.com/new-window');
      window.open('file:///etc/passwd');
      window.location.href = 'https://github.com/EXAMPLE/pull/1';
    });
    await until('the links went to the browser', async () => (await main(app, () => globalThis.opened.length)) === 2);
    assert.equal(new URL(page.url()).host, `localhost:${PORT}`);
    assert.equal(app.windows().length, 1);
    // With a user gesture, as after a click on a "Copy" button.
    const inPage = (code) =>
      main(app, ({ BrowserWindow }, js) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(js, true), code);
    assert.equal(await inPage("navigator.clipboard.writeText('copy me').then(() => 'ok', (e) => e.name)"), 'ok');
    assert.notEqual(await inPage("navigator.clipboard.readText().then(() => 'ok', (e) => e.name)"), 'ok');
    await page.reload(); // Playwright still waits for the navigations that were refused
  });

  await step('X hides to the tray, the server keeps answering, one hint', async () => {
    await poll(app); // the first look: what already waits
    await closeWindow(app);
    await until('hidden', async () => !(await visible(app)));
    assert.equal(await portInUse(PORT), true);
    const hints = (await sent(app)).filter((t) => t.startsWith('Agent Stack is still running.'));
    assert.equal(hints.length, 1);
    await main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
    await closeWindow(app);
    assert.equal((await sent(app)).filter((t) => t.startsWith('Agent Stack is still running.')).length, 1);
  });

  await step('a new task is notified while hidden, with fixed words only', async () => {
    await poll(app);
    const before = (await sent(app)).length;
    const key = execFileSync(PYTHON, ['-c', `
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
person = db.execute("SELECT id FROM people WHERE username = 'ali'").fetchone()[0]
key = db.execute("SELECT item_key FROM jira_items WHERE kind = 'issue' AND project_id = '10001' ORDER BY id").fetchone()[0]
db.execute("INSERT INTO assistant_notifications (person_id, kind, source, ref, created_at) VALUES (?, 'task_assigned', 'jira', ?, '2026-12-01T10:00:00+00:00')", (person, key))
db.commit()
print(key)
`, DATABASE]).toString().trim();
    await poll(app);
    await poll(app);
    assert.deepEqual((await sent(app)).slice(before), [`You have a new task: ${key}`]);
  });

  await step('a second start shows the window of the first one', async () => {
    assert.equal(await visible(app), false);
    const second = spawn(ELECTRON, ARGS, { env: ENV, stdio: 'ignore' });
    await new Promise((resolve) => second.once('exit', resolve));
    await until('shown again', () => visible(app));
  });

  await step('signing out while hidden is told once', async () => {
    await closeWindow(app);
    const before = (await sent(app)).length;
    await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST' }));
    await poll(app);
    await poll(app);
    assert.deepEqual((await sent(app)).slice(before), ['You were signed out. Open Agent Stack and sign in again.']);
  });

  await step('the server stopping by itself is shown, and Try again brings it back', async () => {
    await main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
    process.kill(await main(app, () => globalThis.agentStack.serverPid()), 'SIGKILL');
    await page.getByText('The server stopped').waitFor();
    await shot(page, '5-server-stopped');
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.waitForURL(`http://localhost:${PORT}/**`, { timeout: 60000 });
  });

  await step('Exit stops the server and frees the port', async () => {
    const pid = await main(app, () => globalThis.agentStack.serverPid());
    const closed = app.waitForEvent('close');
    await main(app, ({ app: electronApp }) => electronApp.quit()).catch(() => {});
    await closed;
    await until('server gone', () => !alive(pid));
    assert.equal(await portInUse(PORT), false);
    const log = fs.readFileSync(path.join(ENV.AGENTSTACK_USER_DATA, 'logs', 'server.log'), 'utf-8');
    assert.match(log, /Application shutdown complete/);
    assert.equal(log.includes(PASSWORD), false);
  });

  await step('a killed window program leaves no server behind', async () => {
    app = await launch();
    await appPage(app);
    const pid = await main(app, () => globalThis.agentStack.serverPid());
    app.process().kill('SIGKILL');
    await until('server gone', () => !alive(pid));
    await until('port free', async () => !(await portInUse(PORT)));
  });

  await step('port already used: a clear page, and the other program is left alone', async () => {
    const other = http.createServer((_request, response) => response.end('{"status":"up"}'));
    await new Promise((resolve) => other.listen(PORT, '127.0.0.1', resolve));
    app = await launch();
    page = await app.firstWindow();
    await page.getByText('Agent Stack is probably already running').waitFor();
    await shot(page, '6-port-busy');
    await main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(360, 560));
    await sleep(300);
    await shot(page, '7-port-busy-small');
    other.close();
    other.closeAllConnections();
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.waitForURL(`http://localhost:${PORT}/**`, { timeout: 60000 });
    const closed = app.waitForEvent('close');
    await main(app, ({ app: electronApp }) => electronApp.quit()).catch(() => {});
    await closed;
  });

  await step('missing .env and an outdated build are said plainly; Exit button works', async () => {
    fs.rmSync(path.join(ROOT, '.env'));
    app = await launch();
    page = await app.firstWindow();
    await page.getByText('The settings file is missing').waitFor();
    fs.writeFileSync(path.join(ROOT, '.env'), '');
    fs.mkdirSync(path.join(ROOT, '.git'));
    fs.writeFileSync(path.join(ROOT, '.git', 'HEAD'), `${'a'.repeat(40)}\n`);
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByText('The project was updated').waitFor();
    await shot(page, '8-outdated');
    const closed = app.waitForEvent('close');
    await page.getByRole('button', { name: 'Exit' }).click().catch(() => {});
    await closed;
  });

  // The signed-out look at /api/auth/me answers 401, which the browser console reports as an error.
  const serious = problems.filter((text) => /Content Security Policy|Refused to/i.test(text));
  assert.deepEqual(serious, [], 'no Content-Security-Policy violation');
  fs.rmSync(TEMP, { recursive: true, force: true });
  console.log('All desktop end-to-end steps passed.');
  process.exit(0);
})().catch((error) => {
  console.error(`\nFAILED: ${error.stack || error}`);
  process.exit(1);
});
