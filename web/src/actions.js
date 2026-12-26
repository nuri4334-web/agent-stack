// Pure, DOM-free helpers for action approval cards and the admin Actions log
// (API contract v7, section 9l / C3-C7, C9).

export const ACTION_EXPIRED_MESSAGE = 'This request expired.';
export const ACTION_UNAVAILABLE_MESSAGE = 'This action is not available.';
export const ACTION_TARGET_FAILED_MESSAGE = 'The action could not be completed. Nothing was changed.';
export const ACTION_WORKING_LABEL = 'Working…';

const ACTION_TITLES = {
  jira_task: 'Add this task to Jira?',
  slack_dm: 'Send this Slack message?',
  slack_post: 'Post this to Slack?',
  jira_transition: 'Change this Jira task?',
  jira_comment: 'Add this comment in Jira?',
  github_pr: 'Open this pull request?',
};

const ACTION_KIND_LABELS = {
  jira_task: 'Jira task',
  slack_dm: 'Slack DM',
  slack_post: 'Slack channel post',
  jira_transition: 'Jira status change',
  jira_comment: 'Jira comment',
  github_pr: 'Pull request',
};

const WARNING_MESSAGES = {
  UNKNOWN_PERSON: 'No active person with this username was found.',
  ASSIGNEE_NOT_LINKED: 'This person has not connected their Jira account yet.',
  ASSIGNEE_NO_ACCESS: 'This person cannot see this project.',
  RECIPIENT_NOT_LINKED: 'This person has not connected their Slack account yet.',
  'SECRET_IN_ACTION': 'This text contains a secret. Remove it and try again.',
  NO_TITLE: 'The title or message is missing or too long.',
  PROJECT_NOT_ALLOWED: 'This Jira project is not open to the assistant.',
  NO_JIRA_ACCOUNT: 'Connect your Jira account first to perform this action.',
  NO_SLACK_ACCOUNT: 'Connect your Slack account first to perform this action.',
  ISSUE_TYPE_MISSING: 'This Jira project does not have the required task issue type.',
  NOT_PROJECT_MEMBER: 'You do not have access to this Jira project.',
  CHANNEL_NOT_ALLOWED: 'This Slack channel is not open to the assistant.',
  NOT_CHANNEL_MEMBER: 'Your Slack account is not a member of this channel.',
  UNKNOWN_TRANSITION: 'Jira does not offer this status for this task right now.',
  ISSUE_NOT_FOUND: 'This task is not available.',
  NO_EXECUTOR: 'This action type is not enabled on the server yet.',
  TARGET_ERROR: 'The target service rejected the action or could not be reached.',
  NO_GITHUB_ACCOUNT: 'Connect your GitHub account first to perform this action.',
  REPO_NOT_ALLOWED: 'This repository is not open to the assistant.',
  NOT_REPO_COLLABORATOR: 'Your GitHub account is not a collaborator on this repository.',
  NO_WRITE_PERMISSION: 'You do not have write permission on this repository.',
  FILE_CHANGED: 'The target file changed since this pull request was prepared.',
  PATCH_NOT_APPLICABLE: 'The proposed change can no longer be applied cleanly.',
  RISKY_CHANGE: 'This change touches a protected or high-risk file and cannot be applied automatically.',
  NOT_FOUND: ACTION_UNAVAILABLE_MESSAGE,
  ACTION_NOT_PENDING: 'This action is no longer waiting for approval.',
  ACTION_EXPIRED: ACTION_EXPIRED_MESSAGE,
};

/** Default card heading for an action kind when `action.title` is absent (C3). */
export function defaultActionTitle(kind) {
  return ACTION_TITLES[kind] || 'Approve this action?';
}

/** Human-friendly label for an action kind in the admin Actions table. */
export function formatActionKindLabel(kind) {
  if (typeof kind !== 'string' || !kind) return '—';
  return ACTION_KIND_LABELS[kind] || kind;
}

/** Approve CTA button label by action kind (S6-25 #1). */
export function approveButtonLabel(kind) {
  if (kind === 'jira_task') return 'Yes, add it';
  if (kind === 'jira_transition') return 'Yes, change it';
  if (kind === 'jira_comment') return 'Yes, add it';
  if (kind === 'slack_dm' || kind === 'slack_post') return 'Yes, send it';
  if (kind === 'github_pr') return 'Yes, open a PR';
  return 'Yes, approve';
}

/** Returns true if `code` has a dedicated warning sentence in `WARNING_MESSAGES`. */
export function isKnownActionWarning(code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(WARNING_MESSAGES, code);
}

/** Converts an action warning or reason code into a plain, readable English sentence (C9, K2). */
export function explainActionWarning(code) {
  if (typeof code !== 'string' || !code.trim()) {
    return 'This action cannot be approved right now.';
  }
  const normalized = code.trim();
  if (Object.prototype.hasOwnProperty.call(WARNING_MESSAGES, normalized)) {
    return WARNING_MESSAGES[normalized];
  }
  const readable = normalized.toLowerCase().replace(/_/g, ' ');
  return `This action cannot be approved (${readable}).`;
}

/** Checks whether an action has passed `expires_at` or already has status `'expired'`. */
export function isActionExpired(action, now = Date.now()) {
  if (!action || typeof action !== 'object') return false;
  if (action.status === 'expired') return true;
  if (typeof action.expires_at !== 'string' || !action.expires_at.trim()) return false;
  const endMs = Date.parse(action.expires_at);
  if (Number.isNaN(endMs)) return false;
  return endMs <= now;
}

/**
 * Validates that a server-returned `result.url` is a safe `http:` or `https:` URL (K3).
 * Never auto-links text; rejects `javascript:`, `data:`, and malformed URLs.
 */
export function isSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/** Formats the completion line shown after an approved action succeeds (`status: "done"`). */
export function formatActionDoneSummary(kind, ref) {
  const cleanRef = typeof ref === 'string' ? ref.trim() : '';
  if (kind === 'jira_task') {
    return cleanRef ? `${cleanRef} created` : 'Task created';
  }
  if (kind === 'jira_transition') {
    return cleanRef ? `${cleanRef} updated` : 'Task updated';
  }
  if (kind === 'jira_comment') {
    return cleanRef ? `Comment added to ${cleanRef}` : 'Comment added';
  }
  if (kind === 'slack_dm' || kind === 'slack_post') {
    return 'Message sent'; // the ref is Slack's raw timestamp: nothing to show a person
  }
  if (kind === 'github_pr') {
    return cleanRef ? `${cleanRef} opened` : 'Pull request opened';
  }
  return cleanRef ? `${cleanRef} completed` : 'Action completed';
}

/**
 * The reason under "The action could not be completed" for a stored `error_code` of a failed action.
 * An unknown or missing code gives '' (only the generic sentence is shown).
 */
export function explainActionFailure(errorCode) {
  if (!isKnownActionWarning(errorCode)) return '';
  const advice = errorCode === 'ISSUE_TYPE_MISSING' ? ' Ask your administrator to check the Jira task type.' : '';
  return `${explainActionWarning(errorCode)}${advice}`;
}

/**
 * Maps approval errors (409 / 410 / 502 / 404) to the exact user-facing sentences of S6-25 #2 (K4).
 */
export function formatActionApproveError(err) {
  const status = Number(err?.status) || 0;
  const code = typeof err?.code === 'string' ? err.code : '';
  const rawReason =
    typeof err?.reason === 'string' && err.reason.trim()
      ? err.reason.trim()
      : '';

  if (status === 410 || code === 'ACTION_EXPIRED') {
    return {
      expired: true,
      message: ACTION_EXPIRED_MESSAGE,
      detail: '',
    };
  }

  if (status === 404 || code === 'NOT_FOUND') {
    return {
      expired: false,
      message: ACTION_UNAVAILABLE_MESSAGE,
      detail: '',
    };
  }

  if (status === 409 || code === 'ACTION_STALE' || code === 'ACTION_NOT_PENDING') {
    const reasonToken =
      rawReason || (code === 'ACTION_NOT_PENDING' ? 'ACTION_NOT_PENDING' : '');
    const message = reasonToken
      ? `Something changed since this was prepared (${reasonToken}). Nothing was done.`
      : 'Something changed since this was prepared. Nothing was done.';
    const detail =
      rawReason && isKnownActionWarning(rawReason) ? explainActionWarning(rawReason) : '';
    return {
      expired: false,
      message,
      detail,
    };
  }

  return {
    expired: false,
    message: ACTION_TARGET_FAILED_MESSAGE,
    detail: '',
  };
}

/** Badge tone for an action status in the admin Actions table. */
export function actionStatusTone(status) {
  if (status === 'done') return 'ok';
  if (status === 'failed') return 'stop';
  if (status === 'pending' || status === 'running' || status === 'snoozed') return 'warn';
  return 'neutral';
}

/**
 * Whitelists strictly the 10 C7 fields of an admin action row (K7).
 * Never keeps `payload`, `title`, `text`, `fields`, `diff`, `result`, or `result_url`.
 */
export function normalizeAdminActionRow(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: typeof row.id === 'string' ? row.id : '',
    created_at: typeof row.created_at === 'string' ? row.created_at : null,
    kind: typeof row.kind === 'string' ? row.kind : '',
    origin: typeof row.origin === 'string' ? row.origin : '',
    requested_by: typeof row.requested_by === 'string' && row.requested_by ? row.requested_by : null,
    approver: typeof row.approver === 'string' && row.approver ? row.approver : null,
    status: typeof row.status === 'string' ? row.status : '',
    decided_at: typeof row.decided_at === 'string' ? row.decided_at : null,
    result_ref: typeof row.result_ref === 'string' && row.result_ref ? row.result_ref : null,
    error_code: typeof row.error_code === 'string' && row.error_code ? row.error_code : null,
  };
}
