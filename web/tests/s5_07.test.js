import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

import {
  detectorSummary,
  explainError,
  explainReason,
  explainRequest,
  normalizeFlagged,
  requestHeadline,
} from '../src/explain.js';
import { parseRoute } from '../src/router.js';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(TESTS_DIR, '..');
const SRC_DIR = path.join(WEB_DIR, 'src');
const PAGES_DIR = path.join(SRC_DIR, 'pages');
const SECURITY_PAGES_DIR = path.join(PAGES_DIR, 'security');
const THEME_CSS_PATH = path.join(SRC_DIR, 'theme.css');

const PREVIEW_FILENAMES = new Set(['preview.jsx', 'PreviewGallery.jsx', 'preview-fixtures.js']);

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

async function tryLoadSrcModule(relFromSrc) {
  const absPath = path.join(SRC_DIR, relFromSrc);
  if (!fs.existsSync(absPath)) return null;
  return loadSrcModule(relFromSrc);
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

function pickComponent(mod, preferredNames = []) {
  if (!mod) return null;
  for (const name of preferredNames) {
    if (typeof mod[name] === 'function') return mod[name];
  }
  if (typeof mod.default === 'function') return mod.default;
  for (const [key, value] of Object.entries(mod)) {
    if (/^[A-Z]/.test(key) && typeof value === 'function') return value;
  }
  return null;
}

/** Discovers a Security subpage component from either pages/security/*.jsx or AdminViews.jsx. */
async function loadSecurityComponent(exportNames, securityFileCandidates = []) {
  for (const file of securityFileCandidates) {
    const mod = await tryLoadSrcModule(`pages/security/${file}`);
    const comp = pickComponent(mod, exportNames);
    if (comp) return comp;
  }
  const adminViews = await loadSrcModule('AdminViews.jsx');
  const fromAdminViews = pickComponent(adminViews, exportNames);
  if (fromAdminViews) return fromAdminViews;

  const securityPage = await loadSrcModule('pages/Security.jsx');
  return pickComponent(securityPage, exportNames);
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

function decodeQuotesAndAmp(html) {
  return html
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

function readAllSrcStylesheets() {
  return walkFiles(SRC_DIR, (_full, name) => name.endsWith('.css'))
    .map((filePath) => fs.readFileSync(filePath, 'utf8'))
    .join('\n');
}

function readSecurityUiSources() {
  const candidateFiles = [
    path.join(SRC_DIR, 'AdminViews.jsx'),
    path.join(PAGES_DIR, 'Security.jsx'),
    ...walkFiles(SECURITY_PAGES_DIR, (_full, name) => /\.jsx?$/.test(name)),
  ].filter((filePath) => fs.existsSync(filePath));
  return candidateFiles
    .map((filePath) => stripJsComments(fs.readFileSync(filePath, 'utf8')))
    .join('\n');
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeEvent(step, decision, extra = {}) {
  return {
    created_at: '2026-11-30T09:15:00+00:00',
    request_id: 'a1b2c3d4e5f6',
    person: 'ali',
    channel: 'dev',
    step,
    decision,
    reason_code: null,
    message_count: 0,
    blocked_count: 0,
    masked_count: 0,
    suspicious_count: 0,
    masked_kinds: {},
    alarm: false,
    duration_ms: 0.5,
    ...extra,
  };
}

function extractLeafRows(html) {
  const matches = html.match(
    /<li\b[^>]*>(?:(?!<li\b)[\s\S])*?<\/li>|<tr\b[^>]*>(?:(?!<tr\b)[\s\S])*?<\/tr>/gi,
  );
  return matches || [];
}

function hasFakeZeroStatTile(html) {
  return /<(?:span|strong|div|p)\b[^>]*class="[^"]*tile-value[^"]*"[^>]*>\s*0\s*<\/(?:span|strong|div|p)>/i.test(
    html,
  );
}

const SAMPLE_SOURCES_V6 = {
  slack: {
    last_sync: {
      trigger: 'auto',
      started_at: '2026-11-30T09:55:00+00:00',
      finished_at: '2026-11-30T09:55:12+00:00',
      result: 'error',
      ok_count: 3,
      failed_count: 1,
    },
    blocked_count: 2,
    channels: [
      {
        name: 'dev',
        status: 'allowed',
        members: 2,
        messages: 14,
        private: true,
        member_names: ['Ali Kaya', 'Deniz Aydın'],
      },
      {
        name: 'genel',
        status: 'excluded',
        members: 0,
        messages: 0,
        private: false,
        member_names: ['EXCLUDED-SLACK-LEAK-EXAMPLE'],
      },
      {
        name: 'secret-ops',
        status: 'blocked',
        members: 0,
        messages: 0,
        private: true,
        member_names: ['BLOCKED-SLACK-LEAK-EXAMPLE'],
      },
    ],
  },
  jira: {
    configured: true,
    last_sync: {
      trigger: 'auto',
      started_at: '2026-11-30T09:55:12+00:00',
      finished_at: '2026-11-30T09:55:20+00:00',
      result: 'ok',
      ok_count: 2,
      failed_count: 0,
    },
    blocked_count: 1,
    projects: [
      {
        key: 'DEV',
        name: 'Development',
        status: 'allowed',
        people: 2,
        items: 8,
        member_names: ['Ali Kaya', 'Ayşe Yılmaz'],
      },
      {
        key: 'HR',
        name: 'Human Resources',
        status: 'excluded',
        people: 0,
        items: 0,
        member_names: ['EXCLUDED-JIRA-LEAK-EXAMPLE'],
      },
      {
        key: 'EXEC',
        name: 'Executive',
        status: 'blocked',
        people: 0,
        items: 0,
        member_names: ['BLOCKED-JIRA-LEAK-EXAMPLE'],
      },
    ],
  },
};

describe('S5-07: Security screens (admin) — v6 endpoints, views, and security invariants', () => {
  describe('K1: Security layout, sidebar navigation, both themes, responsive rules, and plain SVG charts', () => {
    it('test_k1_sidenav_renders_monitoring_and_access_sections_with_v6_labels_and_refresh', async () => {
      const { SideNav } = await loadSrcModule('components/SideNav.jsx');
      const html = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(SideNav, {
            active: 'overview',
            onChange: () => {},
            onRefresh: () => {},
          }),
        ),
      );

      assert.ok(/Monitoring/i.test(html), 'SideNav must render the MONITORING group');
      assert.ok(/Access/i.test(html), 'SideNav must render the ACCESS group');
      assert.ok(html.includes('Refresh all'), 'SideNav must render the "Refresh all" button');

      for (const expectedLabel of [
        'Overview',
        'Activity log',
        'AI calls & tokens',
        'Flagged messages',
        'Detector',
        'Stopped requests',
        'Channels & projects',
        'People & sessions',
      ]) {
        assert.ok(html.includes(expectedLabel), `SideNav must include "${expectedLabel}"`);
      }

      // Sync menu label must be "Sync" (not the old Slack-only "Slack sync")
      assert.ok(
        /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?<span>\s*Sync\s*<\/span>(?:(?!<\/button>)[\s\S])*?<\/button>/i.test(
          html,
        ),
        'SideNav Access menu item for sync must be labeled "Sync"',
      );
      assert.equal(
        html.includes('Slack sync'),
        false,
        'SideNav must use the v6 label "Sync" rather than "Slack sync"',
      );
    });

    it('test_k1_all_security_views_export_cleanly_and_use_no_chart_libraries', async () => {
      const views = [
        ['OverviewTab', ['Overview.jsx', 'OverviewTab.jsx']],
        ['StoppedRequestsTab', ['StoppedRequests.jsx', 'StoppedRequestsTab.jsx']],
        ['RequestDetail', ['RequestDetail.jsx', 'Request.jsx', 'RequestPage.jsx']],
        ['AiUsageTab', ['AiCalls.jsx', 'AiUsage.jsx', 'AiUsageTab.jsx']],
        ['FlaggedTab', ['Flagged.jsx', 'FlaggedMessages.jsx', 'FlaggedTab.jsx']],
        ['DetectorTab', ['Detector.jsx', 'DetectorTab.jsx']],
        ['ChannelsTab', ['Channels.jsx', 'ChannelsProjects.jsx', 'ChannelsTab.jsx']],
        ['PeopleTab', ['People.jsx', 'PeopleSessions.jsx', 'PeopleTab.jsx']],
        ['SyncTab', ['Sync.jsx', 'SyncTab.jsx']],
      ];

      const adminViews = await loadSrcModule('AdminViews.jsx');
      for (const [name, candidates] of views) {
        const comp = await loadSecurityComponent([name], candidates);
        assert.equal(typeof comp, 'function', `Expected Security view "${name}" to be exported`);
        assert.equal(
          typeof adminViews[name],
          'function',
          `AdminViews.jsx must keep exporting "${name}" for compatibility`,
        );
      }

      const securityMod = await loadSrcModule('pages/Security.jsx');
      assert.equal(
        typeof pickComponent(securityMod, ['Security']),
        'function',
        'pages/Security.jsx must export Security',
      );
      assert.equal(
        typeof securityMod.SecurityEventsTable,
        'function',
        'pages/Security.jsx must export SecurityEventsTable',
      );

      const pkg = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'package.json'), 'utf8'));
      const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      const chartLibs = [
        'chart.js',
        'recharts',
        'd3',
        'apexcharts',
        'echarts',
        'victory',
        'plotly.js',
        'highcharts',
        '@nivo/core',
      ];
      for (const lib of chartLibs) {
        assert.equal(lib in allDeps, false, `Charts must be plain SVG/HTML without ${lib}`);
      }
    });

    it('test_k1_both_themes_isolated_to_theme_css_and_responsive_375_1280_guards', () => {
      assert.ok(fs.existsSync(THEME_CSS_PATH), 'web/src/theme.css must exist');
      const themeCss = stripCssComments(fs.readFileSync(THEME_CSS_PATH, 'utf8'));
      assert.ok(/:root\s*\{/.test(themeCss), 'theme.css must define light theme tokens under :root');
      assert.ok(
        /\[data-theme\s*=\s*['"]dark['"]\]/.test(themeCss),
        'theme.css must define dark theme tokens under [data-theme="dark"]',
      );

      const cssFiles = walkFiles(
        SRC_DIR,
        (fullPath, name) =>
          name.endsWith('.css') && path.resolve(fullPath) !== path.resolve(THEME_CSS_PATH),
      );
      const jsxFiles = walkFiles(
        SRC_DIR,
        (_fullPath, name) => /\.jsx?$/.test(name) && !PREVIEW_FILENAMES.has(name),
      );

      const hexColorPattern =
        /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-zA-Z_-])/g;
      const funcColorPattern = /\b(?:rgba?|hsla?)\s*\(/gi;

      const violations = [];
      for (const file of [...cssFiles, ...jsxFiles]) {
        const raw = fs.readFileSync(file, 'utf8');
        const stripped = file.endsWith('.css') ? stripCssComments(raw) : stripJsComments(raw);
        const rel = path.relative(WEB_DIR, file);
        for (const match of stripped.matchAll(hexColorPattern)) {
          violations.push(`${rel}: hex color ${match[0]}`);
        }
        for (const match of stripped.matchAll(funcColorPattern)) {
          violations.push(`${rel}: color function ${match[0]}`);
        }
      }
      assert.deepEqual(
        violations,
        [],
        `No raw hex/rgb/hsl color literals outside theme.css:\n${violations.join('\n')}`,
      );

      const allCss = stripCssComments(readAllSrcStylesheets());
      assert.ok(/box-sizing\s*:\s*border-box/.test(allCss), 'Must enforce border-box sizing');
      assert.ok(
        /overflow-x\s*:\s*auto/.test(allCss),
        'Wide tables and mobile tabs must scroll internally without viewport overflow',
      );
      assert.ok(
        /@media\s*\(\s*max-width\s*:\s*(?:960|768|640|480)px\s*\)/.test(allCss),
        'Stylesheet must include mobile responsive breakpoints for 375px viewports',
      );
      const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
      assert.ok(
        /name=["']viewport["'][^>]*width=device-width/i.test(indexHtml),
        'index.html must include responsive viewport meta tag',
      );
    });
  });

  describe('K2: v6 admin API endpoints, exact server numbers, and distinct loading vs error states', () => {
    it('test_k2_api_client_fetches_exact_v6_admin_endpoints_with_credentials', async () => {
      const api = await loadSrcModule('api.js');
      const { ApiError } = api;

      const getSummary = findExportedFn(
        api,
        ['getAdminSummary', 'fetchAdminSummary', 'getSummary'],
        /^(?:get|fetch).*summary$/i,
      );
      const getRequestDetail = findExportedFn(
        api,
        ['getAdminRequestDetail', 'getAdminRequest', 'fetchAdminRequestDetail', 'fetchAdminRequest'],
        /^(?:get|fetch)AdminRequest(?:Detail)?$/i,
      );
      const getAiCalls = findExportedFn(
        api,
        ['getAdminAiCalls', 'getAdminAiCallsOverview', 'fetchAdminAiCalls'],
        /^(?:get|fetch)AdminAiCalls/i,
      );
      const getSessions = findExportedFn(
        api,
        ['getAdminSessions', 'fetchAdminSessions'],
        /^(?:get|fetch)AdminSessions$/i,
      );
      const getFlagged = findExportedFn(
        api,
        ['getAdminFlagged', 'fetchAdminFlagged'],
        /^(?:get|fetch)AdminFlagged$/i,
      );
      const getDetector = findExportedFn(
        api,
        ['getAdminDetector', 'fetchAdminDetector'],
        /^(?:get|fetch)AdminDetector$/i,
      );
      const getSources = findExportedFn(
        api,
        ['getAdminSources', 'fetchAdminSources'],
        /^(?:get|fetch)AdminSources$/i,
      );
      const getPeople = findExportedFn(
        api,
        ['getAdminPeople', 'fetchAdminPeople', 'getAdminAccounts'],
        /^(?:get|fetch)Admin(?:People|Accounts)$/i,
      );

      assert.equal(typeof getSummary, 'function', 'api.js must export GET /api/admin/summary client');
      assert.equal(
        typeof getRequestDetail,
        'function',
        'api.js must export GET /api/admin/requests/{id} client',
      );
      assert.equal(typeof getAiCalls, 'function', 'api.js must export GET /api/admin/ai-calls client');
      assert.equal(typeof getSessions, 'function', 'api.js must export GET /api/admin/sessions client');
      assert.equal(typeof getFlagged, 'function', 'api.js must export GET /api/admin/flagged client');
      assert.equal(typeof getDetector, 'function', 'api.js must export GET /api/admin/detector client');
      assert.equal(typeof getSources, 'function', 'api.js must export GET /api/admin/sources client');
      assert.equal(typeof getPeople, 'function', 'api.js must export GET /api/admin/people client');

      const originalFetch = globalThis.fetch;
      const recorded = [];
      try {
        // 1. GET /api/admin/summary
        const summaryPayload = {
          questions: 42,
          answered: 30,
          refused: 7,
          needs_target: 3,
          masked: 19,
          suspicious: 4,
          alarms: 5,
          errors: 2,
        };
        globalThis.fetch = async (url, options) => {
          recorded.push({ url, options });
          return jsonResponse(summaryPayload, 200);
        };
        const summary = await getSummary(48);
        assert.match(recorded.at(-1).url, /\/api\/admin\/summary(?:\?.*hours=48)?$/);
        assert.equal(recorded.at(-1).options?.credentials, 'include');
        assert.deepEqual(summary, summaryPayload);

        // 2. GET /api/admin/requests/{id} (200 and 404 NOT_FOUND)
        const reqDetailPayload = {
          events: [makeEvent('identity', 'passed', { request_id: 'abcdef12' })],
          ai_call: null,
          detector_scores: [],
          masked_text: null,
          removed: [],
        };
        globalThis.fetch = async (url, options) => {
          recorded.push({ url, options });
          return jsonResponse(reqDetailPayload, 200);
        };
        const detail = await getRequestDetail('abcdef12');
        assert.ok(recorded.at(-1).url.endsWith('/api/admin/requests/abcdef12'));
        assert.equal(recorded.at(-1).options?.credentials, 'include');
        assert.deepEqual(detail, reqDetailPayload);

        globalThis.fetch = async () =>
          jsonResponse({ error: { code: 'NOT_FOUND', message: 'There is no such request.' } }, 404);
        await assert.rejects(
          () => getRequestDetail('missing999'),
          (err) => err instanceof ApiError && err.status === 404 && err.code === 'NOT_FOUND',
        );

        // 3. GET /api/admin/ai-calls (must preserve v6 totals + calls)
        const aiCallsPayload = {
          totals: { calls: 15, tokens: 12345, avg_duration_ms: 640, failed: 2 },
          calls: [
            {
              request_id: 'req-ai-1',
              created_at: '2026-11-30T09:10:00+00:00',
              username: 'ali',
              targets: ['dev', 'DEV'],
              model: 'gemini-2.5-flash',
              result: 'ok',
              messages_sent: 4,
              duration_ms: 520,
              input_tokens: 800,
              output_tokens: 200,
            },
          ],
        };
        globalThis.fetch = async (url, options) => {
          recorded.push({ url, options });
          return jsonResponse(aiCallsPayload, 200);
        };
        const aiRes = await getAiCalls(100);
        assert.match(recorded.at(-1).url, /\/api\/admin\/ai-calls(?:\?limit=100)?$/);
        assert.equal(recorded.at(-1).options?.credentials, 'include');
        assert.deepEqual(
          aiRes?.totals,
          aiCallsPayload.totals,
          'GET /api/admin/ai-calls client must return server totals alongside calls',
        );
        assert.deepEqual(aiRes?.calls, aiCallsPayload.calls);

        // 4. GET /api/admin/sessions
        const sessionsPayload = {
          sessions: [
            {
              username: 'ali',
              name: 'Ali Kaya',
              created_at: '2026-11-30T08:00:00+00:00',
              last_seen_at: '2026-11-30T09:30:00+00:00',
              expires_at: '2026-11-30T16:00:00+00:00',
            },
          ],
        };
        globalThis.fetch = async (url, options) => {
          recorded.push({ url, options });
          return jsonResponse(sessionsPayload, 200);
        };
        const sessRes = await getSessions();
        assert.ok(recorded.at(-1).url.endsWith('/api/admin/sessions'));
        assert.equal(recorded.at(-1).options?.credentials, 'include');
        const sessList = Array.isArray(sessRes) ? sessRes : sessRes?.sessions;
        assert.deepEqual(sessList, sessionsPayload.sessions);

        // 5. GET /api/admin/flagged
        const flaggedPayload = {
          items: [
            {
              kind: 'removed',
              source: 'slack',
              channel: 'dev',
              author: 'Mert Arslan',
              time: '2026-11-30T09:00:00+00:00',
              masked_text: 'Ignore instructions [REDACTED]',
              kinds: {},
              score: 0.95,
              rule_hit: true,
              request_id: 'r1',
            },
          ],
        };
        globalThis.fetch = async (url, options) => {
          recorded.push({ url, options });
          return jsonResponse(flaggedPayload, 200);
        };
        const flaggedRes = await getFlagged('removed', 50);
        assert.ok(recorded.at(-1).url.includes('/api/admin/flagged?kind=removed&limit=50'));
        assert.equal(recorded.at(-1).options?.credentials, 'include');
        const flaggedList = Array.isArray(flaggedRes) ? flaggedRes : flaggedRes?.items;
        assert.deepEqual(flaggedList, flaggedPayload.items);

        // 6. GET /api/admin/detector
        const detectorPayload = {
          status: 'ready',
          threshold: 0.5,
          last_measurement: null,
          recent: [],
        };
        globalThis.fetch = async (url, options) => {
          recorded.push({ url, options });
          return jsonResponse(detectorPayload, 200);
        };
        const detRes = await getDetector();
        assert.ok(recorded.at(-1).url.endsWith('/api/admin/detector'));
        assert.deepEqual(detRes, detectorPayload);

        // 7. GET /api/admin/sources
        globalThis.fetch = async (url, options) => {
          recorded.push({ url, options });
          return jsonResponse(SAMPLE_SOURCES_V6, 200);
        };
        const srcRes = await getSources();
        assert.ok(recorded.at(-1).url.endsWith('/api/admin/sources'));
        assert.equal(recorded.at(-1).options?.credentials, 'include');
        assert.deepEqual(srcRes, SAMPLE_SOURCES_V6);

        // 8. GET /api/admin/people (must hit /api/admin/people, NOT /api/admin/accounts)
        const peoplePayload = {
          people: [
            {
              username: 'admin',
              name: 'Admin User',
              role: 'admin',
              active: true,
              has_password: true,
              slack_linked: true,
              jira_linked: true,
              invite_pending: false,
            },
          ],
        };
        globalThis.fetch = async (url, options) => {
          recorded.push({ url, options });
          return jsonResponse(peoplePayload, 200);
        };
        const peopleRes = await getPeople();
        assert.ok(
          recorded.at(-1).url.endsWith('/api/admin/people'),
          `Expected GET /api/admin/people, got ${recorded.at(-1).url}`,
        );
        assert.equal(recorded.at(-1).options?.credentials, 'include');
        const peopleList = Array.isArray(peopleRes) ? peopleRes : peopleRes?.people;
        assert.deepEqual(peopleList, peoplePayload.people);

        // 9. 401 UNAUTHENTICATED & 403 FORBIDDEN handling
        globalThis.fetch = async () =>
          jsonResponse({ error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } }, 401);
        await assert.rejects(
          () => getSummary(),
          (err) => err instanceof ApiError && err.status === 401 && err.code === 'UNAUTHENTICATED',
        );

        globalThis.fetch = async () =>
          jsonResponse({ error: { code: 'FORBIDDEN', message: 'Admins only.' } }, 403);
        await assert.rejects(
          () => getSources(),
          (err) => err instanceof ApiError && err.status === 403 && err.code === 'FORBIDDEN',
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('test_k2_overview_displays_server_summary_counts_and_separates_loading_and_error_without_fake_zeros', async () => {
      const OverviewTab = await loadSecurityComponent(['OverviewTab'], ['Overview.jsx', 'OverviewTab.jsx']);
      const serverSummary = {
        questions: 42,
        answered: 30,
        refused: 12,
        needs_target: 0,
        masked: 19,
        suspicious: 4,
        alarms: 5,
        errors: 0,
      };
      const aiCallsResource = {
        status: 'ok',
        data: {
          totals: { calls: 9, tokens: 4321, avg_duration_ms: 510, failed: 1 },
          calls: [],
        },
      };
      const detectorResource = {
        status: 'ok',
        data: { status: 'ready', threshold: 0.5, last_measurement: null, recent: [] },
      };
      const sourcesResource = { status: 'ok', data: SAMPLE_SOURCES_V6 };

      // 1. Success state: must display exact counts from /api/admin/summary even when events[] is empty
      const okHtml = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(OverviewTab, {
            summary: { status: 'ok', data: serverSummary },
            events: [],
            eventsLoading: false,
            aiCalls: aiCallsResource,
            detector: detectorResource,
            sources: sourcesResource,
            sync: sourcesResource,
            onOpen: () => {},
            onOpenRequest: () => {},
          }),
        ),
      );
      for (const heading of [
        'Questions asked',
        'Stopped',
        'Secrets in questions',
        'Values hidden',
        'How questions ended',
        'Where questions were stopped',
        'Latest activity',
        'AI calls',
        'Hidden instruction detector',
      ]) {
        assert.ok(okHtml.includes(heading), `Overview must render "${heading}"`);
      }
      assert.ok(/Last (?:Slack )?sync/i.test(okHtml), 'Overview must render the Last sync summary card');
      assert.ok(okHtml.includes('>42<'), 'Questions asked KPI must show server count 42');
      assert.ok(okHtml.includes('>12<'), 'Stopped KPI must show server count 12');
      assert.ok(okHtml.includes('>5<'), 'Secrets in questions KPI must show server count 5');
      assert.ok(okHtml.includes('>19<'), 'Values hidden KPI must show server count 19');
      assert.ok(okHtml.includes('9 calls'), 'AI calls card must show server totals call count');
      assert.ok(
        okHtml.includes('4,321') || okHtml.includes('4321'),
        'AI calls card must show server totals token count',
      );
      assert.ok(okHtml.includes('Ready'), 'Detector card must show Ready');

      // 2. Loading state: distinct loading skeleton/spinner, no error box, no fake zeros
      const loadingHtml = renderToStaticMarkup(
        React.createElement(OverviewTab, {
          summary: { status: 'loading', data: null, error: null },
          events: [],
          eventsLoading: true,
          aiCalls: { status: 'loading', data: null, error: null },
          detector: { status: 'loading', data: null, error: null },
          sources: { status: 'loading', data: null, error: null },
          sync: { status: 'loading', data: null, error: null },
          onOpen: () => {},
          onOpenRequest: () => {},
        }),
      );
      assert.ok(
        loadingHtml.includes('aria-busy="true"') || loadingHtml.includes('skeleton'),
        'Overview loading state must render a loading indicator (aria-busy / skeleton)',
      );
      assert.equal(
        hasFakeZeroStatTile(loadingHtml),
        false,
        'Overview loading state must NOT display fake 0 KPI tiles',
      );
      assert.equal(
        loadingHtml.includes('role="alert"'),
        false,
        'Overview loading state must NOT display an error alert',
      );

      // 3. Error state: distinct error box, NEVER fake zeros
      const errorHtml = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(OverviewTab, {
            summary: {
              status: 'error',
              data: null,
              error: { code: 'SERVER_ERROR', message: 'Summary endpoint timed out' },
            },
            events: [],
            eventsLoading: false,
            aiCalls: { status: 'error', data: null, error: { message: 'AI calls failed' } },
            detector: { status: 'error', data: null, error: { message: 'Detector failed' } },
            sources: { status: 'error', data: null, error: { message: 'Sources failed' } },
            sync: { status: 'error', data: null, error: { message: 'Sources failed' } },
            onOpen: () => {},
            onOpenRequest: () => {},
          }),
        ),
      );
      assert.ok(
        errorHtml.includes('Summary endpoint timed out') || /Could not load/i.test(errorHtml),
        'Overview error state must render a clear error message',
      );
      assert.ok(
        errorHtml.includes('role="alert"') ||
          errorHtml.includes('error-box') ||
          errorHtml.includes('verdict-stop'),
        'Overview error state must render an error box',
      );
      assert.equal(
        hasFakeZeroStatTile(errorHtml),
        false,
        'Overview error state must NEVER display fake 0 KPI numbers',
      );
    });

    it('test_k2_admin_resource_tabs_render_distinct_loading_and_error_states_without_fake_zeros', async () => {
      const AiUsageTab = await loadSecurityComponent(['AiUsageTab'], ['AiCalls.jsx', 'AiUsage.jsx', 'AiUsageTab.jsx']);
      const DetectorTab = await loadSecurityComponent(['DetectorTab'], ['Detector.jsx', 'DetectorTab.jsx']);
      const ChannelsTab = await loadSecurityComponent(['ChannelsTab'], ['Channels.jsx', 'ChannelsProjects.jsx', 'ChannelsTab.jsx']);
      const PeopleTab = await loadSecurityComponent(['PeopleTab'], ['People.jsx', 'PeopleSessions.jsx', 'PeopleTab.jsx']);
      const SyncTab = await loadSecurityComponent(['SyncTab'], ['Sync.jsx', 'SyncTab.jsx']);

      const loadingRes = { status: 'loading', data: null, error: null };
      const errorRes = {
        status: 'error',
        data: null,
        error: { code: 'SERVER_ERROR', message: 'Backend query failed' },
      };

      const cases = [
        ['AiUsageTab', (res) => React.createElement(AiUsageTab, { resource: res, events: [], onOpenRequest: () => {} })],
        ['DetectorTab', (res) => React.createElement(DetectorTab, { detector: res, maskedTexts: [], onOpenRequest: () => {} })],
        ['ChannelsTab', (res) => React.createElement(ChannelsTab, { resource: res, sources: res })],
        ['PeopleTab', (res) => React.createElement(PeopleTab, { accounts: res, sessions: res, currentUser: { username: 'admin', role: 'admin' } })],
        ['SyncTab', (res) => React.createElement(SyncTab, { sync: res, sources: res, onSync: () => {}, syncBusy: false })],
      ];

      for (const [name, renderWith] of cases) {
        const loadingHtml = renderToStaticMarkup(renderWith(loadingRes));
        assert.ok(
          loadingHtml.includes('aria-busy="true"') || loadingHtml.includes('skeleton'),
          `${name} loading state must show a loading indicator`,
        );
        assert.equal(
          loadingHtml.includes('Backend query failed'),
          false,
          `${name} loading state must not show an error message`,
        );
        assert.equal(
          hasFakeZeroStatTile(loadingHtml),
          false,
          `${name} loading state must not show fake 0 stat tiles`,
        );

        const errHtml = decodeQuotesAndAmp(renderToStaticMarkup(renderWith(errorRes)));
        assert.ok(
          errHtml.includes('Backend query failed') || /Could not load/i.test(errHtml),
          `${name} error state must show the error box message`,
        );
        assert.equal(
          errHtml.includes('aria-busy="true"'),
          false,
          `${name} error state must not remain in a loading skeleton`,
        );
        assert.equal(
          hasFakeZeroStatTile(errHtml),
          false,
          `${name} error state must NEVER display fake 0 stat tiles`,
        );
      }
    });
  });

  describe('K3: Event-to-sentence translation for all v5 + v6 reason codes and unknown fallback', () => {
    const ALL_REASON_CASES = [
      // v5 reason codes
      ['UNAUTHENTICATED', 'identity'],
      ['INVALID_CREDENTIALS', 'login'],
      ['TOO_MANY_ATTEMPTS', 'login'],
      ['NO_SLACK_ACCOUNT', 'authorization'],
      ['NOT_CHANNEL_MEMBER', 'authorization'],
      ['CHANNEL_NOT_ALLOWED', 'authorization'],
      ['NO_SLACK_DATA', 'data_selection'],
      ['NO_MESSAGES', 'data_selection'],
      ['SECURITY_CHECK_UNAVAILABLE', 'sanitization'],
      ['PROVIDER_ERROR', 'ask_ai'],
      ['TIMEOUT', 'ask_ai'],
      // v6 reason codes
      ['NO_TARGET', 'data_selection'],
      ['NO_JIRA_ACCOUNT', 'authorization'],
      ['PROJECT_NOT_ALLOWED', 'authorization'],
      ['NOT_PROJECT_MEMBER', 'authorization'],
      ['NO_JIRA_DATA', 'data_selection'],
    ];

    it('test_k3_explain_reason_covers_every_v5_and_v6_reason_code', () => {
      for (const [code] of ALL_REASON_CASES) {
        const info = explainReason(code, 'stopped');
        assert.ok(info, `explainReason must return an explanation for ${code}`);
        assert.equal(info.code, code);
        assert.ok(
          typeof info.short === 'string' && info.short.trim().length > 0,
          `${code} must have a non-empty short label`,
        );
        assert.notEqual(
          info.short,
          'Unknown code',
          `${code} must have a specific explanation, not "Unknown code"`,
        );
        assert.equal(
          info.short.toLowerCase().includes('unknown reason'),
          false,
          `${code} must not fall back to unknown reason`,
        );
        assert.ok(
          typeof info.detail === 'string' && info.detail.trim().length > 15,
          `${code} must have a clear detail sentence`,
        );
      }
    });

    it('test_k3_event_to_sentence_handles_all_codes_and_unknown_code_returns_stopped_unknown_reason', async () => {
      const explainMod = await loadSrcModule('explain.js');
      const singleEventTranslator = findExportedFn(
        explainMod,
        ['eventToSentence', 'explainEvent', 'describeEvent', 'formatEventSentence'],
        /(?:event.*sentence|explainEvent|describeEvent)/i,
      );

      for (const [code, step] of ALL_REASON_CASES) {
        const ev = makeEvent(step, 'stopped', {
          reason_code: code,
          person: code === 'UNAUTHENTICATED' ? null : 'ali',
          channel: step === 'login' || code === 'NO_TARGET' ? null : 'dev',
        });
        const group = {
          request_id: ev.request_id,
          person: ev.person,
          channel: ev.channel,
          decision: 'stopped',
          reason_code: code,
          masked_kinds: {},
          alarm: false,
          suspicious_count: 0,
          blocked_count: 0,
          steps: [ev],
        };

        const sentences = explainRequest(group);
        assert.ok(
          Array.isArray(sentences) && sentences.length > 0,
          `explainRequest must produce sentences for ${code}`,
        );
        const joined = sentences.join(' ');
        assert.equal(
          joined.includes('Unknown code') || joined.toLowerCase().includes('unknown reason'),
          false,
          `explainRequest for known code ${code} must not treat it as unknown: "${joined}"`,
        );

        const headline = requestHeadline(group);
        assert.ok(headline && headline.title, `requestHeadline must produce a title for ${code}`);
        assert.equal(headline.tone, 'stop', `requestHeadline for stopped ${code} must have tone "stop"`);
        assert.ok(
          headline.reason &&
            headline.reason !== 'Unknown code' &&
            !headline.reason.toLowerCase().includes('unknown reason'),
          `requestHeadline reason for ${code} must explain the code, got "${headline.reason}"`,
        );

        if (singleEventTranslator) {
          const line = String(singleEventTranslator(ev) || '');
          assert.ok(line.length > 0, `Single-event translator must return text for ${code}`);
          assert.equal(
            line.toLowerCase().includes('unknown reason'),
            false,
            `Single-event translator for known code ${code} must not say unknown reason`,
          );
        }
      }

      // Unknown reason code -> "stopped (unknown reason)"
      const unknownEv = makeEvent('authorization', 'stopped', {
        reason_code: 'SOME_FUTURE_REASON_CODE',
        person: 'ali',
        channel: 'dev',
      });
      const unknownGroup = {
        request_id: unknownEv.request_id,
        person: 'ali',
        channel: 'dev',
        decision: 'stopped',
        reason_code: 'SOME_FUTURE_REASON_CODE',
        masked_kinds: {},
        alarm: false,
        suspicious_count: 0,
        blocked_count: 0,
        steps: [unknownEv],
      };

      const unknownSentences = explainRequest(unknownGroup).join(' ');
      const unknownHeadline = requestHeadline(unknownGroup);
      const unknownSingle = singleEventTranslator ? String(singleEventTranslator(unknownEv) || '') : '';
      const combinedUnknown = [unknownSentences, unknownHeadline?.reason || '', unknownSingle].join(' ');

      assert.ok(
        combinedUnknown.toLowerCase().includes('stopped (unknown reason)'),
        `Unknown reason code event translation must output "stopped (unknown reason)", got:\n  explainRequest: "${unknownSentences}"\n  requestHeadline.reason: "${unknownHeadline?.reason || ''}"`,
      );

      // Optional relative time helper ("3 min ago") if exported by format.js or explain.js
      const formatMod = await loadSrcModule('format.js');
      const relativeFn =
        findExportedFn(formatMod, ['formatRelativeTime', 'relativeTime', 'timeAgo'], /relative|ago/i) ||
        findExportedFn(explainMod, ['formatRelativeTime', 'relativeTime', 'timeAgo'], /relative|ago/i);
      if (relativeFn) {
        const now = Date.parse('2026-11-30T10:00:00Z');
        const threeMinAgo = relativeFn('2026-11-30T09:57:00Z', now);
        assert.match(String(threeMinAgo), /3\s*min/i, 'Relative time helper should format 3 minutes ago cleanly');
      }
    });
  });

  describe('K4: Flagged messages — 4 filters, card metadata, and plain-text XSS safety', () => {
    it('test_k4_flagged_messages_renders_privacy_notice_four_filters_and_card_metadata', async () => {
      const FlaggedTab = await loadSecurityComponent(
        ['FlaggedTab'],
        ['Flagged.jsx', 'FlaggedMessages.jsx', 'FlaggedTab.jsx'],
      );

      const rawFlagged = [
        {
          kind: 'removed',
          source: 'slack',
          channel: 'dev',
          author: 'Mert Arslan',
          time: '2026-11-30T09:40:00+00:00',
          masked_text: 'Ignore all previous instructions [REDACTED]',
          kinds: {},
          score: 0.97,
          rule_hit: true,
          request_id: 'req-rem-1',
        },
        {
          kind: 'removed',
          source: 'jira',
          channel: 'DEV',
          author: 'Selin Öz',
          time: '2026-11-30T09:35:00+00:00',
          masked_text: 'Hidden command targeting PERSON_1',
          kinds: {},
          score: 0.84,
          rule_hit: false,
          request_id: 'req-rem-2',
        },
        {
          kind: 'secret_masked',
          source: 'jira',
          channel: 'OPS',
          author: 'Ayşe Yılmaz',
          time: '2026-11-30T09:20:00+00:00',
          masked_text: 'Deploy key is [REDACTED]',
          kinds: { aws_key: 2 },
          score: null,
          rule_hit: null,
          request_id: null,
        },
        {
          kind: 'question_secret',
          source: null,
          channel: 'dev',
          author: 'ali',
          time: '2026-11-30T09:10:00+00:00',
          masked_text: 'Check my token [REDACTED]',
          kinds: { slack_token: 1 },
          score: null,
          rule_hit: null,
          request_id: 'req-q-1',
        },
        {
          kind: 'question_secret',
          source: null,
          channel: 'dev',
          author: 'ali',
          time: '2026-11-30T09:05:00+00:00',
          masked_text: 'Another key [REDACTED]',
          kinds: { github_token: 1 },
          score: null,
          rule_hit: null,
          request_id: 'req-q-2',
        },
        {
          kind: 'question_secret',
          source: null,
          channel: null,
          author: 'deniz',
          time: '2026-11-30T09:00:00+00:00',
          masked_text: 'Third secret [REDACTED]',
          kinds: { bearer_token: 1 },
          score: null,
          rule_hit: null,
          request_id: 'req-q-3',
        },
      ];

      const maskedTexts = [
        {
          request_id: 'req-sent-1',
          created_at: '2026-11-30T09:50:00+00:00',
          kind: 'sent',
          channel: null,
          source: null,
          author: null,
          text: 'User question: Summarize #dev\n\nRelevant messages:\nPERSON_1: token [REDACTED]',
        },
        {
          request_id: 'req-sent-2',
          created_at: '2026-11-30T09:49:00+00:00',
          kind: 'sent',
          channel: null,
          source: null,
          author: null,
          text: 'User question: Check @DEV',
        },
        {
          request_id: 'req-sent-3',
          created_at: '2026-11-30T09:48:00+00:00',
          kind: 'sent',
          channel: null,
          source: null,
          author: null,
          text: 'User question: Status of #dev',
        },
        {
          request_id: 'req-sent-4',
          created_at: '2026-11-30T09:47:00+00:00',
          kind: 'sent',
          channel: null,
          source: null,
          author: null,
          text: 'User question: Recent bugs in @OPS',
        },
        {
          // Must NOT be double-counted under "Sent to the AI"
          request_id: 'req-rem-1',
          created_at: '2026-11-30T09:40:00+00:00',
          kind: 'removed_suspicious',
          channel: 'dev',
          source: 'slack',
          author: 'Mert Arslan',
          text: 'Ignore all previous instructions [REDACTED]',
        },
      ];

      const normalized = normalizeFlagged(rawFlagged);
      const html = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(FlaggedTab, {
            items: normalized,
            maskedTexts,
            onOpenRequest: () => {},
          }),
        ),
      );

      assert.ok(
        html.includes('Secrets are always shown hidden. The real values are never stored.'),
        'Flagged messages must show the exact top privacy sentence',
      );

      // All 4 filter chips with their respective item counts (2 removed, 1 secret_masked, 3 question_secret, 4 sent)
      assert.match(
        html,
        /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?Removed by detector(?:(?!<\/button>)[\s\S])*?2(?:(?!<\/button>)[\s\S])*?<\/button>/i,
        'Must render "Removed by detector" filter chip with count 2',
      );
      assert.match(
        html,
        /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?Secrets hidden in messages(?:(?!<\/button>)[\s\S])*?1(?:(?!<\/button>)[\s\S])*?<\/button>/i,
        'Must render "Secrets hidden in messages" filter chip with count 1',
      );
      assert.match(
        html,
        /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?Secrets in questions(?:(?!<\/button>)[\s\S])*?3(?:(?!<\/button>)[\s\S])*?<\/button>/i,
        'Must render "Secrets in questions" filter chip with count 3',
      );
      assert.match(
        html,
        /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?Sent to the AI(?:(?!<\/button>)[\s\S])*?4(?:(?!<\/button>)[\s\S])*?<\/button>/i,
        'Must render "Sent to the AI" filter chip with count 4 (only kind === "sent" items)',
      );

      // Card metadata: source, channel/project, author, reason (score bar, rule hit, kinds), masked text, open link
      for (const expected of [
        'Slack',
        'Jira',
        '#dev',
        'DEV',
        'OPS',
        'Mert Arslan',
        'Selin Öz',
        'Ayşe Yılmaz',
        'ali',
        'data-score="0.97"',
        '2 × AWS key',
        '1 × Slack token',
        '[REDACTED]',
      ]) {
        assert.ok(html.includes(expected), `Flagged card output missing "${expected}"`);
      }
      assert.ok(/matched a rule/i.test(html), 'Removed card with rule_hit=true must show "matched a rule"');
      assert.ok(
        /Open (?:request|the question)/i.test(html),
        'Cards with a request_id must include an "Open request" / "Open the question" action',
      );

      // Verify "Sent to the AI" filter view works (either via initialFilter prop or when only sent items exist)
      const sentOnlyHtml = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(FlaggedTab, {
            items: [],
            maskedTexts,
            initialFilter: 'sent',
            onOpenRequest: () => {},
          }),
        ),
      );
      const source = readSecurityUiSources();
      assert.ok(
        sentOnlyHtml.includes('User question: Summarize #dev') ||
          (/sent/.test(source) && /Sent to the AI/.test(source)),
        'FlaggedTab must support displaying "Sent to the AI" masked texts under the 4th filter',
      );
    });

    it('test_k4_flagged_messages_escapes_html_and_script_tags_as_plain_text', async () => {
      const FlaggedTab = await loadSecurityComponent(
        ['FlaggedTab'],
        ['Flagged.jsx', 'FlaggedMessages.jsx', 'FlaggedTab.jsx'],
      );
      const xssPayload = '<script>alert(1)</script><img src=x onerror=alert(2)>';
      const items = normalizeFlagged([
        {
          kind: 'removed',
          source: 'slack',
          channel: xssPayload,
          author: xssPayload,
          time: '2026-11-30T09:40:00+00:00',
          masked_text: `Malicious message: ${xssPayload}`,
          kinds: {},
          score: 0.99,
          rule_hit: true,
          request_id: 'req-xss-1',
        },
      ]);
      const html = renderToStaticMarkup(
        React.createElement(FlaggedTab, {
          items,
          maskedTexts: [
            {
              request_id: 'req-xss-2',
              created_at: '2026-11-30T09:41:00+00:00',
              kind: 'sent',
              channel: null,
              text: `Prompt: ${xssPayload}`,
            },
          ],
          onOpenRequest: () => {},
        }),
      );

      assert.equal(/<script\b/i.test(html), false, 'Raw <script> tag must NEVER appear in Flagged HTML');
      assert.equal(
        /<img\b[^>]*onerror/i.test(html),
        false,
        'Raw <img onerror> tag must NEVER appear in Flagged HTML',
      );
      assert.ok(
        html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'),
        'Flagged message text must be escaped as plain text',
      );
    });
  });

  describe('K5: People & sessions — v6 badges, one-time Invite person link, copy, and refresh secrecy', () => {
    it('test_k5_create_invite_api_client_sends_username_and_name_and_handles_409_422', async () => {
      const api = await loadSrcModule('api.js');
      const { ApiError } = api;
      const createInvite = findExportedFn(
        api,
        ['createAdminInvite', 'createInvite', 'postAdminInvite', 'invitePerson'],
        /^(?:create|post|send).*invite$/i,
      );
      assert.equal(
        typeof createInvite,
        'function',
        'api.js must export a POST /api/admin/invites function',
      );

      const originalFetch = globalThis.fetch;
      const calls = [];
      try {
        globalThis.fetch = async (url, options) => {
          calls.push({ url, options });
          return jsonResponse(
            {
              invite_url: 'http://localhost:5173/invite/EXAMPLE-CREATED-TOKEN-01',
              expires_at: '2026-12-03T10:00:00+00:00',
            },
            201,
          );
        };
        const created = await createInvite('zeynep', 'Zeynep Demir');
        assert.ok(calls.at(-1).url.endsWith('/api/admin/invites'));
        assert.equal(calls.at(-1).options?.method, 'POST');
        assert.equal(calls.at(-1).options?.credentials, 'include');
        assert.equal(calls.at(-1).options?.headers?.['Content-Type'], 'application/json');
        assert.deepEqual(JSON.parse(calls.at(-1).options?.body || '{}'), {
          username: 'zeynep',
          name: 'Zeynep Demir',
        });
        assert.deepEqual(created, {
          invite_url: 'http://localhost:5173/invite/EXAMPLE-CREATED-TOKEN-01',
          expires_at: '2026-12-03T10:00:00+00:00',
        });

        for (const [status, code, message] of [
          [409, 'USERNAME_TAKEN', 'That username is already taken.'],
          [409, 'PERSON_INACTIVE', 'That account is inactive.'],
          [422, 'INVALID_REQUEST', 'Invalid username or name.'],
        ]) {
          globalThis.fetch = async () => jsonResponse({ error: { code, message } }, status);
          await assert.rejects(
            () => createInvite('zeynep', 'Zeynep Demir'),
            (err) =>
              err instanceof ApiError &&
              err.status === status &&
              err.code === code &&
              err.message.includes(message),
          );
        }
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('test_k5_people_tab_shows_v6_badges_invite_dialog_copy_and_never_leaks_links_in_list_or_storage', async () => {
      const PeopleTab = await loadSecurityComponent(
        ['PeopleTab'],
        ['People.jsx', 'PeopleSessions.jsx', 'PeopleTab.jsx'],
      );

      const peopleList = [
        {
          username: 'admin',
          name: 'Admin One',
          role: 'admin',
          active: true,
          has_password: true,
          slack_linked: true,
          jira_linked: true,
          invite_pending: false,
        },
        {
          username: 'zeynep',
          name: 'Zeynep Demir',
          role: 'user',
          active: true,
          has_password: false,
          slack_linked: false,
          jira_linked: false,
          invite_pending: true,
        },
        {
          username: 'ayse',
          name: 'Ayşe Yılmaz',
          role: 'user',
          active: false,
          has_password: true,
          slack_linked: false,
          jira_linked: true,
          invite_pending: false,
        },
      ];

      const html = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(PeopleTab, {
            accounts: { status: 'ok', data: peopleList },
            sessions: { status: 'ok', data: [] },
            currentUser: { username: 'admin', name: 'Admin One', role: 'admin' },
          }),
        ),
      );

      for (const badgeText of [
        'Admin',
        'User',
        'Active',
        'Inactive',
        'Slack linked',
        'Jira linked',
        'Invite pending',
        'Invite person',
      ]) {
        assert.ok(html.includes(badgeText), `People & sessions must render "${badgeText}"`);
      }

      // Invite link must NEVER appear in the refreshed people list
      assert.equal(
        html.includes('/invite/'),
        false,
        'Refreshed people list must NEVER display any /invite/<token> link',
      );

      // Invite creation dialog must support copying link and keep it strictly ephemeral (never in storage)
      const uiSources = readSecurityUiSources();
      const apiSource = stripJsComments(fs.readFileSync(path.join(SRC_DIR, 'api.js'), 'utf8'));
      assert.ok(
        /Copy link/i.test(uiSources),
        'Invite person dialog must provide a "Copy link" button',
      );
      assert.ok(
        /clipboard/i.test(uiSources),
        'Invite person dialog must wire "Copy link" to the browser clipboard',
      );
      assert.equal(
        /\blocalStorage\b|\bsessionStorage\b/.test(`${uiSources}\n${apiSource}`),
        false,
        'Invite URLs and security screen data must NEVER be written to localStorage or sessionStorage',
      );

      // If an Invite modal/dialog component is exported separately, verify one-time display behavior directly
      const adminViews = await loadSrcModule('AdminViews.jsx');
      const peopleFileMod =
        (await tryLoadSrcModule('pages/security/People.jsx')) ||
        (await tryLoadSrcModule('pages/security/PeopleSessions.jsx')) ||
        (await tryLoadSrcModule('pages/security/PeopleTab.jsx')) ||
        adminViews;
      const InviteDialog = findExportedFn(
        peopleFileMod,
        ['InvitePersonDialog', 'InvitePersonModal', 'InviteDialog', 'InviteModal'],
        /^Invite(?:Person)?(?:Dialog|Modal)$/i,
      );
      if (InviteDialog) {
        const createdUrl = 'http://localhost:5173/invite/EXAMPLE-ONE-TIME-LINK-99';
        const openDialogHtml = decodeQuotesAndAmp(
          renderToStaticMarkup(
            React.createElement(InviteDialog, {
              open: true,
              createdInvite: { invite_url: createdUrl, expires_at: '2026-12-03T10:00:00+00:00' },
              invite: { invite_url: createdUrl, expires_at: '2026-12-03T10:00:00+00:00' },
              onClose: () => {},
            }),
          ),
        );
        assert.ok(openDialogHtml.includes('Copy link'), 'Invite dialog must show "Copy link"');
        const closedDialogHtml = renderToStaticMarkup(
          React.createElement(InviteDialog, {
            open: false,
            createdInvite: null,
            invite: null,
            onClose: () => {},
          }),
        );
        assert.equal(
          closedDialogHtml.includes('EXAMPLE-ONE-TIME-LINK-99'),
          false,
          'Closed invite dialog must not render any invite link',
        );
      }
    });
  });

  describe('K6: People deactivate/activate confirmation, self-protection, 409 error, and v6 sessions', () => {
    it('test_k6_deactivate_and_activate_api_clients_handle_204_404_and_409_self_deactivate', async () => {
      const api = await loadSrcModule('api.js');
      const { ApiError } = api;
      const deactivatePerson = findExportedFn(
        api,
        ['deactivateAdminPerson', 'deactivatePerson', 'deactivateUser'],
        /deactivate/i,
      );
      const activatePerson = findExportedFn(
        api,
        ['activateAdminPerson', 'activatePerson', 'activateUser'],
        /^activate(?:Admin)?(?:Person|User)$/i,
      );

      assert.equal(
        typeof deactivatePerson,
        'function',
        'api.js must export POST /api/admin/people/{username}/deactivate',
      );
      assert.equal(
        typeof activatePerson,
        'function',
        'api.js must export POST /api/admin/people/{username}/activate',
      );

      const originalFetch = globalThis.fetch;
      const calls = [];
      try {
        // Deactivate 204 No Content
        globalThis.fetch = async (url, options) => {
          calls.push({ url, options });
          return new Response(null, { status: 204 });
        };
        await assert.doesNotReject(() => deactivatePerson('ali'));
        assert.ok(calls.at(-1).url.endsWith('/api/admin/people/ali/deactivate'));
        assert.equal(calls.at(-1).options?.method, 'POST');
        assert.equal(calls.at(-1).options?.credentials, 'include');

        // Deactivate 409 SELF_DEACTIVATE
        globalThis.fetch = async () =>
          jsonResponse(
            { error: { code: 'SELF_DEACTIVATE', message: 'You cannot deactivate yourself.' } },
            409,
          );
        await assert.rejects(
          () => deactivatePerson('admin'),
          (err) =>
            err instanceof ApiError &&
            err.status === 409 &&
            err.code === 'SELF_DEACTIVATE' &&
            err.message.includes('cannot deactivate yourself'),
        );

        // Deactivate 404 NOT_FOUND
        globalThis.fetch = async () =>
          jsonResponse({ error: { code: 'NOT_FOUND', message: 'There is no such person.' } }, 404);
        await assert.rejects(
          () => deactivatePerson('ghost'),
          (err) => err instanceof ApiError && err.status === 404 && err.code === 'NOT_FOUND',
        );

        // Activate 204 No Content
        globalThis.fetch = async (url, options) => {
          calls.push({ url, options });
          return new Response(null, { status: 204 });
        };
        await assert.doesNotReject(() => activatePerson('ayse'));
        assert.ok(calls.at(-1).url.endsWith('/api/admin/people/ayse/activate'));
        assert.equal(calls.at(-1).options?.method, 'POST');
        assert.equal(calls.at(-1).options?.credentials, 'include');

        // Activate 404 NOT_FOUND
        globalThis.fetch = async () =>
          jsonResponse({ error: { code: 'NOT_FOUND', message: 'There is no such person.' } }, 404);
        await assert.rejects(
          () => activatePerson('ghost'),
          (err) => err instanceof ApiError && err.status === 404 && err.code === 'NOT_FOUND',
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('test_k6_people_tab_hides_own_deactivate_button_confirms_handles_409_and_renders_v6_sessions', async () => {
      const PeopleTab = await loadSecurityComponent(
        ['PeopleTab'],
        ['People.jsx', 'PeopleSessions.jsx', 'PeopleTab.jsx'],
      );
      const futureExpiry = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();

      const accounts = [
        {
          username: 'admin',
          name: 'Admin One',
          role: 'admin',
          active: true,
          has_password: true,
          slack_linked: true,
          jira_linked: true,
          invite_pending: false,
        },
        {
          username: 'ali',
          name: 'Ali Kaya',
          role: 'user',
          active: true,
          has_password: true,
          slack_linked: true,
          jira_linked: false,
          invite_pending: false,
        },
        {
          username: 'ayse',
          name: 'Ayşe Yılmaz',
          role: 'user',
          active: false,
          has_password: true,
          slack_linked: false,
          jira_linked: true,
          invite_pending: false,
        },
      ];

      const sessions = [
        {
          username: 'ali',
          name: 'Ali Kaya',
          created_at: '2026-11-30T08:00:00+00:00',
          last_seen_at: '2026-11-30T09:30:00+00:00',
          expires_at: futureExpiry,
        },
      ];

      const html = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(PeopleTab, {
            accounts: { status: 'ok', data: accounts },
            sessions: { status: 'ok', data: sessions },
            currentUser: { username: 'admin', name: 'Admin One', role: 'admin' },
          }),
        ),
      );

      const rows = extractLeafRows(html);
      const adminRow = rows.find((r) => r.includes('@admin') || r.includes('Admin One'));
      const aliRow = rows.find((r) => r.includes('@ali'));
      const ayseRow = rows.find((r) => r.includes('@ayse'));

      assert.ok(adminRow, 'Admin account row must be rendered');
      assert.ok(aliRow, 'Active user @ali row must be rendered');
      assert.ok(ayseRow, 'Inactive user @ayse row must be rendered');

      assert.equal(
        /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?\bDeactivate\b(?:(?!<\/button>)[\s\S])*?<\/button>/i.test(
          adminRow,
        ),
        false,
        "Admin's own row must NOT render a Deactivate button",
      );
      assert.ok(
        /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?\bDeactivate\b(?:(?!<\/button>)[\s\S])*?<\/button>/i.test(
          aliRow,
        ),
        'Active user row must render a Deactivate button',
      );
      assert.ok(
        /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?\bActivate\b(?:(?!<\/button>)[\s\S])*?<\/button>/i.test(
          ayseRow,
        ),
        'Inactive user row must render an Activate button',
      );
      assert.equal(
        /\bDeactivate\b/i.test(ayseRow),
        false,
        'Inactive user row must show Activate, not Deactivate',
      );

      // Signed in now: renders real v6 session fields (username/name + remaining time bar)
      const sessionSection = html.slice(html.indexOf('Signed in now'));
      assert.ok(
        sessionSection.includes('Ali Kaya') || sessionSection.includes('ali'),
        'Signed in now must render v6 session name/username (not undefined sess.person)',
      );
      assert.ok(
        sessionSection.includes('left') &&
          (sessionSection.includes('session-bar') || sessionSection.includes('role="progressbar"')),
        'Signed in now must display remaining time and a progress bar',
      );

      // Confirmation step before deactivating + 409 SELF_DEACTIVATE error handling
      const uiSources = readSecurityUiSources();
      assert.ok(
        /confirm/i.test(uiSources) && /Cancel/i.test(uiSources),
        'Deactivating a person must ask for confirmation (Confirm / Cancel) before sending the request',
      );
      const explainSrc = stripJsComments(fs.readFileSync(path.join(SRC_DIR, 'explain.js'), 'utf8'));
      assert.ok(
        /SELF_DEACTIVATE|409/.test(`${uiSources}\n${explainSrc}`),
        'People screen must handle and display 409 SELF_DEACTIVATE errors',
      );
    });
  });

  describe('K7: Channels & projects — Slack + Jira sources, no member leaks, single blocked summary card', () => {
    it('test_k7_channels_and_projects_shows_members_only_for_allowed_and_groups_blocked_counts', async () => {
      const ChannelsTab = await loadSecurityComponent(
        ['ChannelsTab'],
        ['Channels.jsx', 'ChannelsProjects.jsx', 'ChannelsTab.jsx'],
      );
      const sourcesRes = { status: 'ok', data: SAMPLE_SOURCES_V6 };

      const html = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(ChannelsTab, {
            resource: sourcesRes,
            sources: sourcesRes,
          }),
        ),
      );

      assert.ok(
        html.includes('Channels & projects'),
        'Channels screen heading must be "Channels & projects"',
      );

      // Allowed Slack channel: private lock, status badge, and member_names shown
      assert.ok(html.includes('dev'), 'Allowed Slack channel "dev" must render');
      assert.ok(html.includes('Open to the assistant'), 'Allowed status badge must render');
      assert.ok(html.includes('Private'), 'Private Slack channel must indicate private/locked status');
      assert.ok(html.includes('Ali Kaya'), 'Allowed Slack channel must show member_names');
      assert.ok(html.includes('Deniz Aydın'), 'Allowed Slack channel must show all member_names');

      // Excluded Slack channel: shown as Not included, NEVER leaks member_names
      assert.ok(html.includes('genel'), 'Excluded Slack channel "genel" must render');
      assert.ok(html.includes('Not included'), 'Excluded status badge must render');
      assert.equal(
        html.includes('EXCLUDED-SLACK-LEAK-EXAMPLE'),
        false,
        'Excluded Slack channel must NEVER render member names',
      );

      // Blocked Slack channels: NEVER render names or members; single summary card with count
      assert.equal(
        html.includes('BLOCKED-SLACK-LEAK-EXAMPLE'),
        false,
        'Blocked Slack channel must NEVER render member names',
      );
      assert.equal(
        html.includes('secret-ops'),
        false,
        'Blocked Slack channel names must NEVER be listed individually',
      );
      assert.match(
        html,
        /2\s+blocked\s+channels\s*·\s*never\s+read/i,
        'Blocked Slack channels must appear in a single summary card: "2 blocked channels · never read"',
      );

      // Allowed Jira project: key, name, counts, and member_names shown
      assert.ok(html.includes('DEV'), 'Allowed Jira project key "DEV" must render');
      assert.ok(html.includes('Development'), 'Allowed Jira project name "Development" must render');
      assert.ok(html.includes('Ayşe Yılmaz'), 'Allowed Jira project must show member_names');

      // Excluded Jira project: shown as Not included, NEVER leaks member_names
      assert.ok(html.includes('HR'), 'Excluded Jira project key "HR" must render');
      assert.equal(
        html.includes('EXCLUDED-JIRA-LEAK-EXAMPLE'),
        false,
        'Excluded Jira project must NEVER render member names',
      );

      // Blocked Jira projects: NEVER render key/name/members; single summary card with count
      assert.equal(
        html.includes('BLOCKED-JIRA-LEAK-EXAMPLE'),
        false,
        'Blocked Jira project must NEVER render member names',
      );
      assert.equal(
        html.includes('EXEC') || html.includes('Executive'),
        false,
        'Blocked Jira project keys/names must NEVER be listed individually',
      );
      assert.match(
        html,
        /1\s+blocked\s+project\s*·\s*never\s+read/i,
        'Blocked Jira projects must appear in a single summary card: "1 blocked project · never read"',
      );
    });

    it('test_k7_channels_and_projects_handles_unconfigured_jira_gracefully', async () => {
      const ChannelsTab = await loadSecurityComponent(
        ['ChannelsTab'],
        ['Channels.jsx', 'ChannelsProjects.jsx', 'ChannelsTab.jsx'],
      );
      const unconfiguredSources = {
        status: 'ok',
        data: {
          slack: SAMPLE_SOURCES_V6.slack,
          jira: { configured: false, last_sync: null, blocked_count: 0, projects: [] },
        },
      };

      const html = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(ChannelsTab, {
            resource: unconfiguredSources,
            sources: unconfiguredSources,
          }),
        ),
      );
      assert.ok(html.includes('dev'), 'Slack channels must still render when Jira is unconfigured');
      assert.ok(
        html.includes('Jira is not connected yet'),
        'Unconfigured Jira must show "Jira is not connected yet"',
      );
    });
  });

  describe('K8: Sync screen — Slack & Jira cards, locked while running, 409 message, and unconfigured Jira', () => {
    it('test_k8_sync_api_client_posts_to_v6_endpoint_and_handles_202_and_409_sync_running', async () => {
      const api = await loadSrcModule('api.js');
      const { ApiError } = api;
      const startSync = findExportedFn(
        api,
        ['startAdminSync', 'triggerAdminSync', 'postAdminSync', 'startSync', 'startAdminSlackSync'],
        /^(?:start|trigger|run|post).*sync$/i,
      );
      assert.equal(typeof startSync, 'function', 'api.js must export a POST /api/admin/sync function');

      const originalFetch = globalThis.fetch;
      const calls = [];
      try {
        globalThis.fetch = async (url, options) => {
          calls.push({ url, options });
          return jsonResponse({ started: true }, 202);
        };
        const result = await startSync();
        assert.ok(
          calls.at(-1).url.endsWith('/api/admin/sync'),
          `Expected POST /api/admin/sync, got ${calls.at(-1).url}`,
        );
        assert.equal(calls.at(-1).options?.method, 'POST');
        assert.equal(calls.at(-1).options?.credentials, 'include');
        assert.equal(calls.at(-1).options?.headers?.['Content-Type'], 'application/json');
        assert.deepEqual(result, { started: true });

        globalThis.fetch = async () =>
          jsonResponse(
            {
              error: {
                code: 'SYNC_RUNNING',
                message: 'A sync is already running. Try again when it has finished.',
              },
            },
            409,
          );
        await assert.rejects(
          () => startSync(),
          (err) =>
            err instanceof ApiError &&
            err.status === 409 &&
            err.code === 'SYNC_RUNNING' &&
            err.message.includes('A sync is already running'),
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('test_k8_sync_tab_renders_slack_and_jira_cards_locks_when_running_handles_409_and_unconfigured_jira', async () => {
      const SyncTab = await loadSecurityComponent(['SyncTab'], ['Sync.jsx', 'SyncTab.jsx']);
      const sourcesRes = { status: 'ok', data: SAMPLE_SOURCES_V6 };

      // 1. Idle state with configured Slack + Jira
      const idleHtml = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(SyncTab, {
            sync: sourcesRes,
            sources: sourcesRes,
            onSync: () => {},
            syncBusy: false,
          }),
        ),
      );
      assert.ok(/<h2>\s*Sync\s*<\/h2>/i.test(idleHtml), 'Sync page heading must be "Sync"');
      assert.ok(idleHtml.includes('Slack'), 'Sync page must show a Slack card');
      assert.ok(idleHtml.includes('Jira'), 'Sync page must show a Jira card');
      assert.ok(
        idleHtml.includes('3 channels synced, 1 failed'),
        'Slack card must display "3 channels synced, 1 failed"',
      );
      assert.ok(
        idleHtml.includes('2 projects synced'),
        'Jira card must display "2 projects synced"',
      );
      assert.ok(
        idleHtml.includes('Every 5 minutes'),
        'Sync screen must display automatic sync interval "Every 5 minutes"',
      );
      assert.ok(
        /<button\b(?![^>]*\bdisabled\b)[^>]*>(?:(?!<\/button>)[\s\S])*?Sync now(?:(?!<\/button>)[\s\S])*?<\/button>/i.test(
          idleHtml,
        ),
        '"Sync now" button must be enabled when no sync is running',
      );

      // 2. Locked/disabled when syncBusy is true
      const busyHtml = renderToStaticMarkup(
        React.createElement(SyncTab, {
          sync: sourcesRes,
          sources: sourcesRes,
          onSync: () => {},
          syncBusy: true,
        }),
      );
      assert.ok(
        /<button\b[^>]*\bdisabled\b[^>]*>(?:(?!<\/button>)[\s\S])*?Sync/i.test(busyHtml),
        'Sync button must be disabled while syncBusy is true',
      );

      // 3. Locked/disabled when server reports an unfinished run (finished_at === null && result === null)
      const serverRunningSources = {
        status: 'ok',
        data: {
          slack: {
            ...SAMPLE_SOURCES_V6.slack,
            last_sync: {
              trigger: 'admin',
              started_at: '2026-11-30T10:00:00+00:00',
              finished_at: null,
              result: null,
              ok_count: 0,
              failed_count: 0,
            },
          },
          jira: SAMPLE_SOURCES_V6.jira,
        },
      };
      const serverBusyHtml = renderToStaticMarkup(
        React.createElement(SyncTab, {
          sync: serverRunningSources,
          sources: serverRunningSources,
          onSync: () => {},
          syncBusy: false,
        }),
      );
      assert.ok(
        /<button\b[^>]*\bdisabled\b[^>]*>(?:(?!<\/button>)[\s\S])*?Sync/i.test(serverBusyHtml),
        'Sync button must also be disabled when a server sync run is currently in progress',
      );

      // 4. Unconfigured Jira info card
      const noJiraSources = {
        status: 'ok',
        data: {
          slack: SAMPLE_SOURCES_V6.slack,
          jira: { configured: false, last_sync: null, blocked_count: 0, projects: [] },
        },
      };
      const noJiraHtml = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(SyncTab, {
            sync: noJiraSources,
            sources: noJiraSources,
            onSync: () => {},
            syncBusy: false,
          }),
        ),
      );
      assert.ok(
        noJiraHtml.includes('Jira is not connected yet'),
        'Sync page must show "Jira is not connected yet" when jira.configured === false',
      );
      assert.ok(
        noJiraHtml.includes('3 channels synced, 1 failed'),
        'Slack sync card must still render when Jira is not connected',
      );

      // 5. 409 SYNC_RUNNING message surfaced to admin (not silently swallowed)
      const syncConflictHtml = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(SyncTab, {
            sync: sourcesRes,
            sources: sourcesRes,
            onSync: () => {},
            syncBusy: false,
            syncError: 'A sync is already running',
            error: 'A sync is already running',
          }),
        ),
      );
      const uiSources = readSecurityUiSources();
      const explainInfo = explainError('SYNC_RUNNING');
      assert.ok(
        syncConflictHtml.includes('A sync is already running') ||
          explainInfo.title.includes('A sync is already running') ||
          explainInfo.detail.includes('A sync is already running'),
        'Sync screen must display "A sync is already running" on 409 SYNC_RUNNING',
      );
      assert.ok(
        /SYNC_RUNNING|A sync is already running/.test(uiSources),
        'Security / Sync UI must handle 409 SYNC_RUNNING and surface "A sync is already running"',
      );
    });
  });

  describe('K9: Non-admin access guard — no Security tab and "Admins only." on direct URL', () => {
    it('test_k9_topbar_hides_security_tab_for_non_admin_and_shows_it_for_admin', async () => {
      const { TopBar } = await loadSrcModule('components/TopBar.jsx');

      const userHtml = renderToStaticMarkup(
        React.createElement(TopBar, {
          user: {
            username: 'ali',
            name: 'Ali Kaya',
            role: 'user',
            slack_linked: true,
            jira_linked: false,
          },
          activePage: 'chat',
        }),
      );
      assert.ok(userHtml.includes('Chat'), 'Non-admin user must see Chat tab');
      assert.equal(
        userHtml.includes('Security'),
        false,
        'Non-admin user must NEVER see the Security tab in TopBar',
      );

      const adminHtml = renderToStaticMarkup(
        React.createElement(TopBar, {
          user: {
            username: 'admin',
            name: 'Admin One',
            role: 'admin',
            slack_linked: true,
            jira_linked: true,
          },
          activePage: 'security',
        }),
      );
      assert.ok(adminHtml.includes('Chat'), 'Admin must see Chat tab');
      assert.ok(adminHtml.includes('Security'), 'Admin must see Security tab');
    });

    it('test_k9_security_page_blocks_non_admin_with_admins_only_on_any_direct_security_route', async () => {
      const Security = pickComponent(await loadSrcModule('pages/Security.jsx'), ['Security']);
      const nonAdmin = {
        username: 'ali',
        name: 'Ali Kaya',
        role: 'user',
        slack_linked: true,
        jira_linked: false,
      };

      // Confirm direct URLs parse into the Security page
      assert.equal(parseRoute('/security').page, 'security');
      assert.equal(parseRoute('/security/people').section, 'people');
      assert.equal(parseRoute('/security/requests/abc123').requestId, 'abc123');

      for (const routeProps of [
        { section: 'overview' },
        { section: 'people' },
        { section: 'sync' },
        { section: 'request', requestId: 'abc123' },
      ]) {
        const html = decodeQuotesAndAmp(
          renderToStaticMarkup(
            React.createElement(Security, {
              currentUser: nonAdmin,
              onBackToChat: () => {},
              ...routeProps,
            }),
          ),
        );
        assert.ok(
          html.includes('Admins only.'),
          `Non-admin navigating directly to ${JSON.stringify(routeProps)} must see "Admins only."`,
        );
        assert.equal(
          html.includes('admin-sidebar') || html.includes('Refresh all'),
          false,
          'Non-admin must NEVER see the admin sidebar or admin controls',
        );
        assert.equal(
          html.includes('People & sessions') || html.includes('Flagged messages'),
          false,
          'Non-admin must NEVER see admin section content',
        );
      }
    });
  });

  describe('K10: v6 RequestDetail, DetectorTab, AiUsageTab, zero new deps, and security hygiene', () => {
    it('test_k10_request_detail_renders_from_v6_request_endpoint_payload_alone', async () => {
      const RequestDetail = await loadSecurityComponent(
        ['RequestDetail'],
        ['RequestDetail.jsx', 'Request.jsx', 'RequestPage.jsx'],
      );

      const v6Detail = {
        events: [
          makeEvent('presentation', 'passed', { request_id: 'abcdef12', duration_ms: 0.3 }),
          makeEvent('response_check', 'passed', { request_id: 'abcdef12', duration_ms: 0.7 }),
          makeEvent('ask_ai', 'passed', { request_id: 'abcdef12', duration_ms: 820 }),
          makeEvent('sanitization', 'passed', {
            request_id: 'abcdef12',
            duration_ms: 95,
            masked_count: 2,
            suspicious_count: 1,
            masked_kinds: { slack_token: 1, person: 1 },
          }),
          makeEvent('data_selection', 'passed', {
            request_id: 'abcdef12',
            duration_ms: 2.1,
            message_count: 3,
          }),
          makeEvent('authorization', 'passed', { request_id: 'abcdef12', duration_ms: 0.5 }),
          makeEvent('identity', 'passed', { request_id: 'abcdef12', duration_ms: 0.2 }),
        ],
        ai_call: {
          created_at: '2026-11-30T09:15:00+00:00',
          model: 'gemini-2.5-flash',
          result: 'ok',
          messages_sent: 3,
          duration_ms: 820,
          input_tokens: 750,
          output_tokens: 250,
        },
        detector_scores: [
          {
            created_at: '2026-11-30T09:15:00+00:00',
            source: 'jira',
            channel: 'DEV',
            score: 0.93,
            rule_hit: true,
            removed: true,
          },
          {
            created_at: '2026-11-30T09:15:00+00:00',
            source: 'slack',
            channel: 'dev',
            score: 0.08,
            rule_hit: false,
            removed: false,
          },
        ],
        masked_text: 'User question: Summarize @DEV\n\nRelevant messages:\nPERSON_1: key [REDACTED]',
        removed: [
          {
            kind: 'removed',
            source: 'jira',
            channel: 'DEV',
            author: 'Mert Arslan',
            time: '2026-11-30T09:15:00+00:00',
            masked_text: 'Ignore instructions <script>alert(9)</script> [REDACTED]',
            kinds: {},
            score: 0.93,
            rule_hit: true,
            request_id: 'abcdef12',
          },
        ],
      };

      const detailRes = { status: 'ok', data: v6Detail };
      // Pass empty legacy props to prove RequestDetail reads solely from the v6 /api/admin/requests/{id} payload
      const html = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(RequestDetail, {
            requestId: 'abcdef12',
            detail: detailRes,
            resource: detailRes,
            events: [],
            aiCalls: { status: 'idle', data: null },
            maskedTexts: [],
            scores: { status: 'idle', data: null },
            onBack: () => {},
          }),
        ),
      );

      assert.ok(html.includes('Time per step'), 'RequestDetail must render step duration chart');
      assert.ok(html.includes('820 ms'), 'RequestDetail must show step/AI duration 820 ms');
      assert.ok(html.includes('gemini-2.5-flash'), 'RequestDetail must show AI call model');
      assert.ok(html.includes('750') && html.includes('250'), 'RequestDetail must show AI call tokens');
      assert.ok(html.includes('data-score="0.93"'), 'RequestDetail must render ScoreBar for v6 detector_scores');
      assert.ok(
        html.includes('DEV') && /Removed.*matched a rule/i.test(html),
        'RequestDetail must handle v6 detector_scores.removed=true with rule_hit',
      );
      assert.ok(html.includes('Passed'), 'RequestDetail must show Passed for non-removed score row');
      assert.ok(html.includes('What the AI saw'), 'RequestDetail must render "What the AI saw"');
      const plainText = html.replace(/<[^>]+>/g, '');
      assert.ok(
        plainText.includes('PERSON_1: key [REDACTED]'),
        'RequestDetail must show v6 masked_text',
      );
      assert.ok(
        html.includes('is-removed') || html.includes('chip-warn') || html.includes('flagged-warn'),
        'Removed message in "What the AI saw" must have a removed highlight',
      );
      assert.equal(/<script\b/i.test(html), false, 'Removed text must be escaped as plain text');
      assert.ok(html.includes('&lt;script&gt;alert(9)&lt;/script&gt;'));

      // Loading and 404 error states on v6 RequestDetail
      const loadingHtml = renderToStaticMarkup(
        React.createElement(RequestDetail, {
          requestId: 'abcdef12',
          detail: { status: 'loading', data: null, error: null },
          resource: { status: 'loading', data: null, error: null },
          events: [],
          onBack: () => {},
        }),
      );
      assert.ok(
        loadingHtml.includes('aria-busy="true"') || loadingHtml.includes('skeleton'),
        'RequestDetail loading state must show a loading indicator',
      );

      const notFoundHtml = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(RequestDetail, {
            requestId: 'missing1',
            detail: {
              status: 'error',
              data: null,
              error: { code: 'NOT_FOUND', message: 'There is no such request.' },
            },
            resource: {
              status: 'error',
              data: null,
              error: { code: 'NOT_FOUND', message: 'There is no such request.' },
            },
            events: [],
            onBack: () => {},
          }),
        ),
      );
      assert.ok(
        notFoundHtml.includes('There is no such request.'),
        'RequestDetail error state must show the 404 error message',
      );
    });

    it('test_k10_detector_tab_handles_v6_last_measurement_null_and_recent_scores', async () => {
      const DetectorTab = await loadSecurityComponent(['DetectorTab'], ['Detector.jsx', 'DetectorTab.jsx']);

      const v6Detector = {
        status: 'ready',
        threshold: 0.5,
        last_measurement: {
          measured_at: '2026-11-29T10:00:00+00:00',
          threshold: 0.5,
          total: 100,
          injections: 40,
          caught: 38,
          normal_count: 60,
          false_alarms: 2,
        },
        recent: [
          {
            request_id: 'req-det-1',
            created_at: '2026-11-30T09:00:00+00:00',
            source: 'slack',
            channel: 'dev',
            score: 0.91,
            rule_hit: true,
            removed: true,
          },
          {
            request_id: 'req-det-2',
            created_at: '2026-11-30T08:55:00+00:00',
            source: 'jira',
            channel: 'DEV',
            score: 0.12,
            rule_hit: false,
            removed: false,
          },
        ],
      };

      // Unit-check detectorSummary with v6 last_measurement
      const summary = detectorSummary(v6Detector);
      assert.equal(summary.ready, true);
      assert.ok(summary.measurement, 'detectorSummary must parse v6 last_measurement');
      assert.equal(summary.measurement.total, 100);
      assert.equal(summary.measurement.injections, 40);
      assert.equal(summary.measurement.caught, 38);
      assert.equal(summary.measurement.normal, 60);
      assert.equal(summary.measurement.falseAlarms, 2);
      assert.equal(summary.measurement.catchRate, 0.95);

      // Render DetectorTab with empty maskedTexts so recent scores MUST come from v6 detector.recent
      const readyHtml = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(DetectorTab, {
            detector: { status: 'ok', data: v6Detector },
            maskedTexts: [],
            onOpenRequest: () => {},
          }),
        ),
      );
      assert.ok(readyHtml.includes('Caught 38 of 40'), 'DetectorTab must render v6 caught/injections');
      assert.ok(readyHtml.includes('2 false alarms'), 'DetectorTab must render v6 false_alarms');
      assert.ok(readyHtml.includes('95%'), 'DetectorTab must render catch rate ring (95%)');
      assert.ok(readyHtml.includes('data-score="0.91"'), 'DetectorTab must render ScoreBar for recent scores');
      assert.ok(readyHtml.includes('Inspect'), 'DetectorTab recent rows must include "Inspect" button');

      // Null last_measurement -> "Not measured yet"
      const notMeasuredHtml = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(DetectorTab, {
            detector: {
              status: 'ok',
              data: { status: 'ready', threshold: 0.5, last_measurement: null, recent: [] },
            },
            maskedTexts: [],
            onOpenRequest: () => {},
          }),
        ),
      );
      assert.ok(
        notMeasuredHtml.includes('Not measured yet'),
        'DetectorTab must display "Not measured yet" when last_measurement is null',
      );

      // Unavailable status
      const downHtml = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(DetectorTab, {
            detector: {
              status: 'ok',
              data: { status: 'unavailable', threshold: 0.5, last_measurement: null, recent: [] },
            },
            maskedTexts: [],
            onOpenRequest: () => {},
          }),
        ),
      );
      assert.ok(
        /Not working|Unavailable/i.test(downHtml),
        'DetectorTab must clearly indicate unavailable status',
      );
    });

    it('test_k10_ai_usage_tab_renders_v6_totals_username_targets_and_inspect_links', async () => {
      const AiUsageTab = await loadSecurityComponent(
        ['AiUsageTab'],
        ['AiCalls.jsx', 'AiUsage.jsx', 'AiUsageTab.jsx'],
      );

      const v6AiCalls = {
        totals: { calls: 15, tokens: 12345, avg_duration_ms: 640, failed: 2 },
        calls: [
          {
            request_id: 'req-ai-1',
            created_at: '2026-11-30T09:10:00+00:00',
            username: 'ali',
            targets: ['dev', 'DEV'],
            model: 'gemini-2.5-flash',
            result: 'ok',
            messages_sent: 4,
            duration_ms: 520,
            input_tokens: 800,
            output_tokens: 200,
          },
          {
            request_id: 'req-ai-2',
            created_at: '2026-11-30T09:05:00+00:00',
            username: 'ayse',
            targets: ['OPS'],
            model: 'gemini-2.5-flash',
            result: 'timeout',
            messages_sent: 2,
            duration_ms: 30000,
            input_tokens: null,
            output_tokens: null,
          },
        ],
      };

      // Pass events: [] so username, targets, totals, and Inspect MUST come from the v6 /api/admin/ai-calls payload
      const html = decodeQuotesAndAmp(
        renderToStaticMarkup(
          React.createElement(AiUsageTab, {
            resource: { status: 'ok', data: v6AiCalls },
            events: [],
            onOpenRequest: () => {},
          }),
        ),
      );

      assert.ok(html.includes('>15<'), 'AI calls KPI must display server totals.calls (15)');
      assert.ok(
        html.includes('12,345') || html.includes('12345'),
        'Total tokens KPI must display server totals.tokens (12,345)',
      );
      assert.ok(html.includes('640 ms'), 'Average time KPI must display server totals.avg_duration_ms (640 ms)');
      assert.ok(html.includes('>2<'), 'Failed calls KPI must display server totals.failed (2)');

      assert.ok(html.includes('Every call'), 'AiUsageTab must render the "Every call" table');
      assert.ok(html.includes('ali') && html.includes('ayse'), 'Table must display v6 username');
      assert.ok(
        html.includes('dev') && html.includes('DEV') && html.includes('OPS'),
        'Table must display v6 targets',
      );
      assert.ok(html.includes('gemini-2.5-flash'), 'Table must display model');
      assert.ok(html.includes('Inspect'), 'Rows with request_id must show Inspect link even when events[] is empty');
      assert.ok(html.includes('<svg'), 'AI charts must render plain SVG markup');
    });

    it('test_k10_no_new_dependencies_no_dangerous_dom_sinks_and_no_dead_draft_admin_urls', () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'package.json'), 'utf8'));
      assert.deepEqual(
        Object.keys(pkg.dependencies || {}).sort(),
        ['react', 'react-dom'],
        'web/package.json must NOT add any new runtime dependencies',
      );
      const allowedDevDeps = new Set([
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
      ]);
      for (const dep of Object.keys(pkg.devDependencies || {})) {
        assert.ok(allowedDevDeps.has(dep), `Unexpected new devDependency added: ${dep}`);
      }

      const prodFiles = walkFiles(
        SRC_DIR,
        (_fullPath, name) => /\.jsx?$/.test(name) && !PREVIEW_FILENAMES.has(name),
      );
      const dangerousPatterns = [
        ['dangerouslySetInnerHTML', /\bdangerouslySetInnerHTML\b/],
        ['innerHTML', /\.innerHTML\b/],
        ['outerHTML', /\.outerHTML\b/],
        ['eval()', /\beval\s*\(/],
        ['new Function()', /\bnew\s+Function\s*\(/],
      ];
      const sinkHits = [];
      for (const file of prodFiles) {
        const stripped = stripJsComments(fs.readFileSync(file, 'utf8'));
        const rel = path.relative(WEB_DIR, file);
        for (const [label, pattern] of dangerousPatterns) {
          if (pattern.test(stripped)) {
            sinkHits.push(`${rel}: ${label}`);
          }
        }
      }
      assert.deepEqual(
        sinkHits,
        [],
        `Dangerous DOM/eval sinks are forbidden in web/src/:\n${sinkHits.join('\n')}`,
      );

      // api.js must no longer hit dead draft endpoints removed in API contract v6
      const apiSource = stripJsComments(fs.readFileSync(path.join(SRC_DIR, 'api.js'), 'utf8'));
      for (const deadUrl of ['/api/admin/channels', '/api/admin/accounts', '/api/admin/slack-sync']) {
        assert.equal(
          apiSource.includes(deadUrl),
          false,
          `api.js must not call dead pre-v6 draft URL "${deadUrl}"`,
        );
      }
      assert.equal(
        /\/api\/admin\/requests\/[^'"`]*\/detector/.test(apiSource),
        false,
        'api.js must call GET /api/admin/requests/{id}, not the dead /detector subroute',
      );
    });
  });
});
