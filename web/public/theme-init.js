// Applies the saved light / dark choice before the first paint (no flash of the other theme).
// Same key as src/theme.js. A plain file instead of an inline script, so a strict
// Content-Security-Policy (script-src 'self') can stay on.
try {
  var saved = window.localStorage.getItem('agent-stack-theme');
  if (saved === 'dark' || saved === 'light') document.documentElement.dataset.theme = saved;
} catch {
  // Storage blocked: the page follows the system setting.
}
