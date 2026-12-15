import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

import { GATEWAY_STEPS, NO_MESSAGES_ANSWER } from '../src/explain.js';
import { SECRET_ALARM_WARNING } from '../src/security.js';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(TESTS_DIR, '..');
const SRC_DIR = path.join(WEB_DIR, 'src');
const COMPONENTS_DIR = path.join(SRC_DIR, 'components');
const PAGES_DIR = path.join(SRC_DIR, 'pages');
const THEME_CSS_PATH = path.join(SRC_DIR, 'theme.css');

const PREVIEW_FILENAMES = new Set(['preview.jsx', 'PreviewGallery.jsx', 'preview-fixtures.js']);

const EXPECTED_CONNECT_ERRORS = {
  STATE_INVALID: 'The link expired, try again',
  WRONG_WORKSPACE: 'This Slack account is from another workspace',
  UNKNOWN_ACCOUNT: 'This account is not in our Slack workspace / Jira site',
  ACCOUNT_TAKEN: 'This account is already connected to another person',
  PROVIDER_REFUSED: 'Connecting was cancelled',
  CONNECT_NOT_CONFIGURED: 'Connecting is not set up yet. Tell your admin.',
};

const moduleCache = new Map();

async function loadSrcModule(relFromSrc) {
  const absPath = path.join(SRC_DIR, relFromSrc);
  assert.ok(fs.existsSync(absPath), `Expected module web/src/${relFromSrc} to exist`);
  const key = path.resolve(absPath);
  if (!moduleCache.has(key)) {
    const specifier = `./src/${relFromSrc.replace(/\\/g, '/')}`;
    const loaded = await runnerImport(specifier);
    moduleCache.set(key, loaded.module);
  }
  return moduleCache.get(key);
}

function pickComponent(mod, preferredNames = []) {
  if (typeof mod.default === 'function') return mod.default;
  for (const name of preferredNames) {
    if (typeof mod[name] === 'function') return mod[name];
  }
  for (const [key, value] of Object.entries(mod)) {
    if (/^[A-Z]/.test(key) && typeof value === 'function') return value;
  }
  return null;
}

function findExportedFn(mod, preferredNames, fallbackRegex) {
  for (const name of preferredNames) {
    if (typeof mod[name] === 'function') return mod[name];
  }
  if (fallbackRegex) {
    for (const [key, value] of Object.entries(mod)) {
      if (typeof value === 'function' && fallbackRegex.test(key)) return value;
    }
  }
  return null;
}

function walkFiles(dir, predicate = () => true) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, predicate));
    } else if (predicate(fullPath, entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripJsComments(source) {
  const withoutBlock = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return withoutBlock
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|[^:\\])\/\/.*$/, '$1'))
    .join('\n');
}

function decodeHtmlEntities(html) {
  return html
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

function extractTextFromResult(result) {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';
  return [result.message, result.text, result.title, result.label, result.description]
    .filter((v) => typeof v === 'string')
    .join(' ');
}

function findConnectErrorLookup(mod) {
  for (const value of Object.values(mod)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && 'STATE_INVALID' in value) {
      return (code) => extractTextFromResult(value[code]);
    }
  }
  for (const value of Object.values(mod)) {
    if (typeof value !== 'function') continue;
    try {
      const probe = extractTextFromResult(value('STATE_INVALID'));
      if (probe.includes(EXPECTED_CONNECT_ERRORS.STATE_INVALID)) {
        return (code) => extractTextFromResult(value(code));
      }
    } catch {
      // Ignore functions with different signatures
    }
  }
  return null;
}

function findConnectSearchParser(mod) {
  for (const value of Object.values(mod)) {
    if (typeof value !== 'function') continue;
    try {
      const emptyRes = value('');
      const errRes = value('?connect_error=STATE_INVALID');
      const okRes = value('?connected=slack');
      if (
        !emptyRes &&
        extractTextFromResult(errRes).includes(EXPECTED_CONNECT_ERRORS.STATE_INVALID) &&
        Boolean(okRes)
      ) {
        return value;
      }
    } catch {
      // Ignore functions with different signatures
    }
  }
  return null;
}

function findActiveTargetDetector(mod) {
  const preferred = findExportedFn(
    mod,
    ['getActiveTargetQuery', 'getActiveTarget', 'detectActiveTarget', 'findActiveTarget'],
    /active.*target|target.*query/i,
  );
  const candidates = preferred ? [preferred] : Object.values(mod).filter((v) => typeof v === 'function');
  for (const fn of candidates) {
    try {
      const hashRes = fn('check #de', 9);
      const atRes = fn('check @d', 8);
      const emailRes = fn('user@d', 6);
      if (
        hashRes &&
        typeof hashRes === 'object' &&
        hashRes.query === 'de' &&
        atRes &&
        typeof atRes === 'object' &&
        atRes.query === 'd' &&
        !emailRes
      ) {
        return fn;
      }
    } catch {
      // Ignore non-matching exports
    }
  }
  return null;
}

function findProjectFilter(mod) {
  const sample = [
    { key: 'DEV', name: 'Development' },
    { key: 'OPS', name: 'Operations' },
  ];
  const preferred = findExportedFn(
    mod,
    ['filterProjects', 'filterJiraProjects', 'filterTargets'],
    /filter.*project/i,
  );
  const candidates = preferred ? [preferred] : Object.values(mod).filter((v) => typeof v === 'function');
  for (const fn of candidates) {
    try {
      const res = fn(sample, 'd');
      if (
        Array.isArray(res) &&
        res.length === 1 &&
        (res[0]?.key === 'DEV' || res[0] === 'DEV')
      ) {
        return (projects, query) => fn(projects, query);
      }
    } catch {
      // Try alternate signature
    }
    try {
      const res = fn('project', sample, 'd');
      if (
        Array.isArray(res) &&
        res.length === 1 &&
        (res[0]?.key === 'DEV' || res[0] === 'DEV')
      ) {
        return (projects, query) => fn('project', projects, query);
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

function findProjectSelectionApplier(mod) {
  const candidates = Object.values(mod).filter((v) => typeof v === 'function');
  for (const fn of candidates) {
    try {
      const out = fn('check @d', 'DEV', 8);
      if (out === 'check @DEV ') {
        return (text, key, cursor) => fn(text, key, cursor);
      }
    } catch {
      // Try object / trigger signature
    }
    try {
      const out = fn('check @d', { trigger: '@', value: 'DEV', key: 'DEV' }, 8);
      if (out === 'check @DEV ') {
        return (text, key, cursor) => fn(text, { trigger: '@', value: key, key }, cursor);
      }
    } catch {
      // Try (text, trigger, value, cursor)
    }
    try {
      const out = fn('check @d', '@', 'DEV', 8);
      if (out === 'check @DEV ') {
        return (text, key, cursor) => fn(text, '@', key, cursor);
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

function findChannelSelectionApplier(mod) {
  const candidates = Object.values(mod).filter((v) => typeof v === 'function');
  for (const fn of candidates) {
    try {
      const out = fn('check #d', 'dev', 8);
      if (out === 'check #dev ') {
        return (text, name, cursor) => fn(text, name, cursor);
      }
    } catch {
      // Try alternate signatures
    }
    try {
      const out = fn('check #d', { trigger: '#', value: 'dev', name: 'dev' }, 8);
      if (out === 'check #dev ') {
        return (text, name, cursor) => fn(text, { trigger: '#', value: name, name }, cursor);
      }
    } catch {
      // Try (text, trigger, value, cursor)
    }
    try {
      const out = fn('check #d', '#', 'dev', 8);
      if (out === 'check #dev ') {
        return (text, name, cursor) => fn(text, '#', name, cursor);
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

function findTargetTokenizer(mod) {
  const sampleText = '#dev @DEV @dev';
  const sampleChannels = [{ name: 'dev' }];
  const sampleProjects = [{ key: 'DEV', name: 'Development' }];
  const candidates = Object.values(mod).filter((v) => typeof v === 'function');

  for (const fn of candidates) {
    try {
      const segs = fn(sampleText, sampleChannels, sampleProjects);
      if (
        Array.isArray(segs) &&
        segs.length > 0 &&
        segs.every((s) => s && typeof s.text === 'string') &&
        segs.map((s) => s.text).join('') === sampleText &&
        segs.some((s) => s.text === '@DEV' && s.color === 'blue')
      ) {
        return (text, channels, projects) => fn(text, channels, projects);
      }
    } catch {
      // Try options-object signature
    }
    try {
      const segs = fn(sampleText, { channels: sampleChannels, projects: sampleProjects });
      if (
        Array.isArray(segs) &&
        segs.length > 0 &&
        segs.every((s) => s && typeof s.text === 'string') &&
        segs.map((s) => s.text).join('') === sampleText &&
        segs.some((s) => s.text === '@DEV' && s.color === 'blue')
      ) {
        return (text, channels, projects) => fn(text, { channels, projects });
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

function findChipInserter(mod) {
  const candidates = Object.values(mod).filter((v) => typeof v === 'function');
  for (const fn of candidates) {
    try {
      if (fn('', '#dev') === '#dev ' && fn('', '@DEV') === '@DEV ') {
        return (question, token) => fn(question, token);
      }
    } catch {
      // Try (question, trigger, value)
    }
    try {
      if (fn('', '#', 'dev') === '#dev ' && fn('', '@', 'DEV') === '@DEV ') {
        return (question, token) => fn(question, token[0], token.slice(1));
      }
    } catch {
      // Try (question, { trigger, value })
    }
    try {
      if (
        fn('', { trigger: '#', value: 'dev' }) === '#dev ' &&
        fn('', { trigger: '@', value: 'DEV' }) === '@DEV '
      ) {
        return (question, token) => fn(question, { trigger: token[0], value: token.slice(1) });
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

const isPassed = (state) => state === 'done' || state === 'passed';
const isWarnOrNote = (state) => state === 'note' || state === 'warn' || state === 'warning';
const isAlert = (state) => state === 'alert';
const isStopped = (state) => state === 'stopped';
const isEnded = (state) => state === 'ended';
const isSkipped = (state) => state === 'skipped' || state === 'not_run';

describe('S5-06: User screens — login, invite, connect Slack/Jira, and chat', () => {
  describe('K1: Invite flow (GET /api/invites/{token}, POST /api/invites/{token}/accept, Invite page)', () => {
    it('test_k1_invite_api_client_get_and_accept_follow_v6_contract', async () => {
      const api = await loadSrcModule('api.js');
      const { ApiError } = api;
      const getInvite = findExportedFn(
        api,
        ['getInvite', 'fetchInvite', 'loadInvite', 'lookupInvite', 'checkInvite', 'verifyInvite'],
        /^(?:get|fetch|load|lookup|check|verify)Invite$/i,
      );
      const acceptInvite = findExportedFn(
        api,
        ['acceptInvite', 'completeInvite', 'activateInvite', 'submitInvite'],
        /^(?:accept|complete|activate|submit)Invite$/i,
      );

      assert.equal(typeof getInvite, 'function', 'api.js must export a GET /api/invites/{token} function');
      assert.equal(
        typeof acceptInvite,
        'function',
        'api.js must export a POST /api/invites/{token}/accept function',
      );

      const originalFetch = globalThis.fetch;
      const calls = [];
      try {
        // 1. Valid GET /api/invites/{token} -> 200 { username, name, expires_at }
        globalThis.fetch = async (url, options) => {
          calls.push({ url, options });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              username: 'ali',
              name: 'Ali Kaya',
              expires_at: '2026-12-01T12:00:00+00:00',
            }),
          };
        };

        const invite = await getInvite('EXAMPLE-INVITE-VALID-01');
        assert.equal(calls.length, 1);
        assert.ok(
          calls[0].url.endsWith('/api/invites/EXAMPLE-INVITE-VALID-01'),
          `Expected request URL to end with /api/invites/<token>, got ${calls[0].url}`,
        );
        assert.equal(calls[0].options?.method || 'GET', 'GET');
        assert.deepEqual(invite, {
          username: 'ali',
          name: 'Ali Kaya',
          expires_at: '2026-12-01T12:00:00+00:00',
        });

        // 2. Invalid / used / expired GET -> 404 INVITE_INVALID
        globalThis.fetch = async () => ({
          ok: false,
          status: 404,
          json: async () => ({
            error: { code: 'INVITE_INVALID', message: 'Invite is not valid.' },
          }),
        });
        await assert.rejects(
          () => getInvite('EXAMPLE-INVITE-EXPIRED'),
          (err) => err instanceof ApiError && err.status === 404 && err.code === 'INVITE_INVALID',
        );

        // 3. Accept with weak password -> 422 WEAK_PASSWORD (preserves server message)
        globalThis.fetch = async (url, options) => {
          calls.push({ url, options });
          return {
            ok: false,
            status: 422,
            json: async () => ({
              error: {
                code: 'WEAK_PASSWORD',
                message: 'Password must be at least 12 characters.',
              },
            }),
          };
        };
        await assert.rejects(
          () => acceptInvite('EXAMPLE-INVITE-VALID-01', 'short'),
          (err) =>
            err instanceof ApiError &&
            err.status === 422 &&
            err.code === 'WEAK_PASSWORD' &&
            err.message.includes('at least 12 characters'),
        );
        const acceptWeakCall = calls.at(-1);
        assert.ok(acceptWeakCall.url.endsWith('/api/invites/EXAMPLE-INVITE-VALID-01/accept'));
        assert.equal(acceptWeakCall.options?.method, 'POST');
        assert.equal(acceptWeakCall.options?.credentials, 'include');
        assert.equal(acceptWeakCall.options?.headers?.['Content-Type'], 'application/json');
        assert.deepEqual(JSON.parse(acceptWeakCall.options?.body || '{}'), { password: 'short' });

        // 4. Accept with strong password -> 204 No Content (must not crash parsing empty JSON)
        globalThis.fetch = async (url, options) => {
          calls.push({ url, options });
          return {
            ok: true,
            status: 204,
            json: async () => {
              throw new SyntaxError('Unexpected end of JSON input');
            },
          };
        };
        await assert.doesNotReject(() =>
          acceptInvite('EXAMPLE-INVITE-VALID-01', 'Strong-Password-EXAMPLE-2026'),
        );
        const acceptOkCall = calls.at(-1);
        assert.ok(acceptOkCall.url.endsWith('/api/invites/EXAMPLE-INVITE-VALID-01/accept'));
        assert.equal(acceptOkCall.options?.credentials, 'include');
        assert.deepEqual(JSON.parse(acceptOkCall.options?.body || '{}'), {
          password: 'Strong-Password-EXAMPLE-2026',
        });

        // 5. Accept on used/invalid token -> 404 INVITE_INVALID
        globalThis.fetch = async () => ({
          ok: false,
          status: 404,
          json: async () => ({
            error: { code: 'INVITE_INVALID', message: 'Invite is not valid.' },
          }),
        });
        await assert.rejects(
          () => acceptInvite('EXAMPLE-INVITE-USED', 'Strong-Password-EXAMPLE-2026'),
          (err) => err instanceof ApiError && err.status === 404 && err.code === 'INVITE_INVALID',
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('test_k1_invite_page_renders_welcome_form_weak_password_and_invalid_states', async () => {
      const inviteMod = await loadSrcModule('pages/Invite.jsx');
      const Invite = pickComponent(inviteMod, ['Invite']);
      assert.equal(typeof Invite, 'function', 'pages/Invite.jsx must export Invite component');

      const validInvite = {
        username: 'ali',
        name: 'Ali Kaya',
        expires_at: '2026-12-01T12:00:00+00:00',
      };

      // Valid invite state: welcome heading with name, 2 password inputs, 12-char rule, Create account CTA
      const validHtml = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(Invite, {
            token: 'EXAMPLE-INVITE-VALID-02',
            initialInvite: validInvite,
            onGoToLogin: () => {},
            onGoToChat: () => {},
          }),
        ),
      );
      assert.ok(validHtml.includes('Welcome, Ali Kaya'), 'Valid invite must greet "Welcome, Ali Kaya"');
      const pwInputs = validHtml.match(/<input\b[^>]*type="password"/gi) || [];
      assert.ok(pwInputs.length >= 2, `Expected 2 password inputs on Invite page, found ${pwInputs.length}`);
      assert.ok(
        /at least 12 characters/i.test(validHtml),
        'Invite form must display the "at least 12 characters" password rule',
      );
      assert.ok(
        /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?Create account(?:(?!<\/button>)[\s\S])*?<\/button>/i.test(
          validHtml,
        ),
        'Invite form must render a "Create account" submit button',
      );
      assert.ok(validHtml.includes('<form'), 'Invite page must render a password setup <form>');

      // 422 weak password state: server error displayed inline while form stays active
      const weakPwHtml = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(Invite, {
            token: 'EXAMPLE-INVITE-VALID-02',
            initialInvite: validInvite,
            initialError: 'Password must be at least 12 characters.',
          }),
        ),
      );
      assert.ok(
        weakPwHtml.includes('Password must be at least 12 characters.'),
        '422 weak password server message must be shown under the password form',
      );
      assert.ok(
        weakPwHtml.includes('Welcome, Ali Kaya') && weakPwHtml.includes('Create account'),
        'Invite page must remain usable on 422 weak password error',
      );
      assert.equal(
        weakPwHtml.includes('This invite link is not valid.'),
        false,
        'Weak password error must not invalidate the invite view',
      );

      // Empty token or 404 invalid/expired invite state
      const invalidCopy = 'This invite link is not valid. Ask your admin for a new one.';
      const emptyTokenHtml = decodeHtmlEntities(
        renderToStaticMarkup(React.createElement(Invite, { token: '' })),
      );
      assert.ok(
        emptyTokenHtml.includes(invalidCopy),
        `Empty invite token must render "${invalidCopy}"`,
      );
      assert.equal(
        (emptyTokenHtml.match(/<input\b[^>]*type="password"/gi) || []).length,
        0,
        'Invalid invite must not show password inputs',
      );

      const notFoundHtml = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(Invite, {
            token: 'EXAMPLE-INVITE-404',
            initialStatus: 'invalid',
          }),
        ),
      );
      assert.ok(
        notFoundHtml.includes(invalidCopy),
        `Invalid/404 invite state must render "${invalidCopy}"`,
      );
    });

    it('test_k1_invite_validates_password_mismatch_before_request_and_navigates_to_chat_on_204', async () => {
      const inviteSrc = stripJsComments(
        fs.readFileSync(path.join(PAGES_DIR, 'Invite.jsx'), 'utf8'),
      );
      const appSrc = stripJsComments(
        fs.readFileSync(path.join(SRC_DIR, 'App.jsx'), 'utf8'),
      );

      assert.ok(
        /!==|match/i.test(inviteSrc) && /confirm|repeat|second|again/i.test(inviteSrc),
        'Invite.jsx must check that both password inputs match before sending the accept request',
      );
      assert.ok(
        /422|WEAK_PASSWORD/.test(inviteSrc),
        'Invite.jsx must handle 422 WEAK_PASSWORD inline without discarding the invite form',
      );
      assert.ok(
        /404|INVITE_INVALID/.test(inviteSrc),
        'Invite.jsx must handle 404 INVITE_INVALID by showing the invalid invite explanation',
      );
      assert.ok(
        /getCurrentUser|onInviteAccepted|onLoginSuccess/.test(`${inviteSrc}\n${appSrc}`),
        'Accepting an invite (204) must load the signed-in user session and transition directly to Chat',
      );

      // If Invite.jsx exports a pure password validation helper, verify mismatch behavior directly
      const inviteMod = await loadSrcModule('pages/Invite.jsx');
      const validator = findExportedFn(
        inviteMod,
        ['validateInvitePassword', 'validateInvitePasswords', 'validatePasswordPair'],
        /validate.*password/i,
      );
      if (validator) {
        const mismatch = validator('Long-Password-EXAMPLE-1', 'Long-Password-EXAMPLE-2');
        assert.ok(Boolean(mismatch), 'Mismatched passwords must return a validation error');
        const matched = validator('Long-Password-EXAMPLE-1', 'Long-Password-EXAMPLE-1');
        assert.ok(!matched || matched.ok === true || matched.valid === true, 'Matching valid passwords must pass');
      }
    });
  });

  describe('K2: Invite token secrecy (never on screen, console, storage, or request body)', () => {
    it('test_k2_invite_token_never_leaks_to_rendered_html_console_body_or_storage', async () => {
      const SECRET_TOKEN = 'EXAMPLE-INVITE-TOKEN-NEVER-LEAK-8821';
      const inviteMod = await loadSrcModule('pages/Invite.jsx');
      const Invite = pickComponent(inviteMod, ['Invite']);
      const api = await loadSrcModule('api.js');
      const getInvite = findExportedFn(
        api,
        ['getInvite', 'fetchInvite', 'loadInvite', 'lookupInvite', 'checkInvite', 'verifyInvite'],
        /^(?:get|fetch|load|lookup|check|verify)Invite$/i,
      );
      const acceptInvite = findExportedFn(
        api,
        ['acceptInvite', 'completeInvite', 'activateInvite', 'submitInvite'],
        /^(?:accept|complete|activate|submit)Invite$/i,
      );

      const consoleOutputs = [];
      const originalConsole = {
        log: console.log,
        info: console.info,
        warn: console.warn,
        error: console.error,
        debug: console.debug,
      };
      const originalFetch = globalThis.fetch;

      try {
        for (const method of Object.keys(originalConsole)) {
          console[method] = (...args) => {
            consoleOutputs.push(args.map((a) => String(a)).join(' '));
          };
        }

        const renderedStates = [
          renderToStaticMarkup(React.createElement(Invite, { token: SECRET_TOKEN })),
          renderToStaticMarkup(
            React.createElement(Invite, {
              token: SECRET_TOKEN,
              initialInvite: {
                username: 'ali',
                name: 'Ali Kaya',
                expires_at: '2026-12-01T12:00:00+00:00',
              },
            }),
          ),
          renderToStaticMarkup(
            React.createElement(Invite, {
              token: SECRET_TOKEN,
              initialInvite: {
                username: 'ali',
                name: 'Ali Kaya',
                expires_at: '2026-12-01T12:00:00+00:00',
              },
              initialError: 'Password is too weak.',
            }),
          ),
          renderToStaticMarkup(
            React.createElement(Invite, {
              token: SECRET_TOKEN,
              initialStatus: 'invalid',
            }),
          ),
        ];

        for (const html of renderedStates) {
          assert.equal(
            html.includes(SECRET_TOKEN),
            false,
            'Invite token must NEVER appear anywhere in rendered HTML',
          );
        }

        assert.ok(
          getInvite && acceptInvite,
          'api.js must export invite API functions so token secrecy in requests can be verified',
        );
        const capturedBodies = [];
        globalThis.fetch = async (url, options) => {
          if (options?.body) capturedBodies.push(String(options.body));
          if (url.endsWith('/accept')) {
            return { ok: true, status: 204 };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              username: 'ali',
              name: 'Ali Kaya',
              expires_at: '2026-12-01T12:00:00+00:00',
            }),
          };
        };
        await getInvite(SECRET_TOKEN);
        await acceptInvite(SECRET_TOKEN, 'Strong-Password-EXAMPLE-2026');

        for (const body of capturedBodies) {
          assert.equal(
            body.includes(SECRET_TOKEN),
            false,
            'Invite token must stay in the request path only, never in JSON request bodies',
          );
        }

        for (const line of consoleOutputs) {
          assert.equal(
            line.includes(SECRET_TOKEN),
            false,
            `Invite token must NEVER be logged to console: ${line}`,
          );
        }
      } finally {
        for (const [method, fn] of Object.entries(originalConsole)) {
          console[method] = fn;
        }
        globalThis.fetch = originalFetch;
      }

      const inviteSrc = stripJsComments(
        fs.readFileSync(path.join(PAGES_DIR, 'Invite.jsx'), 'utf8'),
      );
      const apiSrc = stripJsComments(fs.readFileSync(path.join(SRC_DIR, 'api.js'), 'utf8'));

      for (const [filename, src] of [
        ['pages/Invite.jsx', inviteSrc],
        ['api.js', apiSrc],
      ]) {
        assert.equal(
          /\blocalStorage\b|\bsessionStorage\b/.test(src),
          false,
          `${filename} must never read or write localStorage/sessionStorage`,
        );
        assert.equal(
          /\bconsole\.(?:log|info|warn|error|debug)\s*\(/.test(src),
          false,
          `${filename} must never log tokens or user credentials to console`,
        );
      }
    });
  });

  describe('K3: Connect Slack & Connect Jira cards, error codes, URL cleanup, and user badges', () => {
    it('test_k3_connect_errors_maps_all_six_codes_and_success_params', async () => {
      const mod = await loadSrcModule('connectErrors.js');
      const connectSrc = fs.readFileSync(path.join(SRC_DIR, 'connectErrors.js'), 'utf8');
      assert.equal(
        /from\s+['"]react(?:-dom)?['"]|\.jsx['"]/.test(connectSrc),
        false,
        'connectErrors.js must stay a pure JS logic module without React/JSX imports',
      );
      const lookupError = findConnectErrorLookup(mod);
      const parseSearch = findConnectSearchParser(mod);

      assert.ok(
        lookupError || parseSearch,
        'connectErrors.js must export an error-code lookup and/or query-parameter parser',
      );

      for (const [code, expectedText] of Object.entries(EXPECTED_CONNECT_ERRORS)) {
        if (lookupError) {
          const msg = lookupError(code);
          assert.ok(
            msg.includes(expectedText),
            `connectErrors lookup for ${code} must contain "${expectedText}", got "${msg}"`,
          );
        }
        if (parseSearch) {
          const parsed = parseSearch(`?connect_error=${code}`);
          assert.ok(parsed, `Query parser must return a notice for ?connect_error=${code}`);
          const text = extractTextFromResult(parsed);
          assert.ok(
            text.includes(expectedText),
            `Query parser for ?connect_error=${code} must contain "${expectedText}", got "${text}"`,
          );
          if (parsed && typeof parsed === 'object' && parsed.tone) {
            assert.notEqual(
              parsed.tone,
              'ok',
              `Error code ${code} must not use success/ok tone`,
            );
          }
        }
      }

      assert.ok(
        parseSearch,
        'connectErrors.js must export a parser handling ?connected=slack|jira and ?connect_error=CODE',
      );
      const slackOk = parseSearch('?connected=slack');
      assert.ok(slackOk, '?connected=slack must produce a success notice');
      assert.ok(
        /slack/i.test(extractTextFromResult(slackOk)),
        'Success notice for ?connected=slack must mention Slack',
      );
      if (slackOk && typeof slackOk === 'object' && slackOk.tone) {
        assert.ok(
          slackOk.tone === 'ok' || slackOk.tone === 'success',
          `?connected=slack must use green ok/success tone, got "${slackOk.tone}"`,
        );
      }

      const jiraOk = parseSearch('?connected=jira');
      assert.ok(jiraOk, '?connected=jira must produce a success notice');
      assert.ok(
        /jira/i.test(extractTextFromResult(jiraOk)),
        'Success notice for ?connected=jira must mention Jira',
      );
      if (jiraOk && typeof jiraOk === 'object' && jiraOk.tone) {
        assert.ok(
          jiraOk.tone === 'ok' || jiraOk.tone === 'success',
          `?connected=jira must use green ok/success tone, got "${jiraOk.tone}"`,
        );
      }

      assert.equal(parseSearch(''), null, 'Empty query string must return null');
      assert.equal(parseSearch('?unrelated=1'), null, 'Unrelated query parameters must return null');
    });

    it('test_k3_connect_card_shows_only_unlinked_providers_with_full_page_links', async () => {
      const cardMod = await loadSrcModule('components/ConnectCard.jsx');
      const ConnectCard = pickComponent(cardMod, ['ConnectCard']);
      assert.equal(typeof ConnectCard, 'function', 'components/ConnectCard.jsx must export ConnectCard');

      const renderFor = (slackLinked, jiraLinked) =>
        decodeHtmlEntities(
          renderToStaticMarkup(
            React.createElement(ConnectCard, {
              user: {
                username: 'ali',
                name: 'Ali Kaya',
                role: 'user',
                slack_linked: slackLinked,
                jira_linked: jiraLinked,
              },
              slackLinked,
              jiraLinked,
            }),
          ),
        );

      // Neither linked -> both Connect Slack and Connect Jira shown
      const neitherHtml = renderFor(false, false);
      assert.ok(neitherHtml.includes('Connect Slack'), 'Must show "Connect Slack" when Slack is not linked');
      assert.ok(neitherHtml.includes('Connect Jira'), 'Must show "Connect Jira" when Jira is not linked');

      const cardSrc = stripJsComments(
        fs.readFileSync(path.join(COMPONENTS_DIR, 'ConnectCard.jsx'), 'utf8'),
      );
      const apiSrc = stripJsComments(fs.readFileSync(path.join(SRC_DIR, 'api.js'), 'utf8'));
      const combinedConnectSrc = `${cardSrc}\n${apiSrc}`;

      assert.ok(
        /href="[^"]*\/api\/slack\/connect"/.test(neitherHtml) ||
          /\/api\/slack\/connect/.test(combinedConnectSrc),
        'Connect Slack must use full-page navigation to /api/slack/connect',
      );
      assert.ok(
        /href="[^"]*\/api\/jira\/connect"/.test(neitherHtml) ||
          /\/api\/jira\/connect/.test(combinedConnectSrc),
        'Connect Jira must use full-page navigation to /api/jira/connect',
      );
      assert.equal(
        /fetch\s*\([^)]*\/api\/(?:slack|jira)\/connect/.test(combinedConnectSrc),
        false,
        'Connect Slack / Connect Jira must use full-page navigation, never fetch()',
      );

      // Only Slack linked -> only Connect Jira shown
      const onlySlackHtml = renderFor(true, false);
      assert.equal(onlySlackHtml.includes('Connect Slack'), false, 'Must hide Connect Slack when already linked');
      assert.ok(onlySlackHtml.includes('Connect Jira'), 'Must show Connect Jira when Jira is not linked');

      // Only Jira linked -> only Connect Slack shown
      const onlyJiraHtml = renderFor(false, true);
      assert.ok(onlyJiraHtml.includes('Connect Slack'), 'Must show Connect Slack when Slack is not linked');
      assert.equal(onlyJiraHtml.includes('Connect Jira'), false, 'Must hide Connect Jira when already linked');

      // Both linked -> nothing rendered
      const bothHtml = renderFor(true, true);
      assert.equal(bothHtml.trim(), '', 'ConnectCard must render nothing when both Slack and Jira are linked');

      // Chat page displays ConnectCard above chat when unlinked and hides it when both linked
      const chatMod = await loadSrcModule('pages/Chat.jsx');
      const Chat = pickComponent(chatMod, ['Chat']);
      const chatUnlinked = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(Chat, {
            currentUser: {
              username: 'ali',
              name: 'Ali Kaya',
              role: 'user',
              slack_linked: false,
              jira_linked: false,
            },
          }),
        ),
      );
      assert.ok(
        chatUnlinked.includes('Connect Slack') && chatUnlinked.includes('Connect Jira'),
        'Chat page must render Connect Slack and Connect Jira cards when user is unlinked',
      );

      const chatLinked = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(Chat, {
            currentUser: {
              username: 'ali',
              name: 'Ali Kaya',
              role: 'user',
              slack_linked: true,
              jira_linked: true,
            },
          }),
        ),
      );
      assert.equal(
        chatLinked.includes('Connect Slack') || chatLinked.includes('Connect Jira'),
        false,
        'Chat page must omit connect cards when both Slack and Jira are linked',
      );
    });

    it('test_k3_connect_return_clears_url_and_topbar_shows_slack_jira_badges', async () => {
      const filesToScan = [
        path.join(SRC_DIR, 'connectErrors.js'),
        path.join(PAGES_DIR, 'Chat.jsx'),
        path.join(SRC_DIR, 'App.jsx'),
        path.join(SRC_DIR, 'router.js'),
      ].filter((p) => fs.existsSync(p));
      const combined = filesToScan
        .map((p) => stripJsComments(fs.readFileSync(p, 'utf8')))
        .join('\n');

      assert.ok(
        /history\??\.replaceState/.test(combined),
        'Address bar must be cleaned with history.replaceState after showing connect status/error',
      );

      // If connectErrors.js exports a URL cleanup helper, verify it strips connected / connect_error
      const connectMod = await loadSrcModule('connectErrors.js');
      const cleaner = findExportedFn(
        connectMod,
        ['clearConnectParams', 'cleanConnectParams', 'clearConnectUrl', 'consumeConnectParams'],
        /(?:clear|clean|strip|consume|remove).*connect/i,
      );
      if (cleaner) {
        const replaced = [];
        const mockWin = {
          location: { pathname: '/', search: '?connected=slack', hash: '' },
          history: {
            replaceState: (_state, _title, url) => replaced.push(String(url)),
          },
        };
        cleaner(mockWin);
        assert.ok(replaced.length >= 1, 'Connect cleanup helper must call history.replaceState');
        assert.equal(
          replaced[0].includes('connected='),
          false,
          `Cleaned URL must not retain connected= param, got "${replaced[0]}"`,
        );
      }

      // TopBar user badge shows Slack ✓ / Jira ✓ indicators reflecting linked status
      const topBarMod = await loadSrcModule('components/TopBar.jsx');
      const TopBar = pickComponent(topBarMod, ['TopBar']);

      const renderTopBar = (slackLinked, jiraLinked) =>
        decodeHtmlEntities(
          renderToStaticMarkup(
            React.createElement(TopBar, {
              user: {
                username: 'ali',
                name: 'Ali Kaya',
                role: 'user',
                slack_linked: slackLinked,
                jira_linked: jiraLinked,
              },
              activePage: 'chat',
            }),
          ),
        );

      const bothLinkedHtml = renderTopBar(true, true);
      const slackOnlyHtml = renderTopBar(true, false);
      const jiraOnlyHtml = renderTopBar(false, true);
      const noneLinkedHtml = renderTopBar(false, false);

      assert.ok(
        bothLinkedHtml.includes('Slack') && bothLinkedHtml.includes('Jira'),
        'TopBar profile badge must indicate both Slack and Jira connection status',
      );
      const profileIdx = bothLinkedHtml.indexOf('Ali Kaya');
      const profileSegment = profileIdx !== -1 ? bothLinkedHtml.slice(profileIdx) : bothLinkedHtml;
      assert.ok(
        profileSegment.includes('✓') || profileSegment.includes('<svg'),
        'TopBar profile badge must render checkmark indicators for linked Slack and Jira accounts',
      );
      assert.notEqual(slackOnlyHtml, bothLinkedHtml, 'TopBar badge must distinguish jira_linked true vs false');
      assert.notEqual(jiraOnlyHtml, bothLinkedHtml, 'TopBar badge must distinguish slack_linked true vs false');
      assert.notEqual(slackOnlyHtml, jiraOnlyHtml, 'TopBar badge must reflect Slack and Jira independently');
      assert.notEqual(noneLinkedHtml, slackOnlyHtml, 'TopBar badge must reflect unlinked Slack state');
      assert.notEqual(noneLinkedHtml, jiraOnlyHtml, 'TopBar badge must reflect unlinked Jira state');
      assert.equal(
        /Slack\s*✓/.test(noneLinkedHtml) || /Jira\s*✓/.test(noneLinkedHtml),
        false,
        'Unlinked providers must not display a ✓ connected indicator',
      );
    });
  });

  describe('K4: # channel and @ Jira project pickers, K3c uppercase rule, and /api/jira/projects', () => {
    it('test_k4_get_jira_projects_api_client_follows_v6_contract', async () => {
      const api = await loadSrcModule('api.js');
      const { ApiError } = api;
      const getJiraProjects = findExportedFn(
        api,
        ['getJiraProjects', 'fetchJiraProjects', 'listJiraProjects', 'getProjects'],
        /^(?:get|fetch|list)(?:Jira)?Projects$/i,
      );
      assert.equal(
        typeof getJiraProjects,
        'function',
        'api.js must export a GET /api/jira/projects function',
      );

      const originalFetch = globalThis.fetch;
      const calls = [];
      try {
        globalThis.fetch = async (url, options) => {
          calls.push({ url, options });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              projects: [
                { key: 'DEV', name: 'Development' },
                { key: 'OPS', name: 'Operations' },
              ],
            }),
          };
        };

        const projects = await getJiraProjects();
        assert.equal(calls.length, 1);
        assert.ok(calls[0].url.endsWith('/api/jira/projects'));
        assert.equal(calls[0].options?.credentials, 'include');
        assert.deepEqual(projects, [
          { key: 'DEV', name: 'Development' },
          { key: 'OPS', name: 'Operations' },
        ]);

        globalThis.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => ({ projects: [] }),
        });
        assert.deepEqual(await getJiraProjects(), []);

        globalThis.fetch = async () => ({
          ok: false,
          status: 401,
          json: async () => ({
            error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' },
          }),
        });
        await assert.rejects(
          () => getJiraProjects(),
          (err) => err instanceof ApiError && err.status === 401 && err.code === 'UNAUTHENTICATED',
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('test_k4_targets_logic_filters_case_insensitively_inserts_uppercase_and_highlights_k3c', async () => {
      const mod = await loadSrcModule('targets.js');
      const targetsSrc = fs.readFileSync(path.join(SRC_DIR, 'targets.js'), 'utf8');
      assert.equal(
        /from\s+['"]react(?:-dom)?['"]|\.jsx['"]/.test(targetsSrc),
        false,
        'targets.js must stay a pure JS logic module without React/JSX imports',
      );
      assert.equal(
        /\b(?:window|document)\./.test(stripJsComments(targetsSrc)),
        false,
        'targets.js must not reference window or document',
      );

      // 1. Active # and @ trigger detection
      const detectActive = findActiveTargetDetector(mod);
      assert.ok(detectActive, 'targets.js must detect active # and @ queries at cursor');
      const activeAt = detectActive('check @d', 8);
      assert.equal(activeAt.query, 'd');
      assert.equal(detectActive('email user@d', 12), null, 'Email addresses must not trigger @ picker');
      assert.equal(detectActive('ping <@U12', 10), null, 'Slack <@U...> mentions must not trigger @ picker');
      assert.equal(detectActive('use C#', 6), null, 'C# must not trigger # picker');

      // 2. Case-insensitive filtering (@d -> @DEV)
      const filterProjects = findProjectFilter(mod);
      assert.ok(filterProjects, 'targets.js must filter Jira projects case-insensitively');
      const projects = [
        { key: 'DEV', name: 'Development' },
        { key: 'OPS', name: 'Operations' },
      ];
      const matchedLower = filterProjects(projects, 'd');
      assert.equal(matchedLower.length, 1);
      assert.equal(matchedLower[0]?.key || matchedLower[0], 'DEV');

      const matchedUpper = filterProjects(projects, 'OPS');
      assert.equal(matchedUpper.length, 1);
      assert.equal(matchedUpper[0]?.key || matchedUpper[0], 'OPS');

      assert.deepEqual(filterProjects(projects, 'zzz'), []);

      // 3. Selection inserts uppercase @DEV  and lowercase #dev  with trailing space (K3c)
      const applyProject = findProjectSelectionApplier(mod);
      assert.ok(applyProject, 'targets.js must insert selected Jira project in uppercase (@DEV )');
      assert.equal(applyProject('check @d', 'DEV', 8), 'check @DEV ');
      assert.equal(applyProject('check @d', 'dev', 8), 'check @DEV ');
      assert.equal(applyProject('@', 'DEV', 1), '@DEV ');

      const applyChannel = findChannelSelectionApplier(mod);
      assert.ok(applyChannel, 'targets.js must insert selected Slack channel (#dev )');
      assert.equal(applyChannel('check #d', 'dev', 8), 'check #dev ');

      // 4. Token highlighting (K3c):
      //    known #dev -> blue, unknown #yonetim -> red,
      //    known uppercase @DEV -> blue, manually typed lowercase @dev -> red,
      //    unknown uppercase @OPS -> red,
      //    emails (user@dev.com), Slack mentions (<@U12345>), #42, C# -> plain (no color)
      const tokenize = findTargetTokenizer(mod);
      assert.ok(tokenize, 'targets.js must tokenize and color # and @ targets according to K3c');

      const channels = [{ name: 'dev' }, { name: 'genel' }];
      const knownProjects = [{ key: 'DEV', name: 'Development' }];
      const sentence = 'Check #dev #yonetim @DEV @dev @OPS user@dev.com <@U12345> #42 C#';
      const segments = tokenize(sentence, channels, knownProjects);

      assert.equal(
        segments.map((s) => s.text).join(''),
        sentence,
        'Tokenizer must preserve every character of the input string',
      );

      const colored = segments
        .filter((s) => s.color === 'blue' || s.color === 'red')
        .map((s) => ({ text: s.text, color: s.color }));

      assert.deepEqual(colored, [
        { text: '#dev', color: 'blue' },
        { text: '#yonetim', color: 'red' },
        { text: '@DEV', color: 'blue' },
        { text: '@dev', color: 'red' },
        { text: '@OPS', color: 'red' },
      ]);
    });

    it('test_k4_target_picker_renders_only_server_targets_and_empty_messages', async () => {
      const pickerMod = await loadSrcModule('components/TargetPicker.jsx');
      const TargetPicker = pickComponent(pickerMod, ['TargetPicker']);
      assert.equal(typeof TargetPicker, 'function', 'components/TargetPicker.jsx must export TargetPicker');

      const renderPicker = ({ trigger, kind, channels = [], projects = [], query = '' }) => {
        const items = kind === 'channel' ? channels : projects;
        return decodeHtmlEntities(
          renderToStaticMarkup(
            React.createElement(TargetPicker, {
              trigger,
              kind,
              type: kind,
              mode: kind,
              open: true,
              isOpen: true,
              query,
              items,
              channels,
              projects,
              highlightedIndex: 0,
              onSelect: () => {},
            }),
          ),
        );
      };

      // Channels picker shows only server-returned channel names
      let channelHtml = renderPicker({
        trigger: '#',
        kind: 'channel',
        channels: [{ name: 'dev' }, { name: 'genel' }],
      });
      if (!channelHtml.includes('dev')) {
        channelHtml = renderPicker({
          trigger: '#',
          kind: 'channel',
          channels: ['dev', 'genel'],
        });
      }
      assert.ok(channelHtml.includes('dev') && channelHtml.includes('genel'), 'Channel picker must list server channels');
      assert.equal(channelHtml.includes('yonetim'), false, 'Channel picker must not show unlisted channels');

      // Projects picker shows uppercase key + project name
      const projectHtml = renderPicker({
        trigger: '@',
        kind: 'project',
        projects: [{ key: 'DEV', name: 'Development' }],
        query: 'd',
      });
      assert.ok(projectHtml.includes('DEV'), 'Project picker must display uppercase project key DEV');
      assert.ok(projectHtml.includes('Development'), 'Project picker must display the Jira project name');
      assert.equal(projectHtml.includes('OPS'), false, 'Project picker must not show unlisted projects');

      // Empty channels state
      const emptyChannelHtml = renderPicker({
        trigger: '#',
        kind: 'channel',
        channels: [],
      });
      assert.ok(
        /No (?:channels|channels\/projects) you can ask about yet/i.test(emptyChannelHtml),
        `Empty channel picker must show empty-state copy, got: ${emptyChannelHtml}`,
      );

      // Empty projects state
      const emptyProjectHtml = renderPicker({
        trigger: '@',
        kind: 'project',
        projects: [],
      });
      assert.ok(
        /No (?:projects|channels\/projects) you can ask about yet/i.test(emptyProjectHtml),
        `Empty project picker must show empty-state copy, got: ${emptyProjectHtml}`,
      );
    });
  });

  describe('K5: stepsFromResponse(response, error) across all 8 gateway states', () => {
    it('test_k5_steps_from_response_covers_all_eight_states_and_step_counts', async () => {
      const { stepsFromResponse } = await loadSrcModule('steps.js');
      const stepsSrc = fs.readFileSync(path.join(SRC_DIR, 'steps.js'), 'utf8');
      assert.equal(
        /from\s+['"]react(?:-dom)?['"]|\.jsx['"]/.test(stepsSrc),
        false,
        'steps.js must stay a pure JS logic module without React/JSX imports',
      );
      assert.equal(
        typeof stepsFromResponse,
        'function',
        'web/src/steps.js must export stepsFromResponse(response, error)',
      );

      const src1 = {
        id: 'C01:1700000001.000100',
        source: 'slack',
        channel: 'dev',
        author: 'Deniz Aydın',
        time: '2026-10-22T11:05:00+00:00',
        text: 'First message',
      };
      const src2 = {
        id: 'jira:10001:DEV-12',
        source: 'jira',
        channel: 'DEV',
        author: 'Ayşe Yılmaz',
        time: '2026-10-22T12:00:00+00:00',
        text: 'Second item',
      };

      const assertStepKeys = (steps, label) => {
        assert.ok(Array.isArray(steps), `${label}: must return an array`);
        assert.equal(steps.length, 7, `${label}: must return exactly 7 gateway steps`);
        assert.deepEqual(
          steps.map((s) => s.step),
          GATEWAY_STEPS,
          `${label}: steps must follow GATEWAY_STEPS order`,
        );
      };

      // 1. Clean ok answer
      const cleanSteps = stepsFromResponse(
        {
          request_id: 'r-clean',
          status: 'ok',
          answer: 'Everything looks good.',
          sources: [src1, src2],
          removed_messages: [],
          security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
        },
        null,
      );
      assertStepKeys(cleanSteps, 'Case 1 (ok)');
      assert.ok(cleanSteps.every((s) => isPassed(s.state)), 'Case 1 (ok): all 7 steps must pass');
      assert.ok(
        (cleanSteps[2].note || '').includes('2 found'),
        `Case 1 (ok): data_selection note must include "2 found", got "${cleanSteps[2].note}"`,
      );

      // 2. Partial removal (1 hidden, 2 suspicious removed, 1 link removed, AI ran)
      const partialSteps = stepsFromResponse(
        {
          request_id: 'r-partial',
          status: 'ok',
          answer: 'Filtered summary (link removed).',
          sources: [src1, src2],
          removed_messages: [
            { source: 'slack', channel: 'dev', author: 'Mert', time: '2026-10-22T11:07:00+00:00' },
            { source: 'slack', channel: 'dev', author: 'Selin', time: '2026-10-22T11:09:00+00:00' },
          ],
          security: { blocked: 1, masked: 1, suspicious: 2, alarm: false },
        },
        null,
      );
      assertStepKeys(partialSteps, 'Case 2 (partial removal)');
      assert.ok(isPassed(partialSteps[0].state) && isPassed(partialSteps[1].state) && isPassed(partialSteps[2].state));
      assert.ok(isWarnOrNote(partialSteps[3].state), 'Case 2: sanitization must show note/warn state');
      assert.ok(
        (partialSteps[3].note || '').includes('1 hidden') && (partialSteps[3].note || '').includes('2 removed'),
        `Case 2: sanitization note must include "1 hidden" and "2 removed", got "${partialSteps[3].note}"`,
      );
      assert.ok(isPassed(partialSteps[4].state), 'Case 2: ask_ai must still pass');
      assert.ok(isWarnOrNote(partialSteps[5].state), 'Case 2: response_check must show note/warn for blocked link');
      assert.ok(
        (partialSteps[5].note || '').includes('1 link removed'),
        `Case 2: response_check note must include "1 link removed", got "${partialSteps[5].note}"`,
      );
      assert.ok(isPassed(partialSteps[6].state), 'Case 2: presentation must pass');

      // 3. All messages removed as suspicious (AI did not run)
      const allRemovedSteps = stepsFromResponse(
        {
          request_id: 'r-all-removed',
          status: 'ok',
          answer: NO_MESSAGES_ANSWER,
          sources: [],
          removed_messages: [
            { source: 'slack', channel: 'dev', author: 'Mert', time: '2026-10-22T11:07:00+00:00' },
            { source: 'slack', channel: 'dev', author: 'Selin', time: '2026-10-22T11:09:00+00:00' },
            { source: 'slack', channel: 'dev', author: 'Deniz', time: '2026-10-22T11:15:00+00:00' },
          ],
          security: { blocked: 0, masked: 0, suspicious: 3, alarm: false },
        },
        null,
      );
      assertStepKeys(allRemovedSteps, 'Case 3 (all removed)');
      assert.ok(
        isPassed(allRemovedSteps[0].state) &&
          isPassed(allRemovedSteps[1].state) &&
          isPassed(allRemovedSteps[2].state),
      );
      assert.ok(
        isEnded(allRemovedSteps[3].state) || isWarnOrNote(allRemovedSteps[3].state),
        `Case 3: sanitization must end/warn, got "${allRemovedSteps[3].state}"`,
      );
      assert.ok(
        (allRemovedSteps[3].note || '').includes('3 removed'),
        `Case 3: sanitization note must mention "3 removed", got "${allRemovedSteps[3].note}"`,
      );
      assert.ok(
        allRemovedSteps.slice(4).every((s) => isSkipped(s.state)),
        'Case 3: ask_ai, response_check, and presentation must be skipped when all messages are removed',
      );

      // 4. Secret in question (alarm: true, AI still ran)
      const alarmSteps = stepsFromResponse(
        {
          request_id: 'r-alarm',
          status: 'ok',
          answer: 'The token was rejected.',
          sources: [src1],
          removed_messages: [],
          security: { blocked: 0, masked: 2, suspicious: 0, alarm: true },
        },
        null,
      );
      assertStepKeys(alarmSteps, 'Case 4 (secret in question)');
      assert.ok(isPassed(alarmSteps[0].state) && isPassed(alarmSteps[1].state) && isPassed(alarmSteps[2].state));
      assert.ok(
        isAlert(alarmSteps[3].state),
        `Case 4: sanitization must have "alert" state when alarm is true, got "${alarmSteps[3].state}"`,
      );
      assert.ok(
        /secret|alarm/i.test(alarmSteps[3].note || ''),
        `Case 4: sanitization note must mention secret/alarm, got "${alarmSteps[3].note}"`,
      );
      assert.ok(
        isPassed(alarmSteps[4].state) && isPassed(alarmSteps[5].state) && isPassed(alarmSteps[6].state),
        'Case 4: AI, response_check, and presentation must still run after masking question secret',
      );

      // 5. no_access (stopped at authorization)
      const noAccessSteps = stepsFromResponse(
        {
          request_id: 'r-no-access',
          status: 'no_access',
          answer: 'There is no channel or project you can ask about with this name.',
          sources: [],
          removed_messages: [],
          security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
        },
        null,
      );
      assertStepKeys(noAccessSteps, 'Case 5 (no_access)');
      assert.ok(isPassed(noAccessSteps[0].state), 'Case 5: identity must pass');
      assert.ok(isStopped(noAccessSteps[1].state), 'Case 5: authorization must be stopped');
      assert.ok(
        noAccessSteps.slice(2).every((s) => isSkipped(s.state)),
        'Case 5: steps after authorization must be skipped',
      );

      // 6. needs_target (ended neutrally at data_selection, NOT stopped/error)
      const needsTargetSteps = stepsFromResponse(
        {
          request_id: 'r-needs-target',
          status: 'needs_target',
          answer: 'Which channel or project? Pick one with # or @.',
          sources: [],
          removed_messages: [],
          security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
        },
        null,
      );
      assertStepKeys(needsTargetSteps, 'Case 6 (needs_target)');
      assert.ok(isPassed(needsTargetSteps[0].state) && isPassed(needsTargetSteps[1].state));
      assert.ok(
        (isEnded(needsTargetSteps[2].state) || isWarnOrNote(needsTargetSteps[2].state)) &&
          !isStopped(needsTargetSteps[2].state) &&
          !isAlert(needsTargetSteps[2].state),
        `Case 6 (needs_target): data_selection must end neutrally (not stopped/alert), got "${needsTargetSteps[2].state}"`,
      );
      assert.ok(
        needsTargetSteps.slice(3).every((s) => isSkipped(s.state)),
        'Case 6 (needs_target): steps after data_selection must be skipped',
      );

      // 7. 503 SECURITY_CHECK_UNAVAILABLE (stopped at sanitization)
      const detectorDownSteps = stepsFromResponse(null, {
        status: 503,
        code: 'SECURITY_CHECK_UNAVAILABLE',
        message: 'The security check is not available right now. Please tell the administrator.',
      });
      assertStepKeys(detectorDownSteps, 'Case 7 (503 SECURITY_CHECK_UNAVAILABLE)');
      assert.ok(
        isPassed(detectorDownSteps[0].state) &&
          isPassed(detectorDownSteps[1].state) &&
          isPassed(detectorDownSteps[2].state),
      );
      assert.ok(isStopped(detectorDownSteps[3].state), 'Case 7: sanitization must be stopped on 503');
      assert.ok(
        detectorDownSteps.slice(4).every((s) => isSkipped(s.state)),
        'Case 7: steps after sanitization must be skipped on 503',
      );

      // 8. 502 PROVIDER_ERROR and 504 TIMEOUT (stopped at ask_ai)
      for (const [label, error] of [
        ['Case 8a (502 PROVIDER_ERROR)', { status: 502, code: 'PROVIDER_ERROR', message: 'AI failed.' }],
        ['Case 8b (504 TIMEOUT)', { status: 504, code: 'TIMEOUT', message: 'AI timed out.' }],
      ]) {
        const errSteps = stepsFromResponse(null, error);
        assertStepKeys(errSteps, label);
        assert.ok(
          errSteps.slice(0, 4).every((s) => isPassed(s.state)),
          `${label}: first 4 steps must pass before AI call fails`,
        );
        assert.ok(isStopped(errSteps[4].state), `${label}: ask_ai must be stopped`);
        assert.ok(
          errSteps.slice(5).every((s) => isSkipped(s.state)),
          `${label}: response_check and presentation must be skipped`,
        );
      }
    });

    it('test_k5_step_track_renders_derived_steps_and_chat_hides_request_id_for_non_admin', async () => {
      const { stepsFromResponse } = await loadSrcModule('steps.js');
      const stepTrackMod = await loadSrcModule('components/StepTrack.jsx');
      const StepTrack = pickComponent(stepTrackMod, ['StepTrack']);
      const { ChatAnswerView } = await loadSrcModule('App.jsx');

      const steps = stepsFromResponse(null, {
        status: 503,
        code: 'SECURITY_CHECK_UNAVAILABLE',
        message: 'Security check down.',
      });
      const trackHtml = decodeHtmlEntities(
        renderToStaticMarkup(React.createElement(StepTrack, { steps, variant: 'journey' })),
      );
      assert.ok(trackHtml.includes('data-state="stopped"'), 'StepTrack must render stopped step from stepsFromResponse');
      assert.ok(trackHtml.includes('Hiding secrets'), 'StepTrack must render friendly step labels');

      const answerData = {
        request_id: 'req-non-admin-hidden-4411',
        status: 'ok',
        answer: 'All clear.',
        sources: [],
        removed_messages: [],
        security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
      };
      const userHtml = renderToStaticMarkup(
        React.createElement(ChatAnswerView, { answerData, isAdmin: false }),
      );
      assert.equal(
        userHtml.includes('req-non-admin-hidden-4411'),
        false,
        'Non-admin users must never see request_id',
      );
      const adminHtml = renderToStaticMarkup(
        React.createElement(ChatAnswerView, { answerData, isAdmin: true }),
      );
      assert.ok(
        adminHtml.includes('req-non-admin-hidden-4411'),
        'Admin users must see request_id',
      );
    });
  });

  describe('K6: Mixed Slack and Jira sources (decided strictly by source field)', () => {
    it('test_k6_chat_answer_view_renders_mixed_slack_and_jira_sources_from_source_field_only', async () => {
      const { ChatAnswerView } = await loadSrcModule('App.jsx');

      const mixedAnswer = {
        request_id: 'req-mixed-sources',
        status: 'ok',
        answer: 'Combined update from Slack and Jira.',
        sources: [
          {
            id: 'C0C83M051QD:1792665328.994119',
            source: 'slack',
            channel: 'dev',
            author: 'Deniz Aydın',
            time: '2026-10-22T11:05:00+00:00',
            text: 'Slack discussion about OAuth.',
          },
          {
            id: 'jira:10001:DEV-12',
            source: 'jira',
            channel: 'DEV',
            author: 'Ayşe Yılmaz',
            time: '2026-10-22T12:30:00+00:00',
            text: 'Jira ticket for OAuth callback.',
          },
        ],
        removed_messages: [],
        security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
      };

      const mixedHtml = decodeHtmlEntities(
        renderToStaticMarkup(React.createElement(ChatAnswerView, { answerData: mixedAnswer })),
      );
      assert.ok(mixedHtml.includes('#dev'), 'Slack source must show #dev badge');
      assert.ok(mixedHtml.includes('Deniz Aydın'), 'Slack source must show author');
      assert.ok(mixedHtml.includes('DEV-12'), 'Jira source must show issue key badge DEV-12');
      assert.ok(mixedHtml.includes('Ayşe Yılmaz'), 'Jira source must show author');
      assert.ok(mixedHtml.includes('2026'), 'Sources must render formatted timestamp');
      assert.equal(
        mixedHtml.includes('#DEV-12') || mixedHtml.includes('#DEV'),
        false,
        'Jira source badge must not be prefixed with #',
      );

      // Adversarial check: ONLY `source` decides Slack vs Jira (never guess from id or uppercase channel!)
      const adversarialAnswer = {
        request_id: 'req-source-field-only',
        status: 'ok',
        answer: 'Source discrimination check.',
        sources: [
          {
            // Deceptive Jira-looking id, but source === 'slack' -> MUST render as Slack (#ops)
            id: 'jira:99999:FAKE-99',
            source: 'slack',
            channel: 'ops',
            author: 'Ali Kaya',
            time: '2026-10-22T11:00:00+00:00',
            text: 'Slack item with deceptive id',
          },
          {
            // Slack-looking id, but source === 'jira' -> MUST render as Jira (BUG, without #)
            id: 'C01:1700000000.000100',
            source: 'jira',
            channel: 'BUG',
            author: 'Mert Arslan',
            time: '2026-10-22T11:10:00+00:00',
            text: 'Jira item with unusual id',
          },
          {
            // Missing source -> contract v6 defaults to 'slack' (#legacy, not LEGACY-5)
            id: 'jira:10001:LEGACY-5',
            channel: 'legacy',
            author: 'Selin Öz',
            time: '2026-10-22T11:20:00+00:00',
            text: 'Legacy item without source field',
          },
        ],
        removed_messages: [],
        security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
      };

      const advHtml = decodeHtmlEntities(
        renderToStaticMarkup(React.createElement(ChatAnswerView, { answerData: adversarialAnswer })),
      );
      assert.ok(advHtml.includes('#ops'), 'source: "slack" must render as Slack #ops regardless of id');
      assert.equal(
        advHtml.includes('FAKE-99'),
        false,
        'source: "slack" must not extract a Jira badge from id',
      );
      assert.ok(advHtml.includes('BUG'), 'source: "jira" must render Jira project/item badge');
      assert.equal(advHtml.includes('#BUG'), false, 'source: "jira" must never render with a # prefix');
      assert.ok(advHtml.includes('#legacy'), 'Missing source field must default to Slack (#legacy)');
      assert.equal(
        advHtml.includes('LEGACY-5'),
        false,
        'Missing source field must not be guessed as Jira from id',
      );
    });
  });

  describe('K7: needs_target neutral card, target chips, and updated Login/Chat/no_access copy', () => {
    it('test_k7_needs_target_renders_neutral_info_card_with_accessible_chips', async () => {
      const { ChatAnswerView } = await loadSrcModule('App.jsx');

      const needsTargetAnswer = {
        request_id: 'req-needs-target-77',
        status: 'needs_target',
        answer: 'Which channel or project? Pick one with # or @.',
        sources: [],
        removed_messages: [],
        security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
      };

      const renderNeedsTarget = (channels) =>
        decodeHtmlEntities(
          renderToStaticMarkup(
            React.createElement(ChatAnswerView, {
              answerData: needsTargetAnswer,
              channels,
              projects: [{ key: 'DEV', name: 'Development' }],
              onPickTarget: () => {},
              onSelectTarget: () => {},
              onInsertTarget: () => {},
              onTargetClick: () => {},
            }),
          ),
        );

      let html = renderNeedsTarget([{ name: 'dev' }, { name: 'genel' }]);
      if (!html.includes('#dev')) {
        html = renderNeedsTarget(['dev', 'genel']);
      }

      assert.ok(
        html.includes('Which channel or project? Pick one with # or @.'),
        'needs_target must display the server prompt',
      );

      // Must NOT look like an error or warning alert
      assert.equal(html.includes('role="alert"'), false, 'needs_target must not render role="alert"');
      assert.equal(
        /data-tone="(?:warn|stop)"|banner-(?:warn|stop)|verdict-(?:warn|stop)|error-box|no-access-box/.test(html),
        false,
        'needs_target must render as a neutral info card, not a yellow warning or red error box',
      );

      // Must render clickable <button> chips for accessible channels & projects
      assert.ok(
        /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?#dev(?:(?!<\/button>)[\s\S])*?<\/button>/i.test(html),
        'needs_target must render a clickable #dev chip button',
      );
      assert.ok(
        /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?#genel(?:(?!<\/button>)[\s\S])*?<\/button>/i.test(html),
        'needs_target must render a clickable #genel chip button',
      );
      assert.ok(
        /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?@DEV(?:(?!<\/button>)[\s\S])*?<\/button>/i.test(html),
        'needs_target must render a clickable @DEV chip button',
      );
      assert.equal(
        html.includes('#yonetim') || html.includes('@SECRET'),
        false,
        'needs_target must only show chips from the user accessible channels/projects',
      );
    });

    it('test_k7_chip_insertion_and_updated_login_chat_and_v6_no_access_copy', async () => {
      // 1. Login page mentions Slack and Jira channels & projects
      const loginMod = await loadSrcModule('pages/Login.jsx');
      const Login = pickComponent(loginMod, ['Login']);
      const loginHtml = decodeHtmlEntities(renderToStaticMarkup(React.createElement(Login)));
      assert.ok(
        loginHtml.includes('Answers come only from channels and projects you can see'),
        'Login left panel must mention "Answers come only from channels and projects you can see"',
      );

      // 2. Chat page heading mentions Slack and Jira + empty state 7 protection cards
      const chatMod = await loadSrcModule('pages/Chat.jsx');
      const Chat = pickComponent(chatMod, ['Chat']);
      const chatHtml = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(Chat, {
            currentUser: {
              username: 'ali',
              name: 'Ali Kaya',
              role: 'user',
              slack_linked: true,
              jira_linked: true,
            },
          }),
        ),
      );
      assert.ok(
        chatHtml.includes("Ask about your team's Slack and Jira"),
        'Chat heading must read "Ask about your team\'s Slack and Jira"',
      );
      assert.ok(
        chatHtml.includes('How your question is protected'),
        'Empty chat view must display the "How your question is protected" 7-card section',
      );

      // 3. Chip click inserts #dev  / @DEV  cleanly
      const targetsMod = await loadSrcModule('targets.js');
      const insertChip = findChipInserter(targetsMod);
      if (insertChip) {
        assert.equal(insertChip('', '#dev'), '#dev ');
        assert.equal(insertChip('', '@DEV'), '@DEV ');
        const withExisting = insertChip('what happened this week?', '#dev');
        assert.ok(
          withExisting.includes('#dev ') && withExisting.includes('what happened this week?'),
          `Chip insertion should preserve existing question text, got "${withExisting}"`,
        );
      } else {
        const chatSrc = stripJsComments(
          fs.readFileSync(path.join(PAGES_DIR, 'Chat.jsx'), 'utf8'),
        );
        assert.ok(
          /needs_target/.test(chatSrc) && /on(?:Pick|Select|Insert|Chip)Target/i.test(chatSrc),
          'Chat.jsx must wire needs_target chip clicks to populate the question box',
        );
      }

      // 4. v6 refusal sentence comes directly from the server response
      const { ChatAnswerView } = await loadSrcModule('App.jsx');
      const v6Refusal = 'There is no channel or project you can ask about with this name.';
      const refusalHtml = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(ChatAnswerView, {
            answerData: {
              request_id: 'req-refusal-v6',
              status: 'no_access',
              answer: v6Refusal,
              sources: [],
              removed_messages: [],
              security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
            },
          }),
        ),
      );
      assert.ok(refusalHtml.includes('Access Restricted'), 'no_access must show Access Restricted heading');
      assert.ok(refusalHtml.includes(v6Refusal), 'no_access must display the v6 server refusal sentence');

      const customServerRefusal = 'Server-provided refusal sentence v6-check.';
      const customHtml = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(ChatAnswerView, {
            answerData: {
              request_id: 'req-refusal-custom',
              status: 'no_access',
              answer: customServerRefusal,
              sources: [],
              removed_messages: [],
              security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
            },
          }),
        ),
      );
      assert.ok(
        customHtml.includes(customServerRefusal),
        'no_access must render whatever refusal sentence the server returns, not a hardcoded v5 string',
      );
    });
  });

  describe('K8: Plain text rendering and XSS protection', () => {
    it('test_k8_all_user_answer_source_and_invite_text_is_escaped_as_plain_text', async () => {
      const { ChatAnswerView } = await loadSrcModule('App.jsx');
      const inviteMod = await loadSrcModule('pages/Invite.jsx');
      const Invite = pickComponent(inviteMod, ['Invite']);

      const xssAnswer =
        'Answer <script>alert("xss")</script> <img src="x" onerror="alert(1)"> <a href="https://evil.example">link</a>';
      const xssSourceText = 'Payload <img src=x onerror=alert(2)> <svg onload=alert(3)>';
      const xssAuthor = '<b>Mallory</b><script>evil()</script>';
      const xssChannel = 'dev<img src=x>';

      const answerHtml = renderToStaticMarkup(
        React.createElement(ChatAnswerView, {
          answerData: {
            request_id: 'req-xss-test',
            status: 'ok',
            answer: xssAnswer,
            sources: [
              {
                id: 'C01:1700000001.000100',
                source: 'slack',
                channel: xssChannel,
                author: xssAuthor,
                time: '2026-10-22T11:05:00+00:00',
                text: xssSourceText,
              },
              {
                id: 'jira:10001:DEV-99',
                source: 'jira',
                channel: 'DEV',
                author: xssAuthor,
                time: '2026-10-22T11:10:00+00:00',
                text: xssSourceText,
              },
            ],
            removed_messages: [
              {
                source: 'slack',
                channel: xssChannel,
                author: xssAuthor,
                time: '2026-10-22T11:12:00+00:00',
              },
            ],
            security: { blocked: 0, masked: 0, suspicious: 1, alarm: false },
          },
        }),
      );

      assert.equal(/<script\b/i.test(answerHtml), false, 'Raw <script> tag must never appear in chat answer HTML');
      assert.equal(/<img\b/i.test(answerHtml), false, 'Raw <img> tag must never appear in chat answer HTML');
      assert.equal(
        /<a\b[^>]*href="https:\/\/evil\.example"/i.test(answerHtml),
        false,
        'Links in answer text must never become clickable <a> tags',
      );
      assert.equal(
        /<[^>]+\bon(?:error|load)\s*=/i.test(answerHtml),
        false,
        'Inline event handlers must never appear on real HTML tags',
      );
      assert.ok(answerHtml.includes('&lt;script&gt;'), 'Escaped <script> text must remain visible as plain text');
      assert.ok(answerHtml.includes('&lt;img '), 'Escaped <img> text must remain visible as plain text');

      const inviteHtml = renderToStaticMarkup(
        React.createElement(Invite, {
          token: 'EXAMPLE-XSS-TOKEN',
          initialInvite: {
            username: 'ali',
            name: 'Ali <script>alert(9)</script> Kaya',
            expires_at: '2026-12-01T12:00:00+00:00',
          },
        }),
      );
      assert.equal(/<script\b/i.test(inviteHtml), false, 'Raw <script> tag must never appear in Invite HTML');
      assert.ok(inviteHtml.includes('&lt;script&gt;'), 'Invite name must be rendered as escaped plain text');
    });

    it('test_k8_no_dangerously_set_inner_html_or_raw_dom_html_injection_in_src', () => {
      const jsFiles = walkFiles(
        SRC_DIR,
        (_full, name) => /\.jsx?$/.test(name) && !PREVIEW_FILENAMES.has(name),
      );
      const offenders = [];
      for (const file of jsFiles) {
        const src = stripJsComments(fs.readFileSync(file, 'utf8'));
        if (
          /dangerouslySetInnerHTML|\.\s*innerHTML\s*=|\.\s*outerHTML\s*=|document\.write\s*\(|\beval\s*\(/.test(
            src,
          )
        ) {
          offenders.push(path.relative(WEB_DIR, file));
        }
      }
      assert.deepEqual(
        offenders,
        [],
        `Unsafe HTML injection APIs must never be used in web/src/: ${offenders.join(', ')}`,
      );
    });
  });

  describe('K9: Zero new dependencies, theme CSS tokens, and pure logic module isolation', () => {
    it('test_k9_no_new_dependencies_theme_variables_and_pure_logic_isolation', () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'package.json'), 'utf8'));
      assert.deepEqual(
        Object.keys(pkg.dependencies || {}).sort(),
        ['react', 'react-dom'],
        'No new runtime dependencies may be added to web/package.json',
      );
      assert.deepEqual(
        Object.keys(pkg.devDependencies || {}).sort(),
        [
          '@eslint/js',
          '@playwright/test',
          '@types/react',
          '@types/react-dom',
          '@vitejs/plugin-react',
          'eslint',
          'eslint-plugin-react-hooks',
          'eslint-plugin-react-refresh',
          'globals',
          'vite',
        ],
        'No new devDependencies may be added to web/package.json (except @playwright/test from S6-23)',
      );

      // Required pure logic files exist and stay React/JSX-free
      for (const rel of ['steps.js', 'connectErrors.js', 'targets.js']) {
        const full = path.join(SRC_DIR, rel);
        assert.ok(fs.existsSync(full), `Expected pure logic module web/src/${rel} to exist`);
        const src = fs.readFileSync(full, 'utf8');
        assert.equal(
          /from\s+['"]react(?:-dom)?['"]|\.jsx['"]/.test(src),
          false,
          `web/src/${rel} must not import React or JSX`,
        );
      }

      // No raw hex/rgb/hsl color literals outside web/src/theme.css in S5-06 files or CSS
      const cssFiles = walkFiles(
        SRC_DIR,
        (fullPath, name) =>
          name.endsWith('.css') && path.resolve(fullPath) !== path.resolve(THEME_CSS_PATH),
      );
      const s506UiFiles = [
        path.join(PAGES_DIR, 'Login.jsx'),
        path.join(PAGES_DIR, 'Invite.jsx'),
        path.join(PAGES_DIR, 'Chat.jsx'),
        path.join(COMPONENTS_DIR, 'ConnectCard.jsx'),
        path.join(COMPONENTS_DIR, 'TargetPicker.jsx'),
        path.join(COMPONENTS_DIR, 'TopBar.jsx'),
      ].filter((p) => fs.existsSync(p));

      const hexRe = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-zA-Z_-])/g;
      const funcRe = /\b(?:rgba?|hsla?)\s*\(/gi;
      const violations = [];

      for (const file of [...cssFiles, ...s506UiFiles]) {
        const raw = fs.readFileSync(file, 'utf8');
        const stripped = file.endsWith('.css') ? stripCssComments(raw) : stripJsComments(raw);
        const rel = path.relative(WEB_DIR, file);
        for (const m of stripped.matchAll(hexRe)) violations.push(`${rel}: ${m[0]}`);
        for (const m of stripped.matchAll(funcRe)) violations.push(`${rel}: ${m[0]}`);
      }

      assert.deepEqual(
        violations,
        [],
        `S5-06 UI and stylesheet files must use S5-05 theme.css CSS variables, not raw colors:\n${violations.join('\n')}`,
      );
    });
  });

  describe('K10: End-to-end mocked user journey (invite -> password -> Connect Slack/Jira -> #dev -> @DEV -> needs_target -> refusal)', () => {
    it('test_k10_e2e_user_journey_invite_connect_slack_jira_ask_needs_target_and_refusal', async () => {
      const api = await loadSrcModule('api.js');
      const { getCurrentUser, getChannels, askQuestion, ApiError } = api;
      const getInvite = findExportedFn(
        api,
        ['getInvite', 'fetchInvite', 'loadInvite', 'lookupInvite', 'checkInvite', 'verifyInvite'],
        /^(?:get|fetch|load|lookup|check|verify)Invite$/i,
      );
      const acceptInvite = findExportedFn(
        api,
        ['acceptInvite', 'completeInvite', 'activateInvite', 'submitInvite'],
        /^(?:accept|complete|activate|submit)Invite$/i,
      );
      const getJiraProjects = findExportedFn(
        api,
        ['getJiraProjects', 'fetchJiraProjects', 'listJiraProjects', 'getProjects'],
        /^(?:get|fetch|list)(?:Jira)?Projects$/i,
      );
      assert.ok(getInvite && acceptInvite && getJiraProjects, 'v6 API functions must be exported from api.js');

      const { stepsFromResponse } = await loadSrcModule('steps.js');
      const connectMod = await loadSrcModule('connectErrors.js');
      const parseConnectSearch = findConnectSearchParser(connectMod);
      const targetsMod = await loadSrcModule('targets.js');
      const filterProjects = findProjectFilter(targetsMod);
      const applyProject = findProjectSelectionApplier(targetsMod);
      const applyChannel = findChannelSelectionApplier(targetsMod);
      const tokenizeTargets = findTargetTokenizer(targetsMod);

      const Invite = pickComponent(await loadSrcModule('pages/Invite.jsx'), ['Invite']);
      const ConnectCard = pickComponent(await loadSrcModule('components/ConnectCard.jsx'), ['ConnectCard']);
      const TopBar = pickComponent(await loadSrcModule('components/TopBar.jsx'), ['TopBar']);
      const { ChatAnswerView } = await loadSrcModule('App.jsx');

      assert.ok(parseConnectSearch && filterProjects && applyProject && applyChannel && tokenizeTargets);

      // Stateful mock backend for the full user flow
      const state = {
        inviteToken: 'EXAMPLE-E2E-TOKEN-001',
        inviteUsed: false,
        signedIn: false,
        slackLinked: false,
        jiraLinked: false,
        endpointsHit: [],
      };

      const originalFetch = globalThis.fetch;
      try {
        globalThis.fetch = async (url, options = {}) => {
          const parsedUrl = new URL(url, 'http://localhost:8000');
          const pathname = parsedUrl.pathname;
          const method = (options.method || 'GET').toUpperCase();
          state.endpointsHit.push(`${method} ${pathname}`);

          if (method === 'GET' && pathname === `/api/invites/${state.inviteToken}`) {
            if (state.inviteUsed) {
              return {
                ok: false,
                status: 404,
                json: async () => ({ error: { code: 'INVITE_INVALID', message: 'Used.' } }),
              };
            }
            return {
              ok: true,
              status: 200,
              json: async () => ({
                username: 'ali',
                name: 'Ali Kaya',
                expires_at: '2026-12-01T12:00:00+00:00',
              }),
            };
          }

          if (method === 'POST' && pathname === `/api/invites/${state.inviteToken}/accept`) {
            const body = JSON.parse(options.body || '{}');
            if (!body.password || body.password.length < 12) {
              return {
                ok: false,
                status: 422,
                json: async () => ({
                  error: {
                    code: 'WEAK_PASSWORD',
                    message: 'Password must be at least 12 characters.',
                  },
                }),
              };
            }
            state.inviteUsed = true;
            state.signedIn = true;
            return { ok: true, status: 204 };
          }

          if (method === 'GET' && pathname === '/api/auth/me') {
            if (!state.signedIn) {
              return {
                ok: false,
                status: 401,
                json: async () => ({ error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }),
              };
            }
            return {
              ok: true,
              status: 200,
              json: async () => ({
                username: 'ali',
                name: 'Ali Kaya',
                role: 'user',
                slack_linked: state.slackLinked,
                jira_linked: state.jiraLinked,
              }),
            };
          }

          if (method === 'GET' && pathname === '/api/channels') {
            return {
              ok: true,
              status: 200,
              json: async () => ({ channels: state.slackLinked ? [{ name: 'dev' }] : [] }),
            };
          }

          if (method === 'GET' && pathname === '/api/jira/projects') {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                projects: state.jiraLinked ? [{ key: 'DEV', name: 'Development' }] : [],
              }),
            };
          }

          if (method === 'POST' && pathname === '/api/ask') {
            const { question } = JSON.parse(options.body || '{}');
            if (question.includes('#dev')) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  request_id: 'e2e-slack-1',
                  status: 'ok',
                  answer: 'In #dev the login page is ready.',
                  sources: [
                    {
                      id: 'C01:1700000001.000100',
                      source: 'slack',
                      channel: 'dev',
                      author: 'Deniz Aydın',
                      time: '2026-10-22T11:05:00+00:00',
                      text: 'Login page is ready.',
                    },
                  ],
                  removed_messages: [],
                  security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
                }),
              };
            }
            if (question.includes('@DEV')) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  request_id: 'e2e-jira-2',
                  status: 'ok',
                  answer: 'DEV-12 tracks the OAuth callback.',
                  sources: [
                    {
                      id: 'jira:10001:DEV-12',
                      source: 'jira',
                      channel: 'DEV',
                      author: 'Ayşe Yılmaz',
                      time: '2026-10-22T12:30:00+00:00',
                      text: 'Implement OAuth callback.',
                    },
                  ],
                  removed_messages: [],
                  security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
                }),
              };
            }
            if (question.includes('#secret') || question.includes('@OPS')) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  request_id: 'e2e-refused-4',
                  status: 'no_access',
                  answer: 'There is no channel or project you can ask about with this name.',
                  sources: [],
                  removed_messages: [],
                  security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
                }),
              };
            }
            return {
              ok: true,
              status: 200,
              json: async () => ({
                request_id: 'e2e-notarget-3',
                status: 'needs_target',
                answer: 'Which channel or project? Pick one with # or @.',
                sources: [],
                removed_messages: [],
                security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
              }),
            };
          }

          throw new Error(`Unexpected mocked fetch call: ${method} ${pathname}`);
        };

        // Step 1: Open invite link -> shows Ali Kaya, never leaks token
        const inviteInfo = await getInvite(state.inviteToken);
        const inviteHtml = decodeHtmlEntities(
          renderToStaticMarkup(
            React.createElement(Invite, { token: state.inviteToken, initialInvite: inviteInfo }),
          ),
        );
        assert.ok(inviteHtml.includes('Welcome, Ali Kaya'));
        assert.equal(inviteHtml.includes(state.inviteToken), false);

        // Step 2: Weak password gets 422, invite stays usable; strong password succeeds (204)
        await assert.rejects(
          () => acceptInvite(state.inviteToken, 'too-short'),
          (err) => err instanceof ApiError && err.status === 422 && err.code === 'WEAK_PASSWORD',
        );
        await acceptInvite(state.inviteToken, 'Valid-Strong-Password-EXAMPLE-2026');

        // Step 3: Signed in, neither Slack nor Jira connected -> ConnectCard shows both
        let user = await getCurrentUser();
        assert.equal(user.username, 'ali');
        assert.equal(user.slack_linked, false);
        assert.equal(user.jira_linked, false);
        const connectBothHtml = decodeHtmlEntities(
          renderToStaticMarkup(
            React.createElement(ConnectCard, {
              user,
              slackLinked: user.slack_linked,
              jiraLinked: user.jira_linked,
            }),
          ),
        );
        assert.ok(connectBothHtml.includes('Connect Slack') && connectBothHtml.includes('Connect Jira'));

        // Step 4: Connect Slack succeeds -> ?connected=slack banner; Connect Jira cancelled then succeeds
        const slackConnectedBanner = parseConnectSearch('?connected=slack');
        assert.ok(/slack/i.test(extractTextFromResult(slackConnectedBanner)));
        state.slackLinked = true;
        user = await getCurrentUser();

        const jiraRefusedBanner = parseConnectSearch('?connect_error=PROVIDER_REFUSED');
        assert.ok(
          extractTextFromResult(jiraRefusedBanner).includes(EXPECTED_CONNECT_ERRORS.PROVIDER_REFUSED),
        );
        const jiraConnectedBanner = parseConnectSearch('?connected=jira');
        assert.ok(/jira/i.test(extractTextFromResult(jiraConnectedBanner)));
        state.jiraLinked = true;
        user = await getCurrentUser();

        assert.equal(
          renderToStaticMarkup(
            React.createElement(ConnectCard, {
              user,
              slackLinked: user.slack_linked,
              jiraLinked: user.jira_linked,
            }),
          ).trim(),
          '',
          'Both providers linked -> ConnectCard hides',
        );
        const topBarHtml = decodeHtmlEntities(
          renderToStaticMarkup(React.createElement(TopBar, { user, activePage: 'chat' })),
        );
        assert.ok(topBarHtml.includes('Slack') && topBarHtml.includes('Jira'));

        // Step 5: Fetch targets and ask about #dev
        const channels = await getChannels();
        const projects = await getJiraProjects();
        const slackPrompt = `${applyChannel('#d', 'dev', 2)}summary`;
        assert.equal(slackPrompt, '#dev summary');

        const slackAnswer = await askQuestion(slackPrompt);
        assert.ok(stepsFromResponse(slackAnswer, null).every((s) => isPassed(s.state)));
        const slackHtml = decodeHtmlEntities(
          renderToStaticMarkup(
            React.createElement(ChatAnswerView, { answerData: slackAnswer, isAdmin: false }),
          ),
        );
        assert.ok(slackHtml.includes('All 7 safety checks passed'));
        assert.ok(slackHtml.includes('#dev'));
        assert.equal(slackHtml.includes('e2e-slack-1'), false, 'request_id hidden for non-admin');

        // Step 6: Pick @DEV via case-insensitive @d filter, ask about @DEV
        const matchedProjects = filterProjects(projects, 'd');
        assert.equal(matchedProjects[0].key, 'DEV');
        const jiraPrompt = `${applyProject('@d', matchedProjects[0].key, 2)}open issues`;
        assert.equal(jiraPrompt, '@DEV open issues');
        assert.equal(
          tokenizeTargets(jiraPrompt, channels, projects).find((s) => s.text === '@DEV')?.color,
          'blue',
        );

        const jiraAnswer = await askQuestion(jiraPrompt);
        const jiraHtml = decodeHtmlEntities(
          renderToStaticMarkup(
            React.createElement(ChatAnswerView, { answerData: jiraAnswer, isAdmin: false }),
          ),
        );
        assert.ok(jiraHtml.includes('DEV-12') && jiraHtml.includes('Ayşe Yılmaz'));
        assert.equal(jiraHtml.includes('#DEV'), false);

        // Step 7: Question without target -> needs_target neutral card with #dev and @DEV chips
        const noTargetAnswer = await askQuestion('What happened this week?');
        assert.equal(noTargetAnswer.status, 'needs_target');
        const noTargetSteps = stepsFromResponse(noTargetAnswer, null);
        assert.ok(noTargetSteps.slice(3).every((s) => isSkipped(s.state)));

        let noTargetHtml = decodeHtmlEntities(
          renderToStaticMarkup(
            React.createElement(ChatAnswerView, {
              answerData: noTargetAnswer,
              channels,
              projects,
              onPickTarget: () => {},
              onSelectTarget: () => {},
            }),
          ),
        );
        if (!noTargetHtml.includes('#dev')) {
          noTargetHtml = decodeHtmlEntities(
            renderToStaticMarkup(
              React.createElement(ChatAnswerView, {
                answerData: noTargetAnswer,
                channels: channels.map((c) => c.name),
                projects,
                onPickTarget: () => {},
                onSelectTarget: () => {},
              }),
            ),
          );
        }
        assert.ok(noTargetHtml.includes('Which channel or project? Pick one with # or @.'));
        assert.equal(noTargetHtml.includes('role="alert"'), false);
        assert.ok(noTargetHtml.includes('#dev') && noTargetHtml.includes('@DEV'));

        // Step 8: Question with unauthorized target -> highlighted red, server returns v6 no_access
        assert.equal(
          tokenizeTargets('#secret summary', channels, projects).find((s) => s.text === '#secret')?.color,
          'red',
        );
        const refusedAnswer = await askQuestion('#secret summary');
        assert.equal(refusedAnswer.status, 'no_access');
        const refusedSteps = stepsFromResponse(refusedAnswer, null);
        assert.ok(isStopped(refusedSteps[1].state));
        assert.ok(refusedSteps.slice(2).every((s) => isSkipped(s.state)));

        const refusedHtml = decodeHtmlEntities(
          renderToStaticMarkup(
            React.createElement(ChatAnswerView, { answerData: refusedAnswer, isAdmin: false }),
          ),
        );
        assert.ok(refusedHtml.includes('Access Restricted'));
        assert.ok(
          refusedHtml.includes('There is no channel or project you can ask about with this name.'),
        );
        assert.equal(refusedHtml.includes(SECRET_ALARM_WARNING), false);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });
});
