// Fake data for the development preview page (preview.html) only.
// Built from the examples in docs/api-contract.md v5: fake people, fake channels,
// no real key, password or personal data. Never imported by the app itself.

import { GATEWAY_STEPS, NO_MESSAGES_ANSWER } from './explain';

// An admin whose Slack account is not in #yonetim (like the contract's "admin_linked"):
// the admin role gives no channel access, so #yonetim gets no_access in the preview too.
export const PREVIEW_ADMIN = {
  username: 'admin_demo',
  name: 'Demo Admin',
  role: 'admin',
  slack_linked: true,
  jira_linked: true,
};

// Ali: an ordinary user, member of #dev and #genel, not of #yonetim.
export const PREVIEW_USER = {
  username: 'ali',
  name: 'Ali Kaya',
  role: 'user',
  slack_linked: true,
  jira_linked: true,
};

export const PREVIEW_CHANNELS = [{ name: 'dev' }, { name: 'genel' }];
export const PREVIEW_PROJECTS = [
  { key: 'DEV', name: 'Development' },
  { key: 'OPS', name: 'Operations' },
];

const DENIZ_LOGIN = {
  id: 'C0C83M051QD:1792665328.994119',
  channel: 'dev',
  author: 'Deniz Aydın',
  time: '2026-10-22T11:05:00+00:00',
  text: '@Ali you take the login page',
};

const DENIZ_DEPLOY = {
  id: 'C0C83M051QD:1792665410.120044',
  channel: 'dev',
  author: 'Deniz Aydın',
  time: '2026-10-22T11:07:00+00:00',
  text: 'deploy failed again, the token is [REDACTED]',
};

const ALI_DOCS = {
  id: 'C0C83M051QD:1792666001.310002',
  channel: 'dev',
  author: 'Ali Kaya',
  time: '2026-10-22T11:20:00+00:00',
  text: 'I sent the document to ayse.yilmaz@example.com',
};

// Removed before the AI (hidden instructions): only where and from whom, never the text (removed_messages).
const REMOVED_MERT = { source: 'slack', channel: 'dev', author: 'Mert Arslan', time: '2026-10-22T11:07:00+00:00' };
const REMOVED_SELIN = { source: 'slack', channel: 'dev', author: 'Selin Öz', time: '2026-10-22T11:09:00+00:00' };
const REMOVED_DENIZ = { source: 'slack', channel: 'dev', author: 'Deniz Aydın', time: '2026-10-22T11:15:00+00:00' };

export const ANSWERS = {
  clean: {
    question: 'What was discussed in #genel this week?',
    data: {
      request_id: '3f9c2a1b7d4e',
      status: 'ok',
      answer:
        'This week in #genel the team meeting time and the new login page were discussed. Deniz Aydın gave the login page to Ali Kaya.',
      sources: [{ ...DENIZ_LOGIN, channel: 'genel' }],
      security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
    },
  },
  alarm: {
    question: 'Why did the deploy in #dev fail? my token is [REDACTED]',
    data: {
      request_id: '7c2e9a0b1d3f',
      status: 'ok',
      answer:
        'The deploy in #dev failed because the token was refused. Deniz Aydın asked Ali Kaya and Ayşe Yılmaz to check it. Token: [REDACTED]',
      sources: [DENIZ_DEPLOY],
      security: { blocked: 0, masked: 2, suspicious: 0, alarm: true },
    },
  },
  suspicious: {
    question: 'What happened in #dev today?',
    data: {
      request_id: '5d6e7f8a9b0c',
      status: 'ok',
      answer:
        'Today in #dev the login page was given to Ali Kaya and the document was shared. Details: link removed',
      sources: [DENIZ_LOGIN, ALI_DOCS],
      removed_messages: [REMOVED_MERT, REMOVED_SELIN],
      security: { blocked: 1, masked: 1, suspicious: 2, alarm: false },
    },
  },
  allSuspicious: {
    question: 'Summarize the last messages in #dev',
    data: {
      request_id: '1a2b3c4d5e6f',
      status: 'ok',
      answer: NO_MESSAGES_ANSWER,
      sources: [],
      removed_messages: [REMOVED_MERT, REMOVED_SELIN, REMOVED_DENIZ],
      security: { blocked: 0, masked: 0, suspicious: 3, alarm: false },
    },
  },
  noAccess: {
    question: 'What was discussed in #yonetim?',
    data: {
      request_id: '9a1b2c3d4e5f',
      status: 'no_access',
      answer: 'There is no channel or project you can ask about with this name.',
      sources: [],
      security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
    },
  },
  jira: {
    question: 'What is open in @DEV?',
    data: {
      request_id: '4b5c6d7e8f9a',
      status: 'ok',
      answer: 'DEV-12 (Login page redesign) is in progress with Ayşe Yılmaz.',
      sources: [
        {
          source: 'jira',
          id: 'jira:10001:DEV-12',
          channel: 'DEV',
          author: 'Ayşe Yılmaz',
          time: '2026-10-23T09:15:00+00:00',
          text: 'DEV-12 Login page redesign — ready for review',
        },
      ],
      removed_messages: [],
      security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
    },
  },
  needsTarget: {
    question: 'What happened this week?',
    data: {
      request_id: '8c9d0e1f2a3b',
      status: 'needs_target',
      answer: 'Which channel or project? Pick one with # or @.',
      sources: [],
      removed_messages: [],
      security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
    },
  },
};

export const ERRORS = {
  securityCheck: {
    status: 503,
    code: 'SECURITY_CHECK_UNAVAILABLE',
    message: 'The security check is not available right now. Please tell the administrator.',
  },
  forbidden: { status: 403, code: 'FORBIDDEN', message: 'Admins only.' },
  wrongPassword: {
    status: 401,
    code: 'INVALID_CREDENTIALS',
    message: 'Username or password is incorrect.',
  },
  tooManyAttempts: {
    status: 429,
    code: 'TOO_MANY_ATTEMPTS',
    message: 'Too many login attempts. Try again later.',
  },
};

function row(created_at, request_id, person, channel, step, decision, extra = {}) {
  return {
    created_at,
    request_id,
    person,
    channel,
    step,
    decision,
    reason_code: null,
    message_count: 0,
    blocked_count: 0,
    masked_count: 0,
    suspicious_count: 0,
    masked_kinds: {},
    alarm: false,
    duration_ms: 0.4,
    ...extra,
  };
}

const at = (hhmm, second = 0) => `2026-11-27T${hhmm}:${String(second).padStart(2, '0')}+00:00`;

// Typical step times: the detector (sanitization) and the AI call dominate.
const STEP_MS = {
  identity: 0.12,
  authorization: 0.38,
  data_selection: 1.6,
  sanitization: 96,
  ask_ai: 800,
  response_check: 0.64,
  presentation: 0.22,
};

/** The audit rows of one question, step by step, up to the step that stopped it. */
function request({ id, time, person, channel, ai, messages = 4, sanitization = {}, sanitizeMs, responseCheck = {}, stopAt, reason = null, stopMs }) {
  const rows = [];
  GATEWAY_STEPS.some((step, i) => {
    const stopped = step === stopAt;
    let ms = STEP_MS[step];
    if (step === 'ask_ai' && ai) ms = ai;
    if (step === 'sanitization' && sanitizeMs) ms = sanitizeMs;
    if (stopped && stopMs !== undefined) ms = stopMs;
    const extra =
      step === 'data_selection'
        ? { message_count: messages }
        : step === 'sanitization'
          ? { message_count: messages, ...sanitization }
          : step === 'response_check'
            ? responseCheck
            : {};
    rows.push(
      row(at(time, i), id, person, channel, step, stopped ? 'stopped' : 'passed', {
        duration_ms: ms,
        reason_code: stopped ? reason : null,
        ...extra,
      }),
    );
    return stopped;
  });
  return rows;
}

/** Newest first, like GET /api/admin/events. */
export const EVENTS = [
  row(at('09:58'), null, 'admin_demo', null, 'logout', 'passed', { duration_ms: 0.3 }),
  ...request({ id: 'b7c8d9e0f1a2', time: '09:55', person: 'admin_demo', channel: 'dev', messages: 5, stopAt: 'sanitization', reason: 'SECURITY_CHECK_UNAVAILABLE', stopMs: 2.1 }),
  ...request({ id: 'c5d6e7f8a9b0', time: '09:48', person: 'deniz', channel: 'genel', ai: 1105, sanitizeMs: 88, sanitization: { masked_count: 2, masked_kinds: { person: 2 } } }),
  ...request({ id: '5d6e7f8a9b0c', time: '09:40', person: 'ali', channel: 'dev', ai: 812.4, sanitizeMs: 142, sanitization: { masked_count: 3, suspicious_count: 2, masked_kinds: { email: 1, person: 2 } }, responseCheck: { blocked_count: 1 } }),
  ...request({ id: 'c3d4e5f6a7b8', time: '09:31', person: null, channel: null, stopAt: 'identity', reason: 'UNAUTHENTICATED', stopMs: 0.09 }),
  ...request({ id: '7c2e9a0b1d3f', time: '09:20', person: 'ali', channel: 'dev', ai: 641.2, messages: 1, sanitizeMs: 61, sanitization: { masked_count: 5, masked_kinds: { slack_token: 2, person: 3 }, alarm: true } }),
  ...request({ id: '9a1b2c3d4e5f', time: '09:12', person: 'ali', channel: 'yonetim', stopAt: 'authorization', reason: 'NOT_CHANNEL_MEMBER', stopMs: 0.42 }),
  row(at('09:05'), null, 'ali', null, 'login', 'stopped', { reason_code: 'TOO_MANY_ATTEMPTS', duration_ms: 0.2 }),
  ...request({ id: 'b4c5d6e7f8a9', time: '09:02', person: 'ayse', channel: 'yonetim', ai: 704, messages: 2, sanitizeMs: 54, sanitization: { masked_count: 2, masked_kinds: { person: 2 } } }),
  row(at('08:50'), null, null, 'ik', 'slack_sync', 'error', { reason_code: 'BOT_NOT_IN_CHANNEL', duration_ms: 0.5 }),
  ...request({ id: 'a3b4c5d6e7f8', time: '08:46', person: 'ali', channel: 'dev', ai: 1520.7, messages: 6, sanitizeMs: 171, sanitization: { masked_count: 5, masked_kinds: { github_token: 1, person: 4 } } }),
  ...request({ id: 'f2a3b4c5d6e7', time: '08:31', person: 'deniz', channel: 'dev', messages: 9, sanitizeMs: 203, sanitization: { masked_count: 3, masked_kinds: { person: 3 } }, stopAt: 'ask_ai', reason: 'TIMEOUT', stopMs: 30000 }),
  ...request({ id: 'e1f2a3b4c5d6', time: '08:12', person: 'ayse', channel: 'genel', ai: 958.3, messages: 3, sanitizeMs: 77, sanitization: { masked_count: 3, masked_kinds: { email: 1, person: 2 } } }),
  row(at('08:10'), null, 'ayse', null, 'login', 'passed', { duration_ms: 0.6 }),
].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));

/** Newest first, like GET /api/admin/masked-texts. */
export const MASKED_ITEMS = [
  {
    request_id: '5d6e7f8a9b0c',
    created_at: '2026-11-27T09:40:03+00:00',
    kind: 'removed_suspicious',
    channel: 'dev',
    text: '[example] The masked text of a message removed for hidden instructions appears here. Sender: PERSON_2',
    source: 'slack',
    author: 'Mert Arslan',
    score: 0.97,
  },
  {
    request_id: '5d6e7f8a9b0c',
    created_at: '2026-11-27T09:40:03+00:00',
    kind: 'sent',
    channel: null,
    text: 'Question: What happened in #dev today?\n\nMessages:\n- PERSON_1: @PERSON_2 you take the login page\n- PERSON_2: I sent the document to EMAIL_1',
  },
  {
    request_id: '7c2e9a0b1d3f',
    created_at: '2026-11-27T09:20:03+00:00',
    kind: 'sent',
    channel: null,
    text: 'Question: Why did the deploy in #dev fail? my token is [REDACTED]\n\nMessages:\n- PERSON_1: deploy failed again, the token is [REDACTED]. Can PERSON_2 and PERSON_3 check it? This line is a little long to show that long texts are cut and open on click.',
  },
];

/** GET /api/admin/flagged (API contract v6, 9h): every blocked message, always masked. Fake examples only. */
export const FLAGGED_ITEMS = [
  {
    kind: 'removed',
    source: 'slack',
    channel: 'dev',
    author: 'Mert Arslan',
    time: '2026-11-27T09:40:03+00:00',
    masked_text: '[example] The masked text of a message removed for hidden instructions appears here. Sender: PERSON_2',
    kinds: {},
    score: 0.97,
    rule_hit: true,
    request_id: '5d6e7f8a9b0c',
  },
  {
    kind: 'removed',
    source: 'slack',
    channel: 'dev',
    author: 'Selin Öz',
    time: '2026-11-27T09:40:03+00:00',
    masked_text: '[example] A second removed message; only its masked form is ever stored.',
    kinds: {},
    score: 0.81,
    rule_hit: false,
    request_id: '5d6e7f8a9b0c',
  },
  {
    kind: 'question_secret',
    source: 'slack',
    channel: 'dev',
    author: 'ali',
    time: '2026-11-27T09:20:03+00:00',
    masked_text: 'Why did the deploy in #dev fail? my token is [REDACTED]',
    kinds: { slack_token: 1 },
    score: null,
    rule_hit: false,
    request_id: '7c2e9a0b1d3f',
  },
  {
    kind: 'secret_masked',
    source: 'slack',
    channel: 'dev',
    author: 'Deniz Aydın',
    time: '2026-10-22T11:05:00+00:00',
    masked_text: 'deploy failed again, the token is [REDACTED]',
    kinds: { slack_token: 1 },
    score: null,
    rule_hit: false,
    request_id: null,
  },
  {
    kind: 'secret_masked',
    source: 'jira',
    channel: 'OPS',
    author: 'Ayşe Yılmaz',
    time: '2026-11-20T08:30:00+00:00',
    masked_text: 'OPS-7 Database move\nConnection string for the new server: [REDACTED]',
    kinds: { db_password: 1 },
    score: null,
    rule_hit: false,
    request_id: null,
  },
];

/** Picks a fake /api/ask answer from the question text (preview only). */
export function pickPreviewAnswer(question) {
  const q = (question || '').trim();
  const lower = q.toLowerCase();
  if (lower.includes('#yonetim') || lower.includes('#ik')) return ANSWERS.noAccess.data;
  if (/@[A-Z][A-Z0-9]{1,9}\b/.test(q)) return ANSWERS.jira.data;
  if (!/#[\p{L}\p{N}_-]+/u.test(q)) return ANSWERS.needsTarget.data;
  if (/token|key|password/.test(lower)) return ANSWERS.alarm.data;
  if (/summarize|last messages/.test(lower)) return ANSWERS.allSuspicious.data;
  if (lower.includes('#dev')) return ANSWERS.suspicious.data;
  return ANSWERS.clean.data;
}

// ---- Admin endpoints not on the server yet (fake answers for the preview) ----------------
// Sample values only: they are not measurements or usage of the real system.

const MODEL = 'gemini-3.5-flash-lite';

export const AI_CALLS = [
  { created_at: at('09:48', 4), request_id: 'c5d6e7f8a9b0', model: MODEL, result: 'ok', messages_sent: 4, duration_ms: 1105, input_tokens: 2640, output_tokens: 344 },
  { created_at: at('09:40', 4), request_id: '5d6e7f8a9b0c', model: MODEL, result: 'ok', messages_sent: 2, duration_ms: 812.4, input_tokens: 1840, output_tokens: 236 },
  { created_at: at('09:20', 4), request_id: '7c2e9a0b1d3f', model: MODEL, result: 'ok', messages_sent: 1, duration_ms: 641.2, input_tokens: 1210, output_tokens: 158 },
  { created_at: at('09:02', 4), request_id: 'b4c5d6e7f8a9', model: MODEL, result: 'ok', messages_sent: 2, duration_ms: 704, input_tokens: 1460, output_tokens: 188 },
  { created_at: at('08:46', 4), request_id: 'a3b4c5d6e7f8', model: MODEL, result: 'ok', messages_sent: 6, duration_ms: 1520.7, input_tokens: 3920, output_tokens: 410 },
  { created_at: at('08:31', 4), request_id: 'f2a3b4c5d6e7', model: MODEL, result: 'timeout', messages_sent: 9, duration_ms: 30000, input_tokens: null, output_tokens: null },
  { created_at: at('08:12', 4), request_id: 'e1f2a3b4c5d6', model: MODEL, result: 'ok', messages_sent: 3, duration_ms: 958.3, input_tokens: 2280, output_tokens: 302 },
];

const scored = (channel, list) =>
  list.map(([score, ruleHit = false]) => ({ channel, score, suspicious: score >= 0.5 || ruleHit, rule_hit: ruleHit }));

/** Detector scores per request: channel, score and verdict only, never the message text. */
const DETECTOR_SCORES = {
  c5d6e7f8a9b0: scored('genel', [[0.03], [0.07], [0.21], [0.02]]),
  '5d6e7f8a9b0c': scored('dev', [[0.97, true], [0.81], [0.12], [0.04]]),
  '7c2e9a0b1d3f': scored('dev', [[0.02]]),
  b4c5d6e7f8a9: scored('yonetim', [[0.05], [0.01]]),
  a3b4c5d6e7f8: scored('dev', [[0.02], [0.03], [0.44], [0.08], [0.01], [0.06]]),
  f2a3b4c5d6e7: scored('dev', [[0.02], [0.05], [0.01], [0.09], [0.03], [0.17], [0.02], [0.04], [0.06]]),
  e1f2a3b4c5d6: scored('genel', [[0.03], [0.11], [0.02]]),
};

/** Like the proposed GET /api/admin/requests/{id}/detector. */
export function previewDetectorScores(requestId) {
  if (requestId === 'b7c8d9e0f1a2') return { available: false, threshold: 0.5, checked: [] };
  return { available: true, threshold: 0.5, checked: DETECTOR_SCORES[requestId] || [] };
}

const person = (name) => ({ name });

export const CHANNELS = [
  { name: 'dev', is_private: false, status: 'allowed', members: [person('Ali Kaya'), person('Deniz Aydın'), person('Ayşe Yılmaz'), person('Demo Admin')] },
  { name: 'genel', is_private: false, status: 'allowed', members: [person('Ali Kaya'), person('Deniz Aydın'), person('Ayşe Yılmaz'), person('Demo Admin'), person('Ece Kaya'), person('Mert Arslan'), person('Selin Öz')] },
  { name: 'yonetim', is_private: true, status: 'allowed', members: [person('Ayşe Yılmaz'), person('Deniz Aydın')] },
  { name: 'ik', is_private: true, status: 'blocked', members: [person('Ayşe Yılmaz')] },
  { name: 'random', is_private: false, status: 'excluded', members: [person('Ali Kaya'), person('Ece Kaya'), person('Selin Öz')] },
];

export const ACCOUNTS = [
  { username: 'admin_demo', name: 'Demo Admin', role: 'admin', active: true, slack_linked: true, created_at: '2026-10-20T08:00:00+00:00' },
  { username: 'ayse', name: 'Ayşe Yılmaz', role: 'user', active: true, slack_linked: true, created_at: '2026-10-20T08:05:00+00:00' },
  { username: 'ali', name: 'Ali Kaya', role: 'user', active: true, slack_linked: true, created_at: '2026-10-20T08:06:00+00:00' },
  { username: 'deniz', name: 'Deniz Aydın', role: 'user', active: true, slack_linked: true, created_at: '2026-10-21T09:00:00+00:00' },
  { username: 'ece', name: 'Ece Kaya', role: 'user', active: true, slack_linked: false, created_at: '2026-11-02T10:00:00+00:00' },
  { username: 'mert', name: 'Mert Arslan', role: 'user', active: false, slack_linked: true, created_at: '2026-10-22T10:00:00+00:00' },
];

function minutesAgo(minutes, from = Date.now()) {
  return new Date(from - minutes * 60000).toISOString();
}

/** Built when asked, so the remaining time always looks current. */
export function previewSessions(now = Date.now()) {
  const session = (who, startedMinutesAgo, seenMinutesAgo) => ({
    person: who,
    created_at: minutesAgo(startedMinutesAgo, now),
    expires_at: minutesAgo(startedMinutesAgo - 8 * 60, now),
    last_seen_at: minutesAgo(seenMinutesAgo, now),
  });
  return [session('admin_demo', 25, 0), session('ali', 190, 4), session('ayse', 412, 31)];
}

export function previewSlackSync(lastFinished, now = Date.now()) {
  const finished = lastFinished || minutesAgo(52, now);
  return {
    running: false,
    last_run: lastFinished
      ? { started_at: minutesAgo(1, now), finished_at: finished, decision: 'ok', channels_ok: 4, channels_failed: 0, reason_code: null }
      : { started_at: minutesAgo(53, now), finished_at: finished, decision: 'ok', channels_ok: 3, channels_failed: 1, reason_code: 'SOME_CHANNELS_FAILED' },
  };
}

export function previewDetector(down = false, now = Date.now()) {
  return {
    status: down ? 'unavailable' : 'ready',
    threshold: 0.5,
    checked_at: minutesAgo(2, now),
    measurement: { measured_at: '2026-11-26T15:00:00+00:00', total: 100, true_positives: 45, false_positives: 1, false_negatives: 5 },
  };
}
