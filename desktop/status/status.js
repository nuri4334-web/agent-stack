// The page shows one of these fixed texts; the address only chooses which one.
const STATES = {
  starting: ['Starting Agent Stack…', 'This can take up to a minute.'],
  port: ['Agent Stack is probably already running',
    'Another program uses port 8000, for example an old PowerShell window of Agent Stack. Close it, then try again.'],
  python: ['The Python environment is missing',
    'The folder server/.venv was not found. Set up the server as described in server/README.md, then try again.'],
  env: ['The settings file is missing',
    'There is no .env file in the project folder. Copy .env.example to .env, fill it in, then try again.'],
  build: ['The screen is not built yet', 'Run Setup Agent Stack, then try again.'],
  outdated: ['The project was updated', 'Run Setup Agent Stack again.'],
  failed: ['Agent Stack could not start', 'Open the log to see why, then try again.'],
  stopped: ['The server stopped', 'Agent Stack stopped unexpectedly. Try again, or open the log to see why.'],
};

const name = new URLSearchParams(window.location.search).get('state');
const [title, text] = STATES[name] || STATES.failed;
document.getElementById('title').textContent = title;
document.getElementById('text').textContent = text;
document.getElementById('buttons').hidden = name === 'starting';
for (const [id, action] of [['retry', 'retry'], ['log', 'openLog'], ['exit', 'exit']]) {
  document.getElementById(id).addEventListener('click', () => window.agentStack?.[action]());
}
