# Agent Stack desktop app

One icon on the desktop instead of two PowerShell windows and a browser tab. Made for Windows.

## Set up (and after every update)

1. Once: set up the server as in `server/README.md` (`server/.venv` and `.env`) and install Node.js 22.12 or newer.
2. Double-click **`Setup Agent Stack.cmd`** in the project folder. It builds the screen, installs the window program
   and creates the **Agent Stack** shortcut on the desktop and in the Start menu. It never touches `.env`, the
   database or git. Run it again after every update; if the app says "The project was updated", this is what it means.
3. Exit Agent Stack before running Setup again.

## Use

- Double-click **Agent Stack**. The first start can take up to a minute. A second double-click shows the same window.
- Closing the window (X) does not stop it: it stays in the tray (bottom right) and keeps sending notifications.
  Right-click the tray icon: **Open** or **Exit**. Exit stops the server too. It does not start with Windows.
- Notifications say only that something happened ("You have a new task: DEV-4"), never what a message says.
  They are not shown while the window is in front.
- While a "Connect Slack / Jira / GitHub" sign-in page is open, **Alt + Left arrow** goes back to the app.
- The window answers only at `http://localhost:8000`, on this computer. An invite link made here works on this
  computer only.

The settings come from `.env`; the app itself sets `SERVE_WEB=true` and `PUBLIC_BASE_URL=http://localhost:8000`.
The server output is in `%APPDATA%\Agent Stack\logs\server.log` ("Open log" on the problem pages).

The old way (`uvicorn` and `npm run dev` in two terminals) still works; do not run both at once.

## How it is put together

- `main.js`: window, tray, notifications, single instance, navigation and permission rules.
- `lib/`: small modules without Electron, tested with `npm test`.
- `status/`: the local "Starting" and problem pages.
- `server/app/desktop_run.py`: the server process. It listens on `127.0.0.1` only and stops when the app says so or
  disappears.
- The Windows name and notification identity (`AgentStack.Desktop`) are written on the shortcuts by
  `tools/create-shortcuts.js` and set again in `main.js`.
- `tools/make_icon.py` draws the icons (needs Pillow).

## Tests

```
npm ci
npm test
```

End to end (real window and real server, fake AI and a temporary database; also needs `npm ci` and `npm run build`
in `web/`). On Linux:

```
E2E_PYTHON=../server/.venv/bin/python xvfb-run -a npm run e2e
```

The `AGENTSTACK_*` variables read by `main.js` exist for these tests; `AGENTSTACK_DEVTOOLS=1` turns developer tools on.
