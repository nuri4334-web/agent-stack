// Development preview (preview.html): every security state without the server.
// Uses only the fake data in preview-fixtures.js. Not part of the production build.
//   preview.html           gallery of every state
//   preview.html?app       the real app as an admin, with a fake server in the browser
//   preview.html?app=user  the real app as Ali, an ordinary user
//   &detector=down         the detector is down: every question gets 503
//   &admin-api=off         the proposed admin endpoints answer 404 (as the server does today)
// Fake login: password "wrong" gets 401, user name "locked" gets 429; anything else signs in.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';
import Gallery, { SampleDataBadge } from './PreviewGallery.jsx';
import {
  ACCOUNTS,
  AI_CALLS,
  CHANNELS,
  ERRORS,
  EVENTS,
  FLAGGED_ITEMS,
  MASKED_ITEMS,
  PREVIEW_ADMIN,
  PREVIEW_CHANNELS,
  PREVIEW_PROJECTS,
  PREVIEW_USER,
  pickPreviewAnswer,
  previewDetector,
  previewDetectorScores,
  previewSessions,
  previewSlackSync,
} from './preview-fixtures';

function installFakeServer(user, { detectorDown = false, adminApi = true } = {}) {
  let signedIn = true;
  let syncUntil = 0;
  let lastSync = null;
  const reply = (status, body, headers = {}) =>
    new Response(status === 204 ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
  const error = ({ status, code, message }, headers) =>
    reply(status, { error: { code, message } }, headers);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const proposed = {
    '/api/admin/ai-calls': () => reply(200, { calls: AI_CALLS }),
    '/api/admin/channels': () => reply(200, { channels: CHANNELS }),
    '/api/admin/accounts': () => reply(200, { accounts: ACCOUNTS }),
    '/api/admin/sessions': () => reply(200, { sessions: previewSessions() }),
    '/api/admin/detector': () => reply(200, previewDetector(detectorDown)),
    '/api/admin/flagged': () => reply(200, { items: FLAGGED_ITEMS }),
    '/api/admin/slack-sync': (method) => {
      if (method === 'POST') {
        syncUntil = Date.now() + 2400;
        return reply(202, { running: true });
      }
      if (syncUntil && Date.now() < syncUntil) return reply(200, { running: true, last_run: null });
      if (syncUntil) {
        lastSync = new Date().toISOString();
        syncUntil = 0;
      }
      return reply(200, previewSlackSync(lastSync));
    },
  };

  window.fetch = async (url, options = {}) => {
    const path = new URL(url, window.location.href).pathname;
    const method = (options.method || 'GET').toUpperCase();
    await wait(path === '/api/ask' ? 1600 : 150);

    if (path === '/api/auth/login') {
      const { username, password } = JSON.parse(options.body || '{}');
      if (username === 'locked') return error(ERRORS.tooManyAttempts, { 'Retry-After': '840' });
      if (password === 'wrong') return error(ERRORS.wrongPassword);
      signedIn = true;
      return reply(200, user);
    }
    if (path === '/api/auth/logout') {
      signedIn = false;
      return reply(204, null);
    }
    if (/^\/api\/invites\/[^/]+$/.test(path) && method === 'GET') {
      if (path.endsWith('/invalid')) {
        return error({
          status: 404,
          code: 'INVITE_INVALID',
          message: 'This invite link is not valid. Ask your admin for a new one.',
        });
      }
      return reply(200, {
        username: user.username,
        name: user.name,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
      });
    }
    if (/^\/api\/invites\/[^/]+\/accept$/.test(path) && method === 'POST') {
      const { password } = JSON.parse(options.body || '{}');
      if (!password || password.length < 12) {
        return error({
          status: 422,
          code: 'WEAK_PASSWORD',
          message: 'Password must be at least 12 characters long.',
        });
      }
      signedIn = true;
      return reply(204, null);
    }
    if (!signedIn) {
      return error({ status: 401, code: 'UNAUTHENTICATED', message: 'Please sign in.' });
    }
    if (path === '/api/auth/me') return reply(200, user);
    if (path === '/api/channels') return reply(200, { channels: PREVIEW_CHANNELS });
    if (path === '/api/jira/projects') return reply(200, { projects: PREVIEW_PROJECTS });
    if (path.startsWith('/api/admin/') && user.role !== 'admin') return error(ERRORS.forbidden);
    if (path === '/api/admin/events') return reply(200, { events: EVENTS });
    if (path === '/api/admin/masked-texts') return reply(200, { items: MASKED_ITEMS });
    const scores = path.match(/^\/api\/admin\/requests\/([^/]+)\/detector$/);
    if (scores) {
      if (!adminApi) return error({ status: 404, code: 'NOT_FOUND', message: 'Not Found' });
      return reply(200, previewDetectorScores(decodeURIComponent(scores[1])));
    }
    if (proposed[path]) {
      if (!adminApi) return error({ status: 404, code: 'NOT_FOUND', message: 'Not Found' });
      return proposed[path](method);
    }
    if (path === '/api/ask') {
      const { question } = JSON.parse(options.body || '{}');
      if (detectorDown) return error(ERRORS.securityCheck);
      return reply(200, pickPreviewAnswer(question));
    }
    return error({ status: 404, code: 'SERVER_ERROR', message: 'Not in the preview.' });
  };
}

const params = new URLSearchParams(window.location.search);
const useApp = params.has('app');
if (useApp) {
  installFakeServer(params.get('app') === 'user' ? PREVIEW_USER : PREVIEW_ADMIN, {
    detectorDown: params.get('detector') === 'down',
    adminApi: params.get('admin-api') !== 'off',
  });
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {useApp ? (
      <>
        <App />
        <SampleDataBadge />
      </>
    ) : (
      <Gallery />
    )}
  </StrictMode>,
);
