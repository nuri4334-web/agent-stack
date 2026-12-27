// Agent Stack desktop app: starts the server of this project, shows the screen in its own window, stays in the tray.
const { app, BrowserWindow, Menu, Tray, Notification, dialog, ipcMain, screen, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { preflight } = require('./lib/checks');
const { createFeedWatcher } = require('./lib/feed');
const { createLog } = require('./lib/log');
const nav = require('./lib/navigation');
const { startServer } = require('./lib/server');
const { restoreBounds, readState, writeState, MIN } = require('./lib/window-state');

const APP_NAME = 'Agent Stack';
// The same two values are written on the shortcuts (tools/create-shortcuts.js): Windows shows notifications by them.
const APP_ID = 'AgentStack.Desktop';
const TOAST_CLSID = '{7B0E4D7A-3C39-4E4E-9B57-2D6E2F0A9C41}';
const STILL_RUNNING = 'Agent Stack is still running. Right-click its icon at the bottom right and choose Exit to close it.';

// The AGENTSTACK_* variables exist for the tests. In normal use none is set.
const ROOT = process.env.AGENTSTACK_ROOT || path.resolve(__dirname, '..');
const PORT = Number(process.env.AGENTSTACK_PORT) || 8000; // the "Connect ..." return addresses use localhost:8000
const POLL_MS = Number(process.env.AGENTSTACK_POLL_MS) || 30000;
const ORIGIN = `http://localhost:${PORT}`;
const STATUS_FILE = path.join(__dirname, 'status', 'status.html');
const ICON = path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const TRAY_ICON = path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'tray.png');

app.setName(APP_NAME);
if (process.env.AGENTSTACK_USER_DATA) app.setPath('userData', process.env.AGENTSTACK_USER_DATA);
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
  app.setToastActivatorCLSID?.(TOAST_CLSID);
}

let win = null;
let tray = null;
let server = null;
let log = null;
let stateFile = '';
let pollTimer = null;
let attempt = 0; // a newer start makes the older one give up
let quitting = false;
let stopped = false;
let provider = null; // the "Connect ..." flow that may leave our own address
const shown = new Set(); // notifications on screen: kept so that a click still works
const sent = []; // the last texts, for the tests

function notify(body) {
  sent.push(body);
  if (sent.length > 20) sent.shift();
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title: APP_NAME, body, icon: ICON });
  shown.add(notification);
  notification.on('click', showWindow);
  notification.on('close', () => shown.delete(notification));
  notification.show();
}

function clearNotifications() {
  for (const notification of shown) notification.close();
  shown.clear();
}

function setWaiting(count) {
  tray?.setToolTip(count ? `${APP_NAME} - ${count} waiting` : APP_NAME);
}

const watcher = createFeedWatcher({
  // The window's own session, so its cookie is used and never copied anywhere.
  async get(route) {
    const response = await session.defaultSession.fetch(`${ORIGIN}${route}`, {
      credentials: 'include',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    return { status: response.status, body: response.ok ? await response.json() : null };
  },
  notify,
  clear: clearNotifications,
  isFocused: () => Boolean(win && win.isVisible() && win.isFocused()),
  onCount: setWaiting,
});

function startPolling() {
  stopPolling();
  watcher.poll();
  pollTimer = setInterval(() => watcher.poll(), POLL_MS);
}

function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = null;
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function showStatus(state) {
  provider = null;
  win?.loadFile(STATUS_FILE, { query: { state } }).catch(() => {});
}

function showApp() {
  provider = null;
  win?.loadURL(`${ORIGIN}/`).catch(() => {}); // a failed load is handled by did-fail-load
}

async function start() {
  const mine = ++attempt;
  stopPolling();
  showStatus('starting');
  if (server) await server.stop();
  server = null;
  const problem = await preflight({ root: ROOT, port: PORT });
  if (mine !== attempt || quitting) return;
  if (problem) return showStatus(problem);

  const current = startServer({ root: ROOT, port: PORT, log });
  server = current;
  current.exited.then(() => {
    if (server !== current || current.stopping || quitting) return;
    server = null;
    stopPolling();
    setWaiting(0);
    const hidden = !win?.isVisible();
    showStatus(current.started ? 'stopped' : 'failed');
    if (hidden && current.started) notify('Agent Stack stopped unexpectedly. Open it to try again.');
  });
  const ready = await current.ready;
  if (mine !== attempt || quitting || server !== current) return;
  if (!ready) {
    await current.stop();
    if (mine !== attempt || quitting) return;
    server = null;
    return showStatus('failed');
  }
  current.started = true;
  showApp();
  startPolling();
}

/** Keeps the window at our own address (and the sign-in pages of a running connect flow). */
function guard(event, url) {
  const decision = nav.decide(url, provider, ORIGIN);
  if (decision === 'allow') {
    provider = nav.nextProvider(url, provider, ORIGIN);
    return;
  }
  event.preventDefault();
  if (decision === 'external') shell.openExternal(url);
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('will-navigate', (event) => guard(event, event.url));
  contents.on('will-redirect', (event) => {
    if (event.isMainFrame) guard(event, event.url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (nav.isWebAddress(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
});

function createWindow() {
  const bounds = restoreBounds(readState(stateFile).bounds, screen.getAllDisplays().map((d) => d.workArea));
  win = new BrowserWindow({
    ...bounds,
    minWidth: MIN.width,
    minHeight: MIN.height,
    title: APP_NAME,
    icon: ICON,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'status', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      devTools: process.env.AGENTSTACK_DEVTOOLS === '1',
    },
  });
  if (readState(stateFile).maximized) win.maximize();

  win.on('close', (event) => {
    writeState(stateFile, { bounds: win.getNormalBounds(), maximized: win.isMaximized() });
    if (quitting) return;
    event.preventDefault();
    win.hide();
    if (!readState(stateFile).trayHintShown) {
      writeState(stateFile, { trayHintShown: true });
      notify(STILL_RUNNING);
    }
  });
  // Windows shutdown or log-off: the server is asked to stop (its closed input pipe would do it too).
  win.on('session-end', () => {
    quitting = true;
    server?.stop();
  });
  const contents = win.webContents;
  contents.on('did-navigate', (_event, url, status) => {
    provider = nav.nextProvider(url, provider, ORIGIN);
    // A connect address that answers with an error is bare text, and the window has no back button.
    if (nav.isOwn(url, ORIGIN) && new URL(url).pathname.startsWith('/api/') && status >= 400) {
      showApp();
      dialog.showMessageBox(win, {
        type: 'info',
        message: 'This account could not be connected.',
        detail: 'Connecting may not be set up on this computer. Ask your administrator.',
      });
    }
  });
  contents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || quitting) return; // -3: we stopped it ourselves
    if (nav.isProviderPage(url, provider)) showApp();
    else if (nav.isOwn(url, ORIGIN) && server) showStatus('failed');
  });
  // Alt+Left leaves a sign-in page and returns to the app.
  contents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.alt && input.key === 'ArrowLeft' && nav.isProviderPage(contents.getURL(), provider)) {
      event.preventDefault();
      showApp();
    }
  });
}

function createTray() {
  tray = new Tray(TRAY_ICON);
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open', click: showWindow },
    { label: 'Exit', click: () => app.quit() },
  ]));
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

/** Only our own status page may press the buttons. */
function fromStatusPage(event) {
  return event.senderFrame?.url.split('?')[0] === pathToFileURL(STATUS_FILE).href;
}

ipcMain.on('status:retry', (event) => {
  if (fromStatusPage(event)) start();
});
ipcMain.on('status:open-log', (event) => {
  if (!fromStatusPage(event)) return;
  if (!fs.existsSync(log.file)) log.write(Buffer.from('Nothing has been logged yet.\n'));
  shell.openPath(log.file);
});
ipcMain.on('status:exit', (event) => {
  if (fromStatusPage(event)) app.quit();
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('window-all-closed', () => {}); // the tray keeps the app running
  app.on('before-quit', (event) => {
    quitting = true;
    if (stopped) return;
    event.preventDefault();
    stopPolling();
    win?.hide();
    Promise.resolve(server?.stop()).finally(() => {
      stopped = true;
      app.quit();
    });
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    stateFile = path.join(app.getPath('userData'), 'window.json');
    log = createLog(path.join(app.getPath('userData'), 'logs', 'server.log'));
    const own = session.defaultSession;
    // Every permission is refused, except that the app's own screen may copy an invite link to the clipboard.
    const allowed = (permission, url) => permission === 'clipboard-sanitized-write' && nav.isOwn(url, ORIGIN);
    own.setPermissionRequestHandler((contents, permission, callback) => callback(allowed(permission, contents.getURL())));
    own.setPermissionCheckHandler((_contents, permission, requestingOrigin) => allowed(permission, requestingOrigin));
    own.on('will-download', (event) => event.preventDefault());
    createWindow();
    createTray();
    start();
  });

  if (process.env.AGENTSTACK_TEST === '1') {
    globalThis.agentStack = { sent, poll: () => watcher.poll(), serverPid: () => server?.child.pid };
  }
}
