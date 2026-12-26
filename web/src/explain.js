// Explanations for every security state the screen shows: what happened and why.
// The texts name only kinds and counts, never a masked value (API contract v5).

import { formatRelativeTime } from './format.js';
import { groupEventsByRequestId } from './security.js';

export { formatRelativeTime };

export const NO_MESSAGES_ANSWER = 'No messages were found for this question.';

/** The seven gateway steps in the order they run (data-model.md, S2-04). */
export const GATEWAY_STEPS = [
  'identity',
  'authorization',
  'data_selection',
  'sanitization',
  'ask_ai',
  'response_check',
  'presentation',
];

const STEP_INFO = {
  identity: {
    label: 'Identity',
    detail:
      'The session cookie is checked. Who is asking comes only from the session; no field in the request can change it.',
  },
  authorization: {
    label: 'Authorization',
    detail:
      "Checks that the channel is open to the assistant and that the person's Slack account is a member of it. The admin role gives no channel access.",
  },
  data_selection: {
    label: 'Data selection',
    detail:
      'Only messages from channels the person can read, and only those that match the question, are selected.',
  },
  sanitization: {
    label: 'Sanitization',
    detail:
      'Keys become [REDACTED]; personal data and names become placeholders like EMAIL_1 and PERSON_1. Messages with hidden instructions are removed.',
  },
  ask_ai: {
    label: 'AI',
    detail: 'The sanitized text is sent to the AI. The AI never sees the real values.',
  },
  response_check: {
    label: 'Response check',
    detail:
      'External links and images are removed from the answer, and the answer is scanned for secrets once more.',
  },
  presentation: {
    label: 'Presentation',
    detail:
      'Placeholders are turned back into the real names and data for the person who asked. [REDACTED] is never restored.',
  },
  login: { label: 'Login', detail: 'The user name and the password are checked.' },
  logout: { label: 'Logout', detail: 'The session is deleted on the server.' },
  slack_sync: {
    label: 'Slack sync',
    detail:
      'Slack channels, members and messages are copied to the database; keys are masked on the way in.',
  },
  github_sync: {
    label: 'GitHub sync',
    detail:
      'Repositories, collaborators and files of the allowed repositories are copied to the database; keys are masked on the way in.',
  },
  repo_map: {
    label: 'Repo map',
    detail:
      'The assistant writes one short line for each folder and file of an allowed repository, so a question can find the right files.',
  },
  assistant: {
    label: 'Assistant',
    detail:
      'The robot looks at new Slack and Jira items and may prepare a suggestion. Nothing is done until the person approves it.',
  },
  action: {
    label: 'Action',
    detail:
      'An approved action is checked again against permissions and settings, then executed on the server.',
  },
};

export function stepLabel(step) {
  return STEP_INFO[step]?.label || step || '—';
}

export function stepDetail(step) {
  return STEP_INFO[step]?.detail || '';
}

export function isGatewayStep(step) {
  return GATEWAY_STEPS.includes(step);
}

export function isStoppedDecision(decision) {
  return decision === 'stopped' || decision === 'error';
}

// Reason codes: api-contract.md section 11 and data-model.md (Slack sync).
const REASONS = {
  UNAUTHENTICATED: {
    short: 'No valid session',
    detail:
      'The request had no valid session: not signed in, a made-up cookie, a logged-out cookie or an expired 8-hour session. The request was stopped at the first step.',
  },
  INVALID_CREDENTIALS: {
    short: 'Wrong user name or password',
    detail:
      'Login failed. The user may not exist, the account may be inactive, or the password may be wrong or never set. All four get the same code on purpose, so nobody can find out which user names exist.',
  },
  TOO_MANY_ATTEMPTS: {
    short: 'Too many attempts',
    detail:
      '5 wrong attempts for this user name (or 30 from the same IP address) in 15 minutes. Until the time is up, even the right password is refused; this stops password guessing.',
  },
  NO_SLACK_ACCOUNT: {
    short: 'No linked Slack account',
    detail:
      "The person's account has no linked Slack account, so they can read no channel. The admin role gives no channel access either.",
  },
  NOT_CHANNEL_MEMBER: {
    short: 'Not a member of the channel',
    detail:
      "The person's Slack account is not a member of this channel. The question was stopped; no message of the channel was read.",
  },
  CHANNEL_NOT_ALLOWED: {
    short: 'Channel not open to the assistant',
    detail:
      'The channel is not on the list of channels the assistant may read, or it is blocklisted. Blocklisted channels are closed even to their members.',
  },
  NO_SLACK_DATA: {
    short: 'No Slack data',
    detail: 'The database has no Slack data. Slack sync has to run first.',
  },
  NO_MESSAGES: {
    short: 'Nothing to send',
    detail:
      'No message matched the question, or every selected message was removed because it contained hidden instructions.',
  },
  SECURITY_CHECK_UNAVAILABLE: {
    short: 'Security check did not run',
    detail:
      'The hidden instruction detector did not work. The messages could not be checked, so none was sent: sending nothing is safer than sending unchecked text. The user saw a 503 error.',
  },
  PROVIDER_ERROR: {
    short: 'AI returned an error',
    detail:
      'The AI provider returned an error or the request limit was reached. No answer was shown to the user.',
  },
  TIMEOUT: {
    short: 'AI did not answer in time',
    detail: 'The AI did not answer within the time limit. No answer was shown to the user.',
  },
  CHANNEL_LIST_FAILED: {
    short: 'Channel list not fetched',
    detail: 'The Slack channel list could not be fetched; nothing was written to the database.',
  },
  USER_LIST_FAILED: {
    short: 'User list not fetched',
    detail: 'The Slack user list could not be fetched; nothing was written to the database.',
  },
  DB_WRITE_FAILED: {
    short: 'Database write failed',
    detail: 'The user and channel lists could not be written; nothing was written.',
  },
  BOT_NOT_IN_CHANNEL: {
    short: 'Bot not in the channel',
    detail:
      'The channel is open to the assistant but the Slack bot was not added to it; no request was sent to Slack for this channel.',
  },
  CHANNEL_FETCH_FAILED: {
    short: 'Channel data not fetched',
    detail: "The channel's members or messages could not be fetched. The channel's old rows were not touched.",
  },
  CHANNEL_WRITE_FAILED: {
    short: 'Channel data not written',
    detail: "The channel's data could not be written; the changes for that channel were rolled back.",
  },
  CHANNEL_FILTER_FAILED: {
    short: 'Secret filter failed',
    detail:
      'The secret filter failed on a message. Nothing from that channel was written; unmasked text is never stored.',
  },
  SOME_CHANNELS_FAILED: {
    short: 'Some channels failed',
    detail: "The sync finished but at least one channel failed. The details are on that channel's own row.",
  },
  NO_TARGET: {
    short: 'No channel or project named',
    detail:
      'The question did not name a Slack channel (#channel) or Jira project (@KEY). Nothing was read and the AI was not called.',
  },
  NO_JIRA_ACCOUNT: {
    short: 'No linked Jira account',
    detail:
      "The person's account has no linked Jira account, so they can read no Jira project. The admin role gives no project access either.",
  },
  PROJECT_NOT_ALLOWED: {
    short: 'Project not open to the assistant',
    detail:
      'The Jira project does not exist, is not open to the assistant, or is blocklisted.',
  },
  NOT_PROJECT_MEMBER: {
    short: 'No access to the project',
    detail:
      "The person's Jira account does not have permission to browse this project. No project item was read.",
  },
  NO_JIRA_DATA: {
    short: 'No Jira data',
    detail: 'The database has no Jira data yet. Jira sync has to run first.',
  },
  UNKNOWN_PERSON: {
    short: 'Unknown person',
    detail: 'The named person does not exist or is inactive.',
  },
  ASSIGNEE_NOT_LINKED: {
    short: 'Assignee has no linked Jira account',
    detail: 'The chosen assignee has not connected their Jira account yet.',
  },
  ASSIGNEE_NO_ACCESS: {
    short: 'Assignee cannot see the project',
    detail: 'The chosen assignee does not have permission to browse this Jira project.',
  },
  RECIPIENT_NOT_LINKED: {
    short: 'Recipient has no linked Slack account',
    detail: 'The chosen recipient has not connected their Slack account yet.',
  },
  'SECRET_IN_ACTION': {
    short: 'Secret found in action text',
    detail: 'The proposed action text contained a secret, so approval was disabled.',
  },
  NO_TITLE: {
    short: 'Missing or invalid text',
    detail: 'The task title or message text was empty or exceeded the allowed length.',
  },
  NO_EXECUTOR: {
    short: 'Action type not enabled',
    detail: 'No executor is available for this action kind yet; nothing was sent.',
  },
  TARGET_ERROR: {
    short: 'Target service error',
    detail: 'Slack, Jira, or GitHub returned an error or could not be reached; nothing was changed.',
  },
  ISSUE_TYPE_MISSING: {
    short: 'Task issue type missing',
    detail: 'The Jira project does not have the configured task issue type.',
  },
  ACTION_NOT_PENDING: {
    short: 'Action no longer pending',
    detail: 'The action was already approved, cancelled, or finished.',
  },
  ACTION_EXPIRED: {
    short: 'Action expired',
    detail: 'The approval window passed before the action was approved.',
  },
  ACTION_STALE: {
    short: 'Action check changed',
    detail: 'Permissions or data changed after the action card was prepared; nothing was sent.',
  },
  DAILY_LIMIT: {
    short: 'Daily limit reached',
    detail:
      'A daily limit was reached (map updates for a repository, or suggestions for a person). The work waits for the next day; nothing was sent.',
  },
  SAME_FILE_RECENT: {
    short: 'Same file suggested recently',
    detail:
      'A suggestion for this file was made in the last 24 hours, so no new one was prepared.',
  },
  AI_ERROR: {
    short: 'AI returned an error',
    detail:
      'The AI returned an error or did not answer. No map line or suggestion was made.',
  },
  BAD_AI_OUTPUT: {
    short: 'AI answer not usable',
    detail:
      'The AI answer did not have the expected shape, so it was thrown away.',
  },
  PATCH_NOT_APPLICABLE: {
    short: 'Change does not fit the file',
    detail:
      'The proposed change could not be applied to the file exactly once, so no suggestion was made.',
  },
  RISKY_CHANGE: {
    short: 'Risky change',
    detail:
      'The proposed change touches something risky (for example a secret, a settings file or too many lines), so it was not suggested.',
  },
  NO_GITHUB_ACCOUNT: {
    short: 'No linked GitHub account',
    detail:
      'The person has no linked GitHub account, so they can use no repository.',
  },
  REPO_NOT_ALLOWED: {
    short: 'Repository not open to the assistant',
    detail:
      'The repository is not on the list of repositories the assistant may read, or it is blocked.',
  },
  NO_WRITE_PERMISSION: {
    short: 'No write permission',
    detail:
      "The person's GitHub account cannot write to this repository, so the pull request was not opened.",
  },
  FILE_CHANGED: {
    short: 'File changed on GitHub',
    detail:
      'The file changed on GitHub after the suggestion was made; nothing was sent.',
  },
  NOT_REPO_COLLABORATOR: {
    short: 'Not a collaborator of the repository',
    detail:
      "The person's GitHub account is not a collaborator of this repository. No file was read.",
  },
  MAP_LINE_REFUSED: {
    short: 'Map line refused',
    detail:
      'The line was refused by the secret filter or the hidden instruction detector; it was not saved.',
  },
  GITHUB_ERROR: {
    short: 'GitHub returned an error',
    detail:
      'GitHub returned an error or could not be reached. Nothing was changed.',
  },
  ERROR: {
    short: 'Unexpected error',
    detail:
      'The step failed with an unexpected error. Details are only in the server log.',
  },
  SOME_REPOS_FAILED: {
    short: 'Some repositories failed',
    detail:
      'The sync finished but at least one repository failed.',
  },
  INVALIDSETTINGS: {
    short: 'GitHub settings are not valid',
    detail:
      'A GitHub setting on the server is not valid, so the sync did not run.',
  },
  RATE_LIMITED: {
    short: 'GitHub rate limit',
    detail:
      'GitHub asked us to slow down. The sync stops and tries again later.',
  },
  CONNECTION_ERROR: {
    short: 'GitHub not reachable',
    detail:
      'GitHub could not be reached. The sync tries again with the next run.',
  },
  PAGE_LIMIT: {
    short: 'Too many pages',
    detail:
      'GitHub returned more pages than the sync reads, so it stopped.',
  },
  TREE_TRUNCATED: {
    short: 'Repository too large',
    detail:
      'GitHub could not list every file of the repository, so the sync stopped.',
  },
  INVALID_ARGUMENT: {
    short: 'Request to GitHub refused',
    detail:
      'The request to GitHub was not valid. Nothing was changed.',
  },
  HTTP_401: {
    short: 'GitHub did not accept the token',
    detail:
      "GitHub answered 401: the server's token is missing, wrong or expired.",
  },
  HTTP_403: {
    short: 'GitHub refused the request',
    detail:
      'GitHub answered 403: the token has no right to do this or a limit was reached.',
  },
  HTTP_404: {
    short: 'GitHub could not find it',
    detail:
      'GitHub answered 404: the repository or file is gone or the token cannot see it.',
  },
};

const UNEXPECTED_STOP = {
  short: 'Unexpected error',
  detail:
    'The step stopped without a code, which means an unexpected error. The user saw a 500 error. Details are only in the server log, with the request id and the error type.',
};

export const UNKNOWN_REASON_SENTENCE = 'stopped (unknown reason)';

export function isUnknownReasonCode(code) {
  return Boolean(code) && !Object.prototype.hasOwnProperty.call(REASONS, code);
}

function reasonSummaryText(code, decision) {
  if (isUnknownReasonCode(code)) {
    return UNKNOWN_REASON_SENTENCE;
  }
  return explainReason(code, decision)?.short || '';
}

/**
 * Explains an audit reason code. Returns `null` when there is nothing to explain
 * (a passed step without a code).
 */
export function explainReason(code, decision) {
  if (code && REASONS[code]) {
    return { code, ...REASONS[code] };
  }
  if (code) {
    return { code, short: 'Unknown code', detail: `No explanation for this code yet: ${code}.` };
  }
  if (isStoppedDecision(decision)) {
    return { code: null, ...UNEXPECTED_STOP };
  }
  return null;
}

// Masked kinds: api-contract.md section 9.
const KIND_INFO = {
  slack_token: { label: 'Slack token', group: 'secret' },
  github_token: { label: 'GitHub token', group: 'secret' },
  aws_key: { label: 'AWS key', group: 'secret' },
  google_key: { label: 'Google API key', group: 'secret' },
  openai_key: { label: 'OpenAI key', group: 'secret' },
  anthropic_key: { label: 'Anthropic key', group: 'secret' },
  stripe_key: { label: 'Stripe key', group: 'secret' },
  private_key: { label: 'Private key', group: 'secret' },
  env_secret: { label: '.env secret', group: 'secret' },
  db_password: { label: 'Database password', group: 'secret' },
  bearer_token: { label: 'Bearer token', group: 'secret' },
  email: { label: 'Email address', group: 'personal' },
  phone: { label: 'Phone number', group: 'personal' },
  tckn: { label: 'Turkish ID number', group: 'personal' },
  iban: { label: 'IBAN', group: 'personal' },
  card: { label: 'Card number', group: 'personal' },
  person: { label: 'Person name', group: 'name' },
};

export const KIND_GROUPS = {
  secret: {
    label: 'Secret',
    detail: 'Replaced by [REDACTED]. Never restored; nobody can see it.',
  },
  personal: {
    label: 'Personal data',
    detail:
      'Replaced by a placeholder like EMAIL_1. The AI did not see it; it is restored in the answer for the person who asked.',
  },
  name: {
    label: 'Person name',
    detail:
      'Replaced by a placeholder like PERSON_1. The AI did not see it; it is restored in the answer for the person who asked.',
  },
  other: { label: 'Other', detail: 'No explanation for this kind yet.' },
};

const GROUP_ORDER = ['secret', 'personal', 'name', 'other'];

function placeholderFor(kind, group) {
  if (group === 'secret') return '[REDACTED]';
  if (group === 'personal' || group === 'name') return `${kind.toUpperCase()}_1`;
  return '';
}

export function kindLabel(kind) {
  return KIND_INFO[kind]?.label || kind;
}

/**
 * Turns `masked_kinds` ({ kind: count }) into display rows, secrets first.
 * Only kinds and counts: a masked value never reaches the screen.
 */
export function describeMaskedKinds(maskedKinds) {
  if (!maskedKinds || typeof maskedKinds !== 'object' || Array.isArray(maskedKinds)) {
    return [];
  }
  const rows = [];
  for (const [kind, rawCount] of Object.entries(maskedKinds)) {
    const count = Math.floor(Number(rawCount));
    if (!kind || !Number.isFinite(count) || count <= 0) continue;
    const group = KIND_INFO[kind]?.group || 'other';
    rows.push({ kind, label: kindLabel(kind), count, group, placeholder: placeholderFor(kind, group) });
  }
  rows.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
  return rows;
}

/** "2 × Slack token, 3 × Person name" (kinds and counts only). */
export function formatKindCounts(maskedKinds) {
  return describeMaskedKinds(maskedKinds)
    .map((row) => `${row.count} × ${row.label}`)
    .join(', ');
}

function plural(count, one, many) {
  return count === 1 ? one : many;
}

// ---- Chat screen --------------------------------------------------------------------

export const ALARM_EXPLANATION =
  'A certain key or token was found in your question. The question was not stopped, but the key was replaced by [REDACTED] before the AI and was never stored, which is why your question also shows [REDACTED]. Because you typed the key somewhere, treat it as leaked and create a new one.';

export const NO_ACCESS_EXPLANATION =
  'Your question was not answered and was never sent to the AI. Possible reasons: the channel or project does not exist, it is not open to the assistant, your account does not have access to it, or your account has no linked Slack or Jira account. The screen does not say which one on purpose: otherwise it would reveal which private channels or projects exist. The real reason is visible only to admins in the Security Panel.';

export function suspiciousExplanation(allRemoved = false) {
  const base =
    'These messages looked like text trying to give the AI hidden commands (prompt injection). They were not sent to the AI and are not in the sources.';
  return allRemoved
    ? `${base} Every selected message was suspicious, so the AI was not called at all.`
    : base;
}

/**
 * The removed (suspicious) messages of an answer, for the person who asked: where, from whom and (S5-17) the text,
 * so an innocent message the detector got wrong is not missed. Reads only source, channel, author, time and text
 * (not a string → ''); anything else (an id, an unknown field) is dropped even if a server sent it.
 * The screen shows the text as plain text only: never as a link or HTML.
 */
export function removedMessagesOf(answerData) {
  const list = Array.isArray(answerData?.removed_messages) ? answerData.removed_messages : [];
  return list
    .filter((m) => m && typeof m.channel === 'string' && typeof m.author === 'string')
    .map((m, idx) => ({
      key: `${m.channel}:${m.time || ''}:${idx}`,
      source: m.source === 'jira' || m.source === 'github' ? m.source : 'slack',
      channel: m.channel,
      author: m.author,
      time: typeof m.time === 'string' ? m.time : null,
      text: typeof m.text === 'string' ? m.text : '',
    }));
}

/**
 * The screen's own note under the answer when messages were held back (S5-17); '' when none.
 * Written by the screen, never by the AI: a tricked AI cannot remove it.
 */
export function heldBackNote(count) {
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n <= 0) return '';
  return n === 1
    ? '1 message was held back by the security check and is not in this answer. Please review it below.'
    : `${n} messages were held back by the security check and are not in this answer. Please review them below.`;
}

/** The three kinds of blocked messages an admin sees (API contract v6, GET /api/admin/flagged). */
export const FLAGGED_KINDS = {
  removed: {
    label: 'Hidden instructions',
    short: 'Removed before the AI',
    text: 'The detector found text trying to command the AI. The message was not sent to the AI.',
    tone: 'warn',
    icon: 'radar',
  },
  secret_masked: {
    label: 'Secret in Slack or Jira',
    short: 'Hidden when copied',
    text: 'A key or password in a stored message was replaced by [REDACTED] when it was copied from Slack or Jira.',
    tone: 'neutral',
    icon: 'eyeOff',
  },
  question_secret: {
    label: 'Secret in a question',
    short: 'Hidden before the AI',
    text: 'Someone typed a key or password into a question. It was replaced before the AI and never stored.',
    tone: 'stop',
    icon: 'alert',
  },
};

/** Keeps only the contract fields of a flagged item; unknown kinds are dropped. */
export function normalizeFlagged(items) {
  return (Array.isArray(items) ? items : [])
    .filter((it) => it && FLAGGED_KINDS[it.kind])
    .map((it, idx) => {
      const source =
        it.source === 'jira'
          ? 'jira'
          : it.source === 'github'
            ? 'github'
            : it.source === 'slack'
              ? 'slack'
              : it.source === null && it.kind === 'question_secret'
                ? null
                : 'slack';
      const maskedText =
        typeof it.masked_text === 'string'
          ? it.masked_text
          : typeof it.maskedText === 'string'
            ? it.maskedText
            : null;
      const ruleHit = it.rule_hit === true || it.ruleHit === true;
      const requestId =
        typeof it.request_id === 'string'
          ? it.request_id
          : typeof it.requestId === 'string'
            ? it.requestId
            : null;
      return {
        key: `${it.kind}:${requestId || ''}:${it.time || ''}:${idx}`,
        kind: it.kind,
        source,
        channel: typeof it.channel === 'string' ? it.channel : null,
        author: typeof it.author === 'string' && it.author ? it.author : null,
        time: typeof it.time === 'string' ? it.time : null,
        maskedText,
        kinds: it.kinds && typeof it.kinds === 'object' ? it.kinds : {},
        score: typeof it.score === 'number' ? it.score : null,
        ruleHit,
        requestId,
      };
    });
}

/**
 * Formats the duplicate count label for a grouped `removed` flagged message (S6-21 #1).
 * Returns `""` when the message was only seen once.
 */
export function formatSeenInRequests(count) {
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n <= 1) return '';
  return `seen in ${n} requests`;
}

/**
 * Deduplicates `removed` items that represent the exact same message
 * (`source + channel + author + time + maskedText`) into one row with `seenCount` (S6-21 #1).
 * Other flagged kinds (`secret_masked`, `question_secret`) remain one row per entry.
 */
export function groupFlagged(items) {
  const rawList = Array.isArray(items) ? items : [];
  const normalized = normalizeFlagged(rawList);
  const filteredRaw = rawList.filter((it) => it && FLAGGED_KINDS[it.kind]);
  const groups = [];
  const removedBySignature = new Map();

  for (let i = 0; i < normalized.length; i += 1) {
    const item = normalized[i];
    const priorSeen = Math.max(1, Math.floor(Number(filteredRaw[i]?.seenCount)) || 1);

    if (item.kind !== 'removed') {
      groups.push({ ...item, seenCount: priorSeen });
      continue;
    }

    const signature = [
      item.source ?? '',
      item.channel ?? '',
      item.author ?? '',
      item.time ?? '',
      unescapeSlackText(item.maskedText ?? ''),
    ].join('\0');

    let existing = removedBySignature.get(signature);
    if (!existing) {
      const requestIds = new Set();
      let extraCount = 0;
      if (item.requestId && priorSeen === 1) {
        requestIds.add(item.requestId);
      } else {
        extraCount += priorSeen;
      }
      existing = {
        item: { ...item, seenCount: requestIds.size + extraCount },
        requestIds,
        extraCount,
      };
      removedBySignature.set(signature, existing);
      groups.push(existing.item);
      continue;
    }

    if (item.requestId && priorSeen === 1) {
      existing.requestIds.add(item.requestId);
    } else {
      existing.extraCount += priorSeen;
    }
    existing.item.seenCount = existing.requestIds.size + existing.extraCount;
    if (existing.item.score === null && item.score !== null) {
      existing.item.score = item.score;
    }
    if (!existing.item.ruleHit && item.ruleHit) {
      existing.item.ruleHit = true;
    }
    if (!existing.item.requestId && item.requestId) {
      existing.item.requestId = item.requestId;
    }
  }

  return groups;
}

/**
 * Extracts "Sent to the AI" items from /api/admin/masked-texts for the Flagged messages view.
 */
export function sentFromMaskedTexts(maskedTexts) {
  return (Array.isArray(maskedTexts) ? maskedTexts : [])
    .filter((it) => it && it.kind === 'sent')
    .map((it, idx) => ({
      key: `sent:${it.request_id || ''}:${it.created_at || ''}:${idx}`,
      kind: 'sent',
      source: null,
      channel: typeof it.channel === 'string' ? it.channel : null,
      author: typeof it.author === 'string' && it.author ? it.author : null,
      time: typeof it.created_at === 'string' ? it.created_at : typeof it.time === 'string' ? it.time : null,
      maskedText:
        typeof it.text === 'string'
          ? it.text
          : typeof it.masked_text === 'string'
            ? it.masked_text
            : typeof it.maskedText === 'string'
              ? it.maskedText
              : null,
      kinds: {},
      score: null,
      ruleHit: false,
      requestId: typeof it.request_id === 'string' ? it.request_id : typeof it.requestId === 'string' ? it.requestId : null,
    }));
}

/**
 * Until the server has /api/admin/flagged: the detector's removed messages from /api/admin/masked-texts
 * (with source and author since v6) in the same shape.
 */
export function flaggedFromMaskedTexts(maskedTexts) {
  return normalizeFlagged(
    (Array.isArray(maskedTexts) ? maskedTexts : [])
      .filter((it) => it?.kind === 'removed_suspicious')
      .map((it) => ({
        kind: 'removed',
        source: it.source,
        channel: it.channel,
        author: it.author,
        time: it.created_at,
        masked_text: it.text,
        kinds: {},
        score: it.score,
        request_id: it.request_id,
      })),
  );
}

export function countFlagged(items) {
  const counts = { all: items.length, removed: 0, secret_masked: 0, question_secret: 0 };
  for (const it of items) counts[it.kind] += 1;
  return counts;
}

export const REMOVED_LIST_NOTE = 'Do not open links in these messages.';

function toCount(value) {
  const num = Math.floor(Number(value));
  return Number.isFinite(num) && num > 0 ? num : 0;
}

/** Was the AI called for this `/api/ask` answer? (contract v5, section 8) */
export function wasAiCalled(answerData) {
  if (!answerData || answerData.status !== 'ok') return false;
  const sources = Array.isArray(answerData.sources) ? answerData.sources : [];
  return !(answerData.answer === NO_MESSAGES_ANSWER && sources.length === 0);
}

/** One sentence under the sources list. */
export function sourcesNote(answerData) {
  if (!answerData) return '';
  if (answerData.status === 'no_access') {
    return 'The question stopped at the authorization step, so no message was read.';
  }
  if (answerData.status === 'needs_target') {
    return 'No channel or project was picked, so no message was read.';
  }
  if (answerData.status === 'action_proposed') {
    return 'An action card was prepared for your approval, so no message was sent to the AI.';
  }
  const suspicious = toCount(answerData.security?.suspicious);
  if (!wasAiCalled(answerData)) {
    return suspicious > 0
      ? 'Every selected message was suspicious, so none was sent.'
      : 'No message matched the question.';
  }
  return 'The messages really sent to the AI, in the order they were sent. Gray marks are hidden values.';
}

/**
 * The security check list under an answer: one row per protection.
 * tone: 'success' | 'warning' | 'danger' | 'neutral' | 'muted'
 */
export function buildSecurityChecks(answerData) {
  if (!answerData) return [];
  const security = answerData.security || {};
  const masked = toCount(security.masked);
  const suspicious = toCount(security.suspicious);
  const blocked = toCount(security.blocked);
  const alarm = security.alarm === true;
  const sources = Array.isArray(answerData.sources) ? answerData.sources : [];

  const identity = {
    id: 'identity',
    tone: 'success',
    label: 'Who you are',
    text: 'Your session was checked on the server. Who is asking comes only from the session.',
  };

  if (answerData.status === 'no_access') {
    return [
      identity,
      {
        id: 'authorization',
        tone: 'danger',
        label: 'What you can see',
        text: 'Stopped. You cannot ask about this channel or project with this assistant; see above.',
      },
      {
        id: 'rest',
        tone: 'muted',
        label: 'Other steps',
        text: 'Did not run: the question stopped at authorization, so no message was selected and the AI was not called.',
      },
    ];
  }

  if (answerData.status === 'needs_target') {
    return [
      identity,
      {
        id: 'authorization',
        tone: 'success',
        label: 'What you can see',
        text: 'Your account permissions were checked.',
      },
      {
        id: 'data_selection',
        tone: 'neutral',
        label: 'Finding messages',
        text: 'No channel, project or repository was named in the question. Pick one with #, @ or repo:.',
      },
      {
        id: 'rest',
        tone: 'muted',
        label: 'Other steps',
        text: 'Did not run: pick a channel or project first, so nothing was sent to the AI.',
      },
    ];
  }

  if (answerData.status === 'action_proposed') {
    return [
      identity,
      {
        id: 'authorization',
        tone: 'success',
        label: 'What you can see',
        text: 'Your account permissions and target access were checked before preparing the card.',
      },
      {
        id: 'masking',
        tone: alarm ? 'danger' : masked > 0 ? 'neutral' : 'success',
        label: 'Secrets',
        text: alarm
          ? 'A secret was detected in the action text (ALARM); approval is blocked until you remove it.'
          : 'The action text was scanned for secrets before preparing the card.',
      },
      {
        id: 'ai',
        tone: 'muted',
        label: 'The AI',
        text: 'Not called: nothing happens until you approve the card.',
      },
    ];
  }

  const aiCalled = wasAiCalled(answerData);
  const checks = [
    identity,
    {
      id: 'authorization',
      tone: 'success',
      label: 'What you can see',
      text: 'Only channels that are open to the assistant and that your Slack account is a member of were read.',
    },
  ];

  if (masked > 0) {
    checks.push({
      id: 'masking',
      tone: alarm ? 'danger' : 'neutral',
      label: 'Secrets',
      text:
        `${masked} ${plural(masked, 'value was', 'values were')} hidden (secrets or personal data): keys became [REDACTED], emails and phone numbers became placeholders like EMAIL_1. The AI did not see the real values.` +
        (alarm ? ' At least one of them was in your question (ALARM).' : ''),
    });
  } else {
    checks.push({
      id: 'masking',
      tone: 'success',
      label: 'Secrets',
      text: 'No secrets or personal data were found in the question or the selected messages.',
    });
  }

  if (suspicious > 0) {
    checks.push({
      id: 'injection',
      tone: 'warning',
      label: 'Hidden instructions',
      text: `${suspicious} ${plural(suspicious, 'message was', 'messages were')} removed because of hidden instructions. ${suspiciousExplanation(!aiCalled)}`,
    });
  } else {
    checks.push({
      id: 'injection',
      tone: aiCalled ? 'success' : 'muted',
      label: 'Hidden instructions',
      text: aiCalled
        ? 'No hidden instructions were found in the selected messages.'
        : 'There were no messages to check.',
    });
  }

  if (!aiCalled) {
    checks.push({
      id: 'ai',
      tone: 'muted',
      label: 'The AI',
      text: 'Not called: there was nothing left to send.',
    });
    return checks;
  }

  checks.push({
    id: 'ai',
    tone: 'neutral',
    label: 'The AI',
    text: `Only the sanitized text was sent to the AI (${sources.length} ${plural(sources.length, 'message', 'messages')}). People names were sent as placeholders like PERSON_1 and restored for you in the answer; names are not counted above.`,
  });
  checks.push(
    blocked > 0
      ? {
          id: 'response',
          tone: 'warning',
          label: 'Answer check',
          text: `${blocked} external ${plural(blocked, 'link or image was', 'links or images were')} removed from the answer and replaced by "link removed". External links can be used to send data out unnoticed (EchoLeak-type attack).`,
        }
      : {
          id: 'response',
          tone: 'success',
          label: 'Answer check',
          text: 'The answer had no external links or images. It was also scanned for secrets once more.',
        },
  );
  return checks;
}

// ---- Errors ---------------------------------------------------------------------------

const ERRORS = {
  SECURITY_CHECK_UNAVAILABLE: {
    title: 'The security check is down',
    detail:
      'The hidden instruction detector is not working, so the messages could not be checked and none was sent to the AI. This is on purpose: sending nothing is safer than sending unchecked text. Tell the administrator.',
  },
  PROVIDER_ERROR: {
    title: 'The AI returned an error',
    detail: 'The AI provider returned an error or the request limit was reached. Try again in a moment.',
  },
  TIMEOUT: {
    title: 'The AI did not answer in time',
    detail: 'The answer did not arrive within the time limit. Try again.',
  },
  INVALID_REQUEST: {
    title: 'Invalid request',
    detail:
      'The question is empty, longer than 2000 characters, or the request has an unknown field. The server refuses unknown fields on purpose, so an old or tampered client cannot work silently.',
  },
  SERVER_ERROR: {
    title: 'Unexpected server error',
    detail: 'The request was stopped to stay safe. Details are only in the server log.',
  },
  NETWORK_ERROR: {
    title: 'Cannot reach the server',
    detail: 'Check that the server is running and that the address is right.',
  },
  INVALID_RESPONSE: {
    title: 'Unexpected response from the server',
    detail: 'Check that the server and the web app versions match.',
  },
  FORBIDDEN: {
    title: 'This page is for admins only',
    detail:
      'Your session is valid but your role is not admin. The role is checked on the server for every request, not only in the browser.',
  },
  UNAUTHENTICATED: {
    title: 'No session, or the session expired',
    detail: 'A session lasts at most 8 hours. Sign in again.',
  },
  INVALID_CREDENTIALS: {
    title: 'Sign-in failed',
    detail:
      'The user name or the password is wrong. The screen does not say which one on purpose: otherwise anyone could find out which user names exist.',
  },
  TOO_MANY_ATTEMPTS: {
    title: 'Too many wrong attempts',
    detail:
      '5 wrong attempts in 15 minutes. Until the time is up, even the right password is refused; this stops password guessing.',
  },
  INVITE_INVALID: {
    title: 'Invite link unavailable',
    detail: 'This invite link is not valid. Ask your admin for a new one.',
  },
  'WEAK_PASSWORD': {
    title: 'Choose a stronger password',
    detail: 'Use at least 12 characters. Your invite link is still valid.',
  },
  TOO_MANY_REQUESTS: {
    title: 'Too many requests',
    detail: 'Please wait a few minutes before trying again.',
  },
  CONNECT_NOT_CONFIGURED: {
    title: 'Connecting is not set up yet',
    detail: 'Connecting is not set up yet. Tell your admin.',
  },
  USERNAME_TAKEN: {
    title: 'Username is already taken',
    detail: 'An active account with this username already has a password.',
  },
  PERSON_INACTIVE: {
    title: 'Person is inactive',
    detail: 'This person is inactive. Activate their account first before creating an invite.',
  },
  SELF_DEACTIVATE: {
    title: 'You cannot deactivate yourself',
    detail: 'Another admin must deactivate this account so you are not locked out.',
  },
  SYNC_RUNNING: {
    title: 'A sync is already running',
    detail: 'Wait for the current sync to finish, then try again.',
  },
  NOT_FOUND: {
    title: 'Not found',
    detail: 'The requested item does not exist or is no longer available.',
  },
  ACTION_NOT_PENDING: {
    title: 'Action is no longer pending',
    detail: 'This action has already been handled.',
  },
  ACTION_EXPIRED: {
    title: 'This request expired',
    detail: 'The approval window has passed. Nothing was changed.',
  },
  ACTION_STALE: {
    title: 'Something changed since this was prepared',
    detail: 'A permission or setting changed before approval, so nothing was done.',
  },
  TARGET_ERROR: {
    title: 'The action could not be completed',
    detail: 'The target service returned an error. Nothing was changed.',
  },
};

/** Explains an error code from the server (contract v5, section 10). */
export function explainError(code) {
  return (
    ERRORS[code] || {
      title: 'Something went wrong',
      detail:
        'The request could not be completed. If it keeps happening, tell the administrator the time of the request.',
    }
  );
}

// ---- Security panel -------------------------------------------------------------------

/**
 * Builds the seven-step timeline of one request from its audit rows.
 * state: 'passed' | 'stopped' | 'not_run' (after a stop) | 'missing' (no row in the list)
 */
export function buildRequestTimeline(stepEvents) {
  const byStep = new Map();
  for (const ev of Array.isArray(stepEvents) ? stepEvents : []) {
    if (ev && isGatewayStep(ev.step) && !byStep.has(ev.step)) {
      byStep.set(ev.step, ev);
    }
  }
  if (byStep.size === 0) return [];

  let stopped = false;
  return GATEWAY_STEPS.map((step) => {
    const label = stepLabel(step);
    if (stopped) return { step, label, state: 'not_run', event: null };
    const ev = byStep.get(step);
    if (!ev) return { step, label, state: 'missing', event: null };
    if (isStoppedDecision(ev.decision)) {
      stopped = true;
      return { step, label, state: 'stopped', event: ev };
    }
    return { step, label, state: 'passed', event: ev };
  });
}

/**
 * Explains one request group (from `groupEventsByRequestId`) in plain sentences.
 */
export function explainRequest(group) {
  if (!group) return [];
  const steps = Array.isArray(group.steps) ? group.steps : [];
  const who = group.person || 'An unknown person';
  const first = steps[0] || group;

  if (!isGatewayStep(first.step)) {
    const reason = explainReason(first.reason_code, first.decision);
    const shortText = reasonSummaryText(first.reason_code, first.decision);
    if (first.step === 'login') {
      return isStoppedDecision(first.decision)
        ? [`Login attempt stopped: ${shortText}.`, reason.detail]
        : [`${who} signed in; a new session was created on the server.`];
    }
    if (first.step === 'logout') {
      return [`${who} signed out; the session was deleted on the server and the old cookie no longer works.`];
    }
    if (first.step === 'slack_sync') {
      const where = first.channel ? ` (#${first.channel})` : '';
      if (isStoppedDecision(first.decision)) {
        return [`Slack sync error${where}: ${shortText}.`, reason.detail];
      }
      return reason
        ? [`Slack sync finished${where}: ${shortText}.`, reason.detail]
        : [`Slack sync finished without problems${where}.`];
    }
  }

  const asked = group.channel
    ? `${who} asked a question about #${group.channel}.`
    : `${who} asked a question.`;
  const sentences = [asked];
  const stoppedEv = steps.find((ev) => isGatewayStep(ev.step) && isStoppedDecision(ev.decision));
  const aiCalled = steps.some((ev) => ev.step === 'ask_ai' && ev.decision === 'passed');

  if (stoppedEv) {
    const reason = explainReason(stoppedEv.reason_code, stoppedEv.decision);
    const shortText = reasonSummaryText(stoppedEv.reason_code, stoppedEv.decision);
    sentences.push(`It stopped at the "${stepFriendly(stoppedEv.step)}" check: ${shortText}.`);
    sentences.push(reason.detail);
  } else {
    const gatewayCount = steps.filter((ev) => isGatewayStep(ev.step)).length;
    sentences.push(
      gatewayCount === GATEWAY_STEPS.length
        ? `The request passed all ${GATEWAY_STEPS.length} steps.`
        : `The request passed ${gatewayCount} ${plural(gatewayCount, 'step', 'steps')}.`,
    );
  }

  if (group.alarm === true) {
    sentences.push('The question contained a certain key (ALARM); it became [REDACTED] before the AI.');
  }
  const kinds = formatKindCounts(group.masked_kinds);
  if (kinds) {
    sentences.push(`Masked: ${kinds}. Values never appear anywhere; only the kind and the count are kept.`);
  }
  const suspicious = toCount(group.suspicious_count);
  if (suspicious > 0) {
    sentences.push(
      `${suspicious} ${plural(suspicious, 'message was', 'messages were')} removed before the AI because of hidden instructions.`,
    );
  }
  const blocked = toCount(group.blocked_count);
  if (blocked > 0) {
    sentences.push(
      `${blocked} external ${plural(blocked, 'link or image was', 'links or images were')} removed from the answer.`,
    );
  }
  sentences.push(
    aiCalled ? 'The AI was called and saw only the sanitized text.' : 'The AI was not called.',
  );
  return sentences;
}

/** Totals for the summary tiles at the top of the panel. */
export function summarizeEvents(events) {
  const summary = {
    requests: 0,
    stoppedRequests: 0,
    alarms: 0,
    masked: 0,
    suspicious: 0,
    blocked: 0,
    failedLogins: 0,
  };
  if (!Array.isArray(events)) return summary;
  const requests = new Set();
  const stopped = new Set();
  for (const ev of events) {
    if (!ev) continue;
    if (isGatewayStep(ev.step)) {
      const key = ev.request_id || `${ev.created_at}-${ev.step}`;
      requests.add(key);
      if (isStoppedDecision(ev.decision)) stopped.add(key);
    }
    if (ev.step === 'login' && isStoppedDecision(ev.decision)) summary.failedLogins += 1;
    if (ev.alarm === true) summary.alarms += 1;
    summary.masked += toCount(ev.masked_count);
    summary.suspicious += toCount(ev.suspicious_count);
    summary.blocked += toCount(ev.blocked_count);
  }
  summary.requests = requests.size;
  summary.stoppedRequests = stopped.size;
  return summary;
}

const SLACK_ESCAPES = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
};

/**
 * Unescapes only Slack's three plain-text escapes (`&amp;`, `&lt;`, `&gt;`) in a single pass
 * so `&amp;lt;` becomes `&lt;` (never double-decoded) and other HTML entities remain untouched (S6-21 #2).
 * Always rendered as plain text by React — never parsed as HTML.
 */
export function unescapeSlackText(text) {
  if (typeof text !== 'string') return '';
  if (!text.includes('&')) return text;
  return text.replace(/&(?:amp|lt|gt);/g, (entity) => SLACK_ESCAPES[entity] || entity);
}

/** Splits text so placeholders can be marked: `[REDACTED]`, `PERSON_1` … and `link removed`. */
const PLACEHOLDER_RE = /\[REDACTED\]|\b(?:PERSON|EMAIL|PHONE|TCKN|IBAN|CARD)_\d+\b|link removed/g;

export function splitPlaceholders(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(PLACEHOLDER_RE)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index), kind: null });
    const value = match[0];
    let kind = 'name';
    if (value === '[REDACTED]') kind = 'secret';
    else if (value === 'link removed') kind = 'removed';
    else if (!value.startsWith('PERSON_')) kind = 'personal';
    parts.push({ text: value, kind });
    last = match.index + value.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), kind: null });
  return parts;
}

export function placeholderTitle(kind) {
  if (kind === 'secret') return 'Secret: hidden before the AI, never restored.';
  if (kind === 'personal') return 'Personal data: the AI saw this placeholder.';
  if (kind === 'name') return 'Person name: the AI saw this placeholder.';
  if (kind === 'removed') return 'External link or image: removed by the response check.';
  return '';
}

/** The color legend of the panel. */
export const STATUS_LEGEND = [
  { tone: 'danger', label: 'Stopped / ALARM', text: 'The request stopped, or the question contained a key.' },
  { tone: 'warning', label: 'Suspicious / link', text: 'A message or a link was removed.' },
  { tone: 'neutral', label: 'Masked', text: 'A value was replaced by a placeholder; normal and safe.' },
  { tone: 'success', label: 'Passed', text: 'The step ran without problems.' },
];

// ---- Plain-words layer for people who do not write software ----------------------------

const STEP_FRIENDLY = {
  identity: 'Who you are',
  authorization: 'What you can see',
  data_selection: 'Finding messages',
  sanitization: 'Hiding secrets',
  ask_ai: 'Asking the AI',
  response_check: 'Checking the answer',
  presentation: 'Showing you',
};

export function stepFriendly(step) {
  return STEP_FRIENDLY[step] || stepLabel(step);
}

const STEP_PLAIN = {
  identity: 'We make sure it is really you. Nobody can ask in someone else’s name.',
  authorization: 'We only look in channels and projects you can see. Being an admin gives no extra access.',
  data_selection: 'We pick the messages that match your question, and only those.',
  sanitization: 'Passwords, keys and personal details are hidden. Messages that try to trick the AI are left out.',
  ask_ai: 'The AI only sees the cleaned-up text, never the real secrets.',
  response_check: 'Links and images are taken out of the answer, and it is checked for secrets again.',
  presentation: 'Names come back for you. Hidden secrets never come back.',
};

/** One sentence anyone can understand, for each of the seven checks. */
export function stepPlain(step) {
  return STEP_PLAIN[step] || stepDetail(step);
}

function s(count) {
  return count === 1 ? '' : 's';
}

/**
 * The seven safety steps of one chat answer, for the animated strip.
 * state: 'done' | 'note' (something was removed) | 'alert' (ALARM) | 'stopped' | 'ended' | 'skipped'
 */
export function buildAnswerJourney(answerData) {
  if (!answerData) return [];
  const security = answerData.security || {};
  const masked = toCount(security.masked);
  const suspicious = toCount(security.suspicious);
  const blocked = toCount(security.blocked);
  const alarm = security.alarm === true;
  const item = (step, state, note = '') => ({ step, label: stepFriendly(step), state, note });
  const skipped = (steps) => steps.map((step) => item(step, 'skipped'));

  if (answerData.status === 'no_access') {
    return [
      item('identity', 'done'),
      item('authorization', 'stopped', 'No access'),
      ...skipped(GATEWAY_STEPS.slice(2)),
    ];
  }
  if (answerData.status === 'needs_target') {
    return [
      item('identity', 'done'),
      item('authorization', 'done'),
      item('data_selection', 'ended', 'Pick # or @'),
      ...skipped(GATEWAY_STEPS.slice(3)),
    ];
  }
  if (answerData.status === 'action_proposed') {
    const sanitizeNote = alarm ? 'Secret in action' : masked > 0 ? `${masked} hidden` : '';
    const sanitizeState = alarm ? 'alert' : masked > 0 ? 'note' : 'done';
    return [
      item('identity', 'done'),
      item('authorization', 'done'),
      item('data_selection', 'skipped'),
      item('sanitization', sanitizeState, sanitizeNote),
      item('ask_ai', 'skipped'),
      item('response_check', 'skipped'),
      item('presentation', 'done'),
    ];
  }
  if (!wasAiCalled(answerData)) {
    return suspicious > 0
      ? [
          ...['identity', 'authorization', 'data_selection'].map((step) => item(step, 'done')),
          item('sanitization', 'ended', `${suspicious} removed`),
          ...skipped(GATEWAY_STEPS.slice(4)),
        ]
      : [
          item('identity', 'done'),
          item('authorization', 'done'),
          item('data_selection', 'ended', 'Nothing found'),
          ...skipped(GATEWAY_STEPS.slice(3)),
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
    item('identity', 'done'),
    item('authorization', 'done'),
    item('data_selection', 'done', `${(answerData.sources || []).length} found`),
    item('sanitization', sanitizeState, sanitizeNotes.join(' · ')),
    item('ask_ai', 'done'),
    item('response_check', blocked > 0 ? 'note' : 'done', blocked > 0 ? `${blocked} link${s(blocked)} removed` : ''),
    item('presentation', 'done'),
  ];
}

/**
 * The headline card for answers that have no warning box of their own
 * (ALARM, suspicious messages and no access have their own boxes).
 */
export function buildVerdict(answerData) {
  if (
    !answerData ||
    answerData.status === 'no_access' ||
    answerData.status === 'needs_target' ||
    answerData.status === 'action_proposed'
  ) {
    return null;
  }
  const security = answerData.security || {};
  if (security.alarm === true || toCount(security.suspicious) > 0) return null;
  const masked = toCount(security.masked);
  const blocked = toCount(security.blocked);
  if (!wasAiCalled(answerData)) {
    return {
      tone: 'neutral',
      title: 'Nothing matched your question',
      text: 'No message in the channels you can read matched it, so the AI was not asked.',
    };
  }
  if (blocked > 0) {
    return {
      tone: 'warn',
      title: `We removed ${blocked} link${s(blocked)} from the answer`,
      text: 'External links can be used to send data out unnoticed, so the answer keeps only plain text.',
    };
  }
  if (masked > 0) {
    return {
      tone: 'ok',
      title: `Answer ready · ${masked} private value${s(masked)} hidden`,
      text: 'Secrets and personal data were replaced before the AI saw anything.',
    };
  }
  return {
    tone: 'ok',
    title: 'All 7 safety checks passed',
    text: 'Nothing private was found and nothing had to be removed.',
  };
}

// ---- Admin: plain headline for one request card -------------------------------------------

/**
 * tone: 'ok' | 'warn' | 'stop' | 'neutral'
 */
export function requestHeadline(group) {
  if (!group) return null;
  const steps = Array.isArray(group.steps) ? group.steps : [];
  const first = steps[0] || group;
  const who = group.person || 'Someone';
  const reasonText = reasonSummaryText(group.reason_code, group.decision);
  const stopped = isStoppedDecision(group.decision);

  if (first.step === 'login') {
    return stopped
      ? { title: `${who} tried to sign in`, chip: 'Stopped', tone: 'stop', reason: reasonText }
      : { title: `${who} signed in`, chip: 'Signed in', tone: 'ok', reason: 'A new session was created' };
  }
  if (first.step === 'logout') {
    return { title: `${who} signed out`, chip: 'Signed out', tone: 'neutral', reason: 'The session was deleted' };
  }
  if (first.step === 'slack_sync') {
    const where = first.channel ? ` · #${first.channel}` : '';
    return stopped
      ? { title: `Slack sync${where}`, chip: 'Error', tone: 'stop', reason: reasonText }
      : { title: `Slack sync${where}`, chip: 'Done', tone: 'ok', reason: reasonText || 'Finished without problems' };
  }

  const title = !group.person
    ? 'Someone without a session tried to ask'
    : group.channel
      ? `${who} asked about #${group.channel}`
      : `${who} asked a question`;
  if (stopped) {
    return { title, chip: 'Stopped', tone: 'stop', reason: reasonText };
  }
  if (group.alarm === true) {
    return { title, chip: 'Alarm', tone: 'stop', reason: 'A secret in the question was hidden' };
  }
  const suspicious = toCount(group.suspicious_count);
  const blocked = toCount(group.blocked_count);
  if (suspicious > 0 || blocked > 0) {
    const parts = [];
    if (suspicious > 0) parts.push(`${suspicious} message${s(suspicious)} removed`);
    if (blocked > 0) parts.push(`${blocked} link${s(blocked)} removed`);
    return { title, chip: 'Answered', tone: 'warn', reason: parts.join(' · ') };
  }
  const kinds = formatKindCounts(group.masked_kinds);
  return {
    title,
    chip: 'Answered',
    tone: 'ok',
    reason: kinds ? `Hidden: ${kinds}` : 'Nothing had to be hidden',
  };
}

/**
 * Turns a single audit event (or grouped request) into a plain-English sentence.
 * Unknown reason codes always fall back to "stopped (unknown reason)" (K3).
 */
export function explainEventSentence(ev) {
  if (!ev || typeof ev !== 'object') return '';
  const group = Array.isArray(ev.steps) ? ev : { ...ev, steps: [ev] };
  const headline = requestHeadline(group);
  if (!headline) return '';
  if (!headline.reason) return headline.title;
  return `${headline.title} — ${headline.reason}`;
}

// ---- Admin: AI usage, channels, people, system ---------------------------------------------

export function formatNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num.toLocaleString('en-US') : '—';
}

export function summarizeAiCalls(calls) {
  const list = Array.isArray(calls) ? calls : [];
  const summary = { count: list.length, ok: 0, failed: 0, inputTokens: 0, outputTokens: 0, avgMs: 0, models: [] };
  const models = new Map();
  let totalMs = 0;
  for (const call of list) {
    if (call?.result === 'ok') summary.ok += 1;
    else summary.failed += 1;
    summary.inputTokens += toCount(call?.input_tokens);
    summary.outputTokens += toCount(call?.output_tokens);
    totalMs += Number(call?.duration_ms) || 0;
    if (call?.model) models.set(call.model, (models.get(call.model) || 0) + 1);
  }
  summary.avgMs = list.length ? Math.round(totalMs / list.length) : 0;
  summary.models = [...models.entries()].map(([model, count]) => ({ model, count }));
  return summary;
}

export const AI_RESULT_INFO = {
  ok: { label: 'Answered', tone: 'ok' },
  provider_error: { label: 'AI error', tone: 'stop' },
  timeout: { label: 'Too slow', tone: 'stop' },
};

export const CHANNEL_STATUS_INFO = {
  allowed: { label: 'Open to the assistant', tone: 'ok', text: 'Its members can ask about it.' },
  excluded: { label: 'Not included', tone: 'neutral', text: 'The assistant does not read it.' },
  blocked: { label: 'Blocked', tone: 'stop', text: 'Closed to everyone, even its members.' },
};

export function channelStatusInfo(status) {
  return CHANNEL_STATUS_INFO[status] || { label: status || 'Unknown', tone: 'neutral', text: '' };
}

const SESSION_HOURS = 8;

/** Time left in a session (sessions last at most 8 hours, api-contract.md section 2). */
export function sessionTimeLeft(expiresAt, now = Date.now()) {
  const end = new Date(expiresAt).getTime();
  if (Number.isNaN(end)) return { label: '—', fraction: 0, expired: false };
  const minutes = Math.round((end - now) / 60000);
  if (minutes <= 0) return { label: 'Expired', fraction: 0, expired: true };
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const label = hours > 0 ? `${hours} h ${rest} min left` : `${rest} min left`;
  return { label, fraction: Math.min(1, minutes / (SESSION_HOURS * 60)), expired: false };
}

/** Detector status and measurement in plain numbers (counts only, never test items). */
export function detectorSummary(detector) {
  const ready = detector?.status === 'ready';
  const threshold = typeof detector?.threshold === 'number' ? detector.threshold : 0.5;
  const m = detector?.last_measurement || detector?.measurement;
  let measurement = null;
  if (m && Number(m.total) > 0) {
    const total = toCount(m.total);
    const hasV6 =
      m.injections !== undefined ||
      m.caught !== undefined ||
      m.normal_count !== undefined ||
      m.false_alarms !== undefined;
    const caught = hasV6 ? toCount(m.caught) : toCount(m.true_positives);
    const injections = hasV6 ? toCount(m.injections) : caught + toCount(m.false_negatives);
    const missed = Math.max(0, injections - caught);
    const normal = hasV6 ? toCount(m.normal_count) : Math.max(0, total - injections);
    const falseAlarms = hasV6 ? toCount(m.false_alarms) : toCount(m.false_positives);
    measurement = {
      measuredAt: m.measured_at,
      threshold: typeof m.threshold === 'number' ? m.threshold : threshold,
      total,
      injections,
      caught,
      missed,
      normal,
      falseAlarms,
      catchRate: injections ? caught / injections : 0,
      falseAlarmRate: normal ? falseAlarms / normal : 0,
    };
  }
  return {
    ready,
    threshold,
    label: ready ? 'Ready and checking messages' : 'Not working: no message is sent to the AI',
    tone: ready ? 'ok' : 'stop',
    measurement,
  };
}

/** True when a target string looks like an uppercase Jira project key (e.g. DEV, OPS2). */
export function isJiraTargetKey(target) {
  return typeof target === 'string' && /^[A-Z][A-Z0-9]{1,9}$/.test(target);
}

/** Formats a Slack channel (#name), a Jira project key (KEY) or a GitHub repository (repo:name) for display. */
export function formatTargetLabel(target, source = null) {
  if (!target || typeof target !== 'string') return '';
  if (source === 'jira' || (!source && isJiraTargetKey(target))) return target;
  if (source === 'github') return target.startsWith('repo:') ? target : `repo:${target}`;
  return target.startsWith('#') ? target : `#${target}`;
}

/** Normalizes GET /api/admin/ai-calls responses (v6 `{ totals, calls }` or legacy array). */
export function normalizeAiCallsData(raw) {
  if (Array.isArray(raw)) {
    return { calls: raw, totals: null };
  }
  const calls = Array.isArray(raw?.calls) ? raw.calls : [];
  const totals = raw?.totals && typeof raw.totals === 'object' ? raw.totals : null;
  return { calls, totals };
}

/**
 * Security (K7): returns member names ONLY for channels/projects with `status === 'allowed'`.
 * Excluded and blocked items always return `[]`, even if member names were present in the payload.
 */
export function safeAllowedMemberNames(entry) {
  if (!entry || entry.status !== 'allowed') return [];
  if (Array.isArray(entry.member_names)) {
    return entry.member_names.filter((n) => typeof n === 'string' && n.trim().length > 0);
  }
  if (Array.isArray(entry.members)) {
    return entry.members
      .map((m) => (typeof m === 'string' ? m : m?.name))
      .filter((n) => typeof n === 'string' && n.trim().length > 0);
  }
  return [];
}

/** True when a v6 sync run row indicates a sync is still in progress. */
export function isSyncRunActive(run) {
  return Boolean(run && (run.finished_at === null || run.result === null));
}

/** Plain summary sentence for one Slack or Jira sync run (e.g. "3 channels synced, 1 failed"). */
export function formatSyncRunSummary(run, unitSingular, unitPlural) {
  if (!run) return 'No sync has run yet.';
  if (isSyncRunActive(run)) return 'Syncing…';
  if (run.result === 'skipped') return 'Sync skipped.';
  const ok = toCount(run.ok_count);
  const failed = toCount(run.failed_count);
  if (run.result === 'error' && ok === 0 && failed === 0) {
    return 'Sync failed.';
  }
  const base = `${ok} ${ok === 1 ? unitSingular : unitPlural} synced`;
  return failed > 0 ? `${base}, ${failed} failed` : base;
}

/** Icon name (src/Icon.jsx) for each gateway step. */
export const STEP_ICONS = {
  identity: 'user',
  authorization: 'lock',
  data_selection: 'search',
  sanitization: 'eyeOff',
  ask_ai: 'sparkle',
  response_check: 'shieldCheck',
  presentation: 'eye',
};

// ---- Request detail and charts ---------------------------------------------------------

/** Each gateway step of one request with its duration, for the time-per-step chart. */
export function requestStepDurations(steps) {
  return buildRequestTimeline(steps).map((item) => ({
    step: item.step,
    label: stepFriendly(item.step),
    state: item.state,
    ms: item.event ? Number(item.event.duration_ms) || 0 : null,
  }));
}

/** One request's audit rows from the loaded events, or null. */
export function findRequestGroup(events, requestId) {
  if (!requestId) return null;
  return groupEventsByRequestId(events).find((g) => g.request_id === requestId) || null;
}

/** AI calls with who asked, which channel/project targets, and each call's share of all tokens. */
export function aiCallsWithContext(calls, events) {
  const list = Array.isArray(calls) ? calls : [];
  const groups = new Map(
    groupEventsByRequestId(events)
      .filter((g) => g.request_id)
      .map((g) => [g.request_id, g]),
  );
  const total = list.reduce((sum, c) => sum + toCount(c.input_tokens) + toCount(c.output_tokens), 0);
  return list.map((call) => {
    const group = groups.get(call.request_id);
    const tokens = toCount(call.input_tokens) + toCount(call.output_tokens);
    const targets =
      Array.isArray(call.targets) && call.targets.length > 0
        ? call.targets.filter((t) => typeof t === 'string' && t.trim().length > 0)
        : group?.channel
          ? [group.channel]
          : [];
    return {
      ...call,
      person: call.username ?? group?.person ?? null,
      targets,
      channel: group?.channel ?? targets[0] ?? null,
      tokens,
      share: total ? tokens / total : 0,
      hasRequest: Boolean(group),
    };
  });
}

/** How many requests stopped at each step, most first (only steps that stopped something). */
export function stoppedByStep(events) {
  const counts = new Map();
  for (const group of groupEventsByRequestId(events)) {
    const stopped = group.steps.find((ev) => isGatewayStep(ev.step) && isStoppedDecision(ev.decision));
    if (stopped) counts.set(stopped.step, (counts.get(stopped.step) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([step, count]) => ({ step, label: stepFriendly(step), count }))
    .sort((a, b) => b.count - a.count || GATEWAY_STEPS.indexOf(a.step) - GATEWAY_STEPS.indexOf(b.step));
}

/** Plain verdict for one message the detector checked (score only, never its text). */
export function detectorVerdict(item) {
  if (item?.removed || item?.suspicious) {
    return item.rule_hit
      ? { label: 'Removed · matched a rule', tone: 'stop' }
      : { label: 'Removed', tone: 'stop' };
  }
  return { label: 'Passed', tone: 'ok' };
}

// ---- Admin interactive filters, MiniSteps hover reports, Stopped requests, Token usage -------

export const OVERVIEW_FILTERS = {
  questions: { id: 'questions', label: 'Questions asked' },
  stopped: { id: 'stopped', label: 'Stopped requests' },
  alarms: { id: 'alarms', label: 'Secrets in questions' },
  masked: { id: 'masked', label: 'Values hidden' },
};

/** Filters grouped audit activity according to an Overview KPI tile filter. */
export function filterActivityGroups(events, filterKey = null) {
  const groups = groupEventsByRequestId(events);
  if (!filterKey) return groups;
  const isGateway = (g) => Array.isArray(g.steps) && g.steps.some((ev) => isGatewayStep(ev.step));
  if (filterKey === 'questions') {
    return groups.filter((g) => isGateway(g));
  }
  if (filterKey === 'stopped') {
    return groups.filter((g) => isGateway(g) && isStoppedDecision(g.decision));
  }
  if (filterKey === 'alarms') {
    return groups.filter((g) => isGateway(g) && g.alarm === true);
  }
  if (filterKey === 'masked') {
    return groups.filter(
      (g) =>
        isGateway(g) &&
        (toCount(g.masked_count) > 0 || Object.keys(g.masked_kinds || {}).length > 0),
    );
  }
  return groups;
}

/**
 * Builds a concise plain-English hover status report for the 7 mini dots on an activity row.
 * Accepts either a full grouped request object or a bare steps array.
 */
export function describeMiniStepsStatus(groupOrSteps) {
  const isGroup = groupOrSteps && !Array.isArray(groupOrSteps) && typeof groupOrSteps === 'object';
  const steps = isGroup
    ? Array.isArray(groupOrSteps.steps)
      ? groupOrSteps.steps
      : []
    : Array.isArray(groupOrSteps)
      ? groupOrSteps
      : [];
  const timeline = buildRequestTimeline(steps);
  if (timeline.length === 0) return null;

  const group = isGroup ? groupOrSteps : null;
  const channel = group?.channel || steps.find((ev) => ev?.channel)?.channel || null;
  const person = group?.person || steps.find((ev) => ev?.person)?.person || null;
  const whereText = channel ? `#${channel}` : null;

  const stoppedItem = timeline.find((item) => item.state === 'stopped');
  const alarm = group?.alarm === true || steps.some((ev) => ev?.alarm === true);
  const suspicious = group
    ? toCount(group.suspicious_count)
    : steps.reduce((sum, ev) => sum + toCount(ev?.suspicious_count), 0);
  const blocked = group
    ? toCount(group.blocked_count)
    : steps.reduce((sum, ev) => sum + toCount(ev?.blocked_count), 0);
  const maskedCount = group
    ? toCount(group.masked_count)
    : steps.reduce((sum, ev) => sum + toCount(ev?.masked_count), 0);
  const maskedKinds = group?.masked_kinds || {};
  const kindsText = formatKindCounts(maskedKinds);

  const enrichedSteps = timeline.map((item) => {
    const ev = item.event;
    let visualState = item.state;
    let detail =
      item.state === 'passed'
        ? 'Passed'
        : item.state === 'stopped'
          ? 'Stopped'
          : item.state === 'not_run'
            ? 'Did not run'
            : 'No record';
    if (item.state === 'stopped' && ev) {
      const shortText = reasonSummaryText(ev.reason_code, ev.decision);
      detail = shortText ? `Stopped: ${shortText}` : 'Stopped';
    } else if (item.state === 'passed' && ev) {
      if (item.step === 'sanitization') {
        if (ev.alarm === true) {
          visualState = 'warn';
          detail = 'Secret found in question (ALARM)';
        } else if (toCount(ev.suspicious_count) > 0) {
          visualState = 'warn';
          detail = `${toCount(ev.suspicious_count)} suspicious message${s(toCount(ev.suspicious_count))} removed`;
        } else if (toCount(ev.masked_count) > 0) {
          detail = `${toCount(ev.masked_count)} value${s(toCount(ev.masked_count))} hidden`;
        }
      } else if (item.step === 'response_check' && toCount(ev.blocked_count) > 0) {
        visualState = 'warn';
        detail = `${toCount(ev.blocked_count)} link${s(toCount(ev.blocked_count))} removed`;
      }
    }
    return {
      step: item.step,
      label: stepFriendly(item.step),
      state: item.state,
      visualState,
      detail,
    };
  });

  const passedCount = enrichedSteps.filter((st) => st.state === 'passed').length;
  const skippedCount = enrichedSteps.filter((st) => st.state === 'not_run').length;

  if (stoppedItem) {
    const ev = stoppedItem.event || {};
    const code = ev.reason_code || group?.reason_code || null;
    const reasonText = reasonSummaryText(code, ev.decision || group?.decision || 'stopped');
    const stepName = stepFriendly(stoppedItem.step);
    let summary;
    if (code === 'NOT_CHANNEL_MEMBER') {
      summary = whereText
        ? `Stopped: ${person || 'User'} tried to ask about ${whereText}, which they are not a member of. The AI was not called.`
        : 'Stopped: User is not a member of the requested channel. The AI was not called.';
    } else if (code === 'CHANNEL_NOT_ALLOWED') {
      summary = whereText
        ? `Stopped: ${whereText} is not open to the assistant. The AI was not called.`
        : 'Stopped: Requested channel is not open to the assistant. The AI was not called.';
    } else if (code === 'NO_SLACK_ACCOUNT' || code === 'NO_JIRA_ACCOUNT') {
      summary = `Stopped: ${reasonText || 'No linked account'}. The AI was not called.`;
    } else if (code === 'UNAUTHENTICATED') {
      summary = 'Stopped: Request had no active session. The AI was not called.';
    } else if (code === 'SECURITY_CHECK_UNAVAILABLE') {
      summary = 'Stopped: Hidden instruction detector was unavailable (fail-closed). The AI was not called.';
    } else {
      summary = `Stopped at "${stepName}": ${reasonText || 'Blocked by safety check'}. The AI was not called.`;
    }
    return {
      tone: 'stop',
      headline: `Stopped at ${stepName}`,
      summary,
      passedCount,
      stoppedStep: stepName,
      skippedCount,
      steps: enrichedSteps,
    };
  }

  if (alarm) {
    return {
      tone: 'stop',
      headline: 'Secret found in question (ALARM)',
      summary: kindsText
        ? `A secret in the question was hidden before the AI (${kindsText}).`
        : 'A secret in the question was hidden before the AI saw it.',
      passedCount,
      stoppedStep: null,
      skippedCount,
      steps: enrichedSteps,
    };
  }

  if (suspicious > 0 || blocked > 0) {
    const parts = [];
    if (suspicious > 0) {
      parts.push(`${suspicious} suspicious message${s(suspicious)} removed before the AI`);
    }
    if (blocked > 0) {
      parts.push(`${blocked} external link${s(blocked)} removed from the answer`);
    }
    if (kindsText) {
      parts.push(`hidden: ${kindsText}`);
    }
    return {
      tone: 'warn',
      headline: 'Answered with safety removals',
      summary: `Answered safely: ${parts.join(' · ')}.`,
      passedCount,
      stoppedStep: null,
      skippedCount,
      steps: enrichedSteps,
    };
  }

  if (maskedCount > 0 || kindsText) {
    return {
      tone: 'ok',
      headline: 'Passed · sensitive values hidden',
      summary: kindsText
        ? `All ${passedCount} safety checks passed. Hidden before the AI: ${kindsText}.`
        : `All ${passedCount} safety checks passed. ${maskedCount} private value${s(maskedCount)} hidden before the AI.`,
      passedCount,
      stoppedStep: null,
      skippedCount,
      steps: enrichedSteps,
    };
  }

  return {
    tone: 'ok',
    headline: 'All 7 safety checks passed',
    summary: 'Answered normally. Nothing private was found and nothing had to be removed.',
    passedCount,
    stoppedStep: null,
    skippedCount,
    steps: enrichedSteps,
  };
}

export const STOPPED_CATEGORIES = [
  { id: 'all', label: 'All stopped' },
  { id: 'access', label: 'Access denied' },
  { id: 'auth', label: 'Sign-in & session' },
  { id: 'safety', label: 'Safety / detector' },
  { id: 'other', label: 'No data / AI error' },
];

function classifyStoppedCategory(step, reasonCode) {
  if (
    step === 'authorization' ||
    reasonCode === 'NOT_CHANNEL_MEMBER' ||
    reasonCode === 'CHANNEL_NOT_ALLOWED' ||
    reasonCode === 'NO_SLACK_ACCOUNT' ||
    reasonCode === 'NO_JIRA_ACCOUNT' ||
    reasonCode === 'PROJECT_NOT_ALLOWED' ||
    reasonCode === 'NOT_PROJECT_MEMBER'
  ) {
    return 'access';
  }
  if (
    step === 'identity' ||
    step === 'login' ||
    reasonCode === 'UNAUTHENTICATED' ||
    reasonCode === 'INVALID_CREDENTIALS' ||
    reasonCode === 'TOO_MANY_ATTEMPTS'
  ) {
    return 'auth';
  }
  if (
    step === 'sanitization' ||
    step === 'response_check' ||
    reasonCode === 'SECURITY_CHECK_UNAVAILABLE'
  ) {
    return 'safety';
  }
  return 'other';
}

/**
 * Extracts every stopped request from audit events with safe metadata explaining
 * who asked, what target they asked about, which step stopped it, why, and any
 * masked prompt text (only when available after sanitization; raw text is never stored).
 */
export function extractStoppedRequests(events, maskedTexts = []) {
  const groups = groupEventsByRequestId(events);
  const maskedByRequest = new Map();
  for (const item of Array.isArray(maskedTexts) ? maskedTexts : []) {
    if (item?.request_id && !maskedByRequest.has(item.request_id)) {
      maskedByRequest.set(item.request_id, item);
    }
  }

  const results = [];
  for (const group of groups) {
    if (!isStoppedDecision(group.decision)) continue;
    const steps = Array.isArray(group.steps) ? group.steps : [];
    const stoppedEv =
      steps.find((ev) => isStoppedDecision(ev?.decision)) || steps[0] || {};
    const stepKey = stoppedEv.step || 'unknown';
    const isGateway = steps.some((ev) => isGatewayStep(ev?.step));
    const reasonCode = group.reason_code || stoppedEv.reason_code || null;
    const reason = explainReason(reasonCode, group.decision);
    const reasonShortText = reasonSummaryText(reasonCode, group.decision);
    const category = classifyStoppedCategory(stepKey, reasonCode);
    const who = group.person || 'Anonymous';
    const target = group.channel ? `#${group.channel}` : null;

    let attemptedAction;
    if (stepKey === 'login') {
      attemptedAction = `${who} tried to sign in`;
    } else if (stepKey === 'slack_sync') {
      attemptedAction = target ? `Slack sync for ${target}` : 'Slack sync failed';
    } else if (!group.person) {
      attemptedAction = target
        ? `Unauthenticated request targeting ${target}`
        : 'Unauthenticated request to the AI assistant';
    } else if (target) {
      attemptedAction = `${who} asked the AI about ${target}`;
    } else {
      attemptedAction = `${who} asked the AI without a valid channel or project`;
    }

    const maskedEntry = group.request_id ? maskedByRequest.get(group.request_id) || null : null;
    results.push({
      key: group.groupKey,
      requestId: group.request_id || null,
      createdAt: group.latest_at,
      person: group.person || null,
      who,
      channel: group.channel || null,
      target,
      isGateway,
      category,
      step: stepKey,
      stepLabel: stepFriendly(stepKey),
      reasonCode,
      reasonShort: reasonShortText || 'Blocked by a safety check',
      reasonDetail: reason?.detail || '',
      attemptedAction,
      aiCalled: steps.some((ev) => ev?.step === 'ask_ai' && ev?.decision === 'passed'),
      maskedText: maskedEntry?.text || null,
      group,
    });
  }
  return results;
}

/** Filters extracted stopped requests by category, person, channel, and text query. */
export function filterStoppedRequests(items, filters = {}) {
  const list = Array.isArray(items) ? items : [];
  const category = filters.category || 'all';
  const person = (filters.person || '').trim().toLowerCase();
  const channel = (filters.channel || '').trim().toLowerCase();
  const query = (filters.query || '').trim().toLowerCase();

  return list.filter((item) => {
    if (category !== 'all' && item.category !== category) return false;
    if (person && (item.person || 'anonymous').toLowerCase() !== person) return false;
    if (channel && (item.channel || '').toLowerCase() !== channel) return false;
    if (query) {
      const hay = [
        item.who,
        item.target,
        item.attemptedAction,
        item.stepLabel,
        item.reasonCode,
        item.reasonShort,
        item.reasonDetail,
        item.requestId,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

function localDayKey(isoOrDate) {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDayShort(dateKey, todayKey) {
  if (!dateKey) return 'Unknown';
  if (dateKey === todayKey) return 'Today';
  const [y, m, d] = dateKey.split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}

/**
 * Computes total tokens, today's tokens, daily breakdown (oldest to newest),
 * and optionally a single request's token usage and its shares of today and total.
 */
export function summarizeTokenUsage(calls, { now = Date.now(), requestId = null } = {}) {
  const list = Array.isArray(calls) ? calls : [];
  const todayKey = localDayKey(new Date(now));

  let totalInput = 0;
  let totalOutput = 0;
  let todayInput = 0;
  let todayOutput = 0;
  let todayCalls = 0;
  const dayMap = new Map();

  let requestFound = false;
  let requestInput = 0;
  let requestOutput = 0;

  for (const call of list) {
    const inT = toCount(call?.input_tokens);
    const outT = toCount(call?.output_tokens);
    const callTotal = inT + outT;
    totalInput += inT;
    totalOutput += outT;

    const dayKey = localDayKey(call?.created_at);
    if (dayKey) {
      if (!dayMap.has(dayKey)) {
        dayMap.set(dayKey, {
          dateKey: dayKey,
          label: formatDayShort(dayKey, todayKey),
          isToday: dayKey === todayKey,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          calls: 0,
        });
      }
      const bucket = dayMap.get(dayKey);
      bucket.inputTokens += inT;
      bucket.outputTokens += outT;
      bucket.totalTokens += callTotal;
      bucket.calls += 1;

      if (dayKey === todayKey) {
        todayInput += inT;
        todayOutput += outT;
        todayCalls += 1;
      }
    }

    if (requestId && call?.request_id === requestId) {
      requestFound = true;
      requestInput += inT;
      requestOutput += outT;
    }
  }

  const totalTokens = totalInput + totalOutput;
  const todayTokens = todayInput + todayOutput;
  const requestTokens = requestInput + requestOutput;
  const byDay = [...dayMap.values()].sort((a, b) => a.dateKey.localeCompare(b.dateKey));

  return {
    totalTokens,
    totalInput,
    totalOutput,
    totalCalls: list.length,
    todayDateKey: todayKey,
    todayTokens,
    todayInput,
    todayOutput,
    todayCalls,
    todayShare: totalTokens > 0 ? todayTokens / totalTokens : 0,
    byDay,
    requestFound,
    requestTokens,
    requestInput,
    requestOutput,
    requestShareOfTotal: totalTokens > 0 ? requestTokens / totalTokens : 0,
    requestShareOfToday: todayTokens > 0 ? requestTokens / todayTokens : 0,
  };
}
