// Pure, DOM-free derivation of the 7-step safety track from `/api/ask` responses and errors.
// No extra server fields are required: derives all 8 states from status, security counts, sources, and error.

import { GATEWAY_STEPS, NO_MESSAGES_ANSWER, stepFriendly } from './explain.js';

/** Highest step index reached while waiting for `/api/ask` (`ask_ai`). */
export const MAX_WAITING_STEP_INDEX = 4;

/**
 * Sequential waiting stages shown while `/api/ask` is in flight.
 * Stops at `ask_ai` (index 4); `response_check` (5) and `presentation` (6) only run after the AI answers.
 */
export const WAITING_STEP_STAGES = [
  {
    step: 'identity',
    delayMs: 0,
    message: 'Verifying your identity…',
  },
  {
    step: 'authorization',
    delayMs: 180,
    message: 'Checking channel and project access…',
  },
  {
    step: 'data_selection',
    delayMs: 360,
    message: 'Finding matching messages…',
  },
  {
    step: 'sanitization',
    delayMs: 560,
    message: 'Hiding secrets and checking for hidden instructions…',
  },
  {
    step: 'ask_ai',
    delayMs: 820,
    message: 'Asking the AI with sanitized text…',
  },
];

/** Clamps a waiting step index into `[0, MAX_WAITING_STEP_INDEX]` as an integer. */
export function clampWaitingStepIndex(index) {
  if (typeof index !== 'number' || !Number.isFinite(index)) {
    return 0;
  }
  const floored = Math.floor(index);
  if (floored <= 0) return 0;
  if (floored >= MAX_WAITING_STEP_INDEX) return MAX_WAITING_STEP_INDEX;
  return floored;
}

/** Returns `'done' | 'active' | 'pending'` for a gateway step index while waiting. */
export function getWaitingStepState(stepIndex, activeIndex) {
  const clamped = clampWaitingStepIndex(activeIndex);
  if (stepIndex < clamped) return 'done';
  if (stepIndex === clamped) return 'active';
  return 'pending';
}

/** Returns the plain-English waiting status message for the given step index. */
export function getWaitingStepMessage(activeIndex) {
  return WAITING_STEP_STAGES[clampWaitingStepIndex(activeIndex)].message;
}

function didCallAi(res, sources) {
  if (!res || res.status !== 'ok') return false;
  if (sources.length > 0) return true;
  if (!res.answer || res.answer === NO_MESSAGES_ANSWER) return false;
  return true;
}

function toCount(value) {
  const num = Math.floor(Number(value));
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function pluralS(count) {
  return count === 1 ? '' : 's';
}

function makeStep(step, state, note = '') {
  return { step, label: stepFriendly(step), state, note };
}

function skippedSteps(steps) {
  return steps.map((step) => makeStep(step, 'skipped'));
}

function isErrorLike(value) {
  if (!value || typeof value !== 'object') return false;
  if (value instanceof Error) return true;
  if (typeof value.status === 'number') return true;
  if (!value.status && typeof value.code === 'string') return true;
  return false;
}

/**
 * Derives the 7 gateway safety steps from an `/api/ask` response and/or error.
 *
 * Covers all 8 user-facing states:
 * 1. `ok` clean (7/7 passed, `data_selection` note `"N found"`)
 * 2. Partial suspicious removal (`sanitization` note `"N removed"` / `"M hidden · N removed"`, remaining passed)
 * 3. All selected messages removed (`sanitization` ended, last 3 steps skipped)
 * 4. Secret in question (`alarm: true` -> `sanitization` alert, remaining steps ran)
 * 5. `no_access` (`authorization` stopped, last 5 steps skipped)
 * 6. `needs_target` (`data_selection` ended neutrally, last 4 steps skipped)
 * 7. `503 SECURITY_CHECK_UNAVAILABLE` (`sanitization` stopped, AI not called, last 3 steps skipped)
 * 8. `502 PROVIDER_ERROR` / `504 TIMEOUT` (`ask_ai` stopped, last 2 steps skipped)
 */
export function stepsFromResponse(response, error = null) {
  let res = response;
  let err = error;

  if (!err && isErrorLike(res)) {
    err = res;
    res = null;
  }

  if (err) {
    const code = typeof err.code === 'string' ? err.code.toUpperCase() : '';
    const status = Number(err.status) || 0;

    if (code === 'SECURITY_CHECK_UNAVAILABLE' || status === 503) {
      return [
        makeStep('identity', 'done'),
        makeStep('authorization', 'done'),
        makeStep('data_selection', 'done'),
        makeStep('sanitization', 'stopped', 'Security check down'),
        ...skippedSteps(GATEWAY_STEPS.slice(4)),
      ];
    }

    if (code === 'PROVIDER_ERROR' || code === 'TIMEOUT' || status === 502 || status === 504) {
      const aiNote = code === 'TIMEOUT' || status === 504 ? 'Timed out' : 'AI error';
      return [
        makeStep('identity', 'done'),
        makeStep('authorization', 'done'),
        makeStep('data_selection', 'done'),
        makeStep('sanitization', 'done'),
        makeStep('ask_ai', 'stopped', aiNote),
        ...skippedSteps(GATEWAY_STEPS.slice(5)),
      ];
    }

    if (code === 'UNAUTHENTICATED' || status === 401) {
      return [
        makeStep('identity', 'stopped', 'Sign in required'),
        ...skippedSteps(GATEWAY_STEPS.slice(1)),
      ];
    }

    if (!res) {
      return [];
    }
  }

  if (!res || typeof res !== 'object') {
    return [];
  }

  const security = res.security || {};
  const masked = toCount(security.masked);
  const suspicious = toCount(security.suspicious);
  const blocked = toCount(security.blocked);
  const alarm = security.alarm === true;
  const sources = Array.isArray(res.sources) ? res.sources : [];

  if (res.status === 'no_access') {
    return [
      makeStep('identity', 'done'),
      makeStep('authorization', 'stopped', 'No access'),
      ...skippedSteps(GATEWAY_STEPS.slice(2)),
    ];
  }

  if (res.status === 'needs_target') {
    return [
      makeStep('identity', 'done'),
      makeStep('authorization', 'done'),
      makeStep('data_selection', 'ended', 'Pick # or @'),
      ...skippedSteps(GATEWAY_STEPS.slice(3)),
    ];
  }

  if (res.status === 'action_proposed') {
    const actionSanitizeNote = alarm ? 'Secret in action' : masked > 0 ? `${masked} hidden` : '';
    const actionSanitizeState = alarm ? 'alert' : masked > 0 ? 'note' : 'done';
    return [
      makeStep('identity', 'done'),
      makeStep('authorization', 'done'),
      makeStep('data_selection', 'skipped'),
      makeStep('sanitization', actionSanitizeState, actionSanitizeNote),
      makeStep('ask_ai', 'skipped'),
      makeStep('response_check', 'skipped'),
      makeStep('presentation', 'done'),
    ];
  }

  if (!didCallAi(res, sources)) {
    if (suspicious > 0) {
      const sanitizeNotes = [
        masked > 0 ? `${masked} hidden` : '',
        `${suspicious} removed`,
      ].filter(Boolean);
      return [
        makeStep('identity', 'done'),
        makeStep('authorization', 'done'),
        makeStep('data_selection', 'done', `${suspicious} found`),
        makeStep('sanitization', 'ended', sanitizeNotes.join(' · ')),
        ...skippedSteps(GATEWAY_STEPS.slice(4)),
      ];
    }
    return [
      makeStep('identity', 'done'),
      makeStep('authorization', 'done'),
      makeStep('data_selection', 'ended', 'Nothing found'),
      ...skippedSteps(GATEWAY_STEPS.slice(3)),
    ];
  }

  const sanitizeNotes = [
    alarm ? 'Secret in question' : masked > 0 ? `${masked} hidden` : '',
    suspicious > 0 ? `${suspicious} removed` : '',
  ].filter(Boolean);
  let sanitizeState = 'done';
  if (alarm) sanitizeState = 'alert';
  else if (sanitizeNotes.length > 0) sanitizeState = 'note';

  return [
    makeStep('identity', 'done'),
    makeStep('authorization', 'done'),
    makeStep('data_selection', 'done', `${sources.length} found`),
    makeStep('sanitization', sanitizeState, sanitizeNotes.join(' · ')),
    makeStep('ask_ai', 'done'),
    makeStep(
      'response_check',
      blocked > 0 ? 'note' : 'done',
      blocked > 0 ? `${blocked} link${pluralS(blocked)} removed` : '',
    ),
    makeStep('presentation', 'done'),
  ];
}
