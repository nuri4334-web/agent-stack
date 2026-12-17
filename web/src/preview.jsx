// Development preview (preview.html): every security state without the server.
// Uses only the fake data in preview-fixtures.js. Not part of the production build.
//   preview.html           gallery of every state
//   preview.html?app       the real app as an admin, with a fake server in the browser
//   preview.html?app=user  the real app as Ali, an ordinary user
//   &detector=down         the detector is down: every question gets 503
//   &admin-api=off         admin v6 endpoints answer 404
// Fake login: password "wrong" gets 401, user name "locked" gets 429; anything else signs in.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './redesign.css';
import './redesign-browse.css';
import './redesign-auth.css';
import './redesign-security.css';
import App from './App.jsx';
import Gallery, { SampleDataBadge } from './PreviewGallery.jsx';
import {
  ERRORS,
  EVENTS,
  FLAGGED_ITEMS,
  MASKED_ITEMS,
  PEOPLE,
  PREVIEW_ADMIN,
  PREVIEW_CHANNELS,
  PREVIEW_PROJECTS,
  PREVIEW_SUMMARY,
  PREVIEW_USER,
  pickPreviewAnswer,
  previewAiCallsResponse,
  previewDetector,
  previewRequestDetail,
  previewSessions,
  previewSources,
} from './preview-fixtures';

function installFakeServer(user, { detectorDown = false, adminApi = true } = {}) {
  let signedIn = true;
  let syncUntil = 0;
  let lastSync = null;
  let peopleList = PEOPLE.map((p) => ({ ...p }));

  const reply = (status, body, headers = {}) =>
    new Response(status === 204 ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
  const error = ({ status, code, message }, headers) =>
    reply(status, { error: { code, message } }, headers);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  window.fetch = async (url, options = {}) => {
    const parsedUrl = new URL(url, window.location.href);
    const path = parsedUrl.pathname;
    const method = (options.method || 'GET').toUpperCase();
    await wait(path === '/api/ask' ? 1600 : 120);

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

    if (path.startsWith('/api/admin/') && !adminApi) {
      return reply(404, { detail: 'Not Found' });
    }

    if (path === '/api/admin/summary') {
      return reply(200, PREVIEW_SUMMARY);
    }

    const reqMatch = path.match(/^\/api\/admin\/requests\/([^/]+)$/);
    if (reqMatch && method === 'GET') {
      const detail = previewRequestDetail(decodeURIComponent(reqMatch[1]));
      if (!detail) {
        return error({ status: 404, code: 'NOT_FOUND', message: 'There is no such request.' });
      }
      return reply(200, detail);
    }

    if (path === '/api/admin/ai-calls') {
      return reply(200, previewAiCallsResponse());
    }
    if (path === '/api/admin/sessions') {
      return reply(200, { sessions: previewSessions() });
    }
    if (path === '/api/admin/detector') {
      return reply(200, previewDetector(detectorDown));
    }
    if (path === '/api/admin/flagged') {
      const kind = parsedUrl.searchParams.get('kind') || 'all';
      const items =
        kind === 'all' ? FLAGGED_ITEMS : FLAGGED_ITEMS.filter((it) => it.kind === kind);
      return reply(200, { items });
    }
    if (path === '/api/admin/sources') {
      const running = Boolean(syncUntil && Date.now() < syncUntil);
      if (syncUntil && !running) {
        lastSync = new Date().toISOString();
        syncUntil = 0;
      }
      return reply(200, previewSources({ running, lastFinished: lastSync }));
    }
    if (path === '/api/admin/sync' && method === 'POST') {
      if (syncUntil && Date.now() < syncUntil) {
        return error({
          status: 409,
          code: 'SYNC_RUNNING',
          message: 'A sync is already running. Try again when it has finished.',
        });
      }
      syncUntil = Date.now() + 2400;
      return reply(202, { started: true });
    }
    if (path === '/api/admin/people' && method === 'GET') {
      return reply(200, { people: peopleList });
    }
    if (path === '/api/admin/invites' && method === 'POST') {
      const { username, name } = JSON.parse(options.body || '{}');
      const cleanUser = (username || '').trim().toLowerCase();
      const cleanName = (name || '').trim();
      if (!cleanUser || !cleanName) {
        return error({ status: 422, code: 'INVALID_REQUEST', message: 'Username and name are required.' });
      }
      const existing = peopleList.find((p) => p.username === cleanUser);
      if (existing) {
        if (existing.has_password) {
          return error({
            status: 409,
            code: 'USERNAME_TAKEN',
            message: 'A person with this user name already has a password.',
          });
        }
        if (!existing.active) {
          return error({
            status: 409,
            code: 'PERSON_INACTIVE',
            message: 'This person is inactive. Activate them first.',
          });
        }
        existing.name = cleanName;
        existing.invite_pending = true;
      } else {
        peopleList = [
          ...peopleList,
          {
            username: cleanUser,
            name: cleanName,
            role: 'user',
            active: true,
            has_password: false,
            slack_linked: false,
            jira_linked: false,
            invite_pending: true,
          },
        ].sort((a, b) => a.username.localeCompare(b.username));
      }
      return reply(201, {
        invite_url: `${window.location.origin}/invite/EXAMPLE-PREVIEW-TOKEN-${cleanUser}`,
        expires_at: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
      });
    }

    const personActionMatch = path.match(/^\/api\/admin\/people\/([^/]+)\/(deactivate|activate)$/);
    if (personActionMatch && method === 'POST') {
      const targetUser = decodeURIComponent(personActionMatch[1]);
      const action = personActionMatch[2];
      const target = peopleList.find((p) => p.username === targetUser);
      if (!target) {
        return error({ status: 404, code: 'NOT_FOUND', message: 'There is no such person.' });
      }
      if (action === 'deactivate' && target.username === user.username) {
        return error({
          status: 409,
          code: 'SELF_DEACTIVATE',
          message: 'You cannot deactivate yourself.',
        });
      }
      target.active = action === 'activate';
      if (!target.active) target.invite_pending = false;
      return reply(204, null);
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
