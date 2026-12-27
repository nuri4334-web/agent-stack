// Run by Setup with electron.exe: the "Agent Stack" shortcut on the desktop and in the Start menu (Windows).
// The Start menu entry with the same AppUserModelID is what lets Windows show notifications as "Agent Stack".
const { app, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const APP_ID = 'AgentStack.Desktop';
const TOAST_CLSID = '{7B0E4D7A-3C39-4E4E-9B57-2D6E2F0A9C41}';

app.whenReady().then(() => {
  let ok = process.platform === 'win32';
  if (ok) {
    const desktop = path.resolve(__dirname, '..');
    const icon = path.join(desktop, 'assets', 'icon.ico');
    const details = {
      target: process.execPath,
      args: `"${desktop}"`,
      cwd: desktop,
      description: 'Agent Stack',
      icon,
      iconIndex: 0,
      appUserModelId: APP_ID,
      toastActivatorClsid: TOAST_CLSID,
    };
    const places = [app.getPath('desktop'), path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')];
    for (const place of places) {
      const file = path.join(place, 'Agent Stack.lnk');
      ok = shell.writeShortcutLink(file, fs.existsSync(file) ? 'replace' : 'create', details) && ok;
    }
  }
  app.exit(ok ? 0 : 1);
});
