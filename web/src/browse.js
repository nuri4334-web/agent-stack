// Pure helpers of the Slack and Jira tabs (S6-09). No React, no network.

export const BROWSE_TEXTS = {
  loading: 'Loading…',
  loadError: 'Could not load. Try again.',
  retry: 'Try again',
  loadOlder: 'Load older',
  suspicious: 'Suspicious',
  slackEmpty: 'No messages in the last 30 days.',
  jiraEmpty: 'No tasks in the last 30 days.',
  noChannels: 'No channels to show.',
  noProjects: 'No projects to show.',
  chooseChannel: 'Choose a channel.',
  chooseProject: 'Choose a project.',
  notFound: 'This is not available.',
  unassigned: 'Unassigned',
  noStatus: '—',
  newTask: 'New task',
  send: 'Send',
  composePlaceholder: 'Write a message…',
  taskTitlePlaceholder: 'Task title',
  changeStatus: 'Change status',
  addComment: 'Add comment',
  commentPlaceholder: 'Write a comment…',
  statusesError: 'Could not load statuses.',
};

const URL_PATTERN = /https?:\/\/\S+/gi;
const TRAILING = '.,;:!?)';

/**
 * Splits a text into plain text and link segments. Links only when `allowLinks === true`, and only for
 * http:// and https:// URLs (up to the next whitespace; trailing . , ; : ! ? ) stay outside the link).
 * Joining all values gives back the input exactly.
 */
export function textSegments(text, allowLinks) {
  const input = typeof text === 'string' ? text : '';
  if (input === '') return [];
  if (allowLinks !== true) return [{ type: 'text', value: input }];

  const segments = [];
  let last = 0;
  for (const match of input.matchAll(URL_PATTERN)) {
    let url = match[0];
    while (url.length > 0 && TRAILING.includes(url[url.length - 1])) {
      url = url.slice(0, -1);
    }
    // Nothing after the scheme: not a link.
    if (!/^https?:\/\/./i.test(url)) continue;
    if (match.index > last) segments.push({ type: 'text', value: input.slice(last, match.index) });
    segments.push({ type: 'link', value: url });
    last = match.index + url.length;
  }
  if (last < input.length) segments.push({ type: 'text', value: input.slice(last) });
  return segments;
}

/** The /api/ask command that posts to a Slack channel; null when there is nothing to send. */
export function slackPostCommand(channel, text) {
  const body = typeof text === 'string' ? text.trim() : '';
  const name = typeof channel === 'string' ? channel.trim() : '';
  if (!name || !body) return null;
  return `post to #${name}: ${body}`;
}

/** The /api/ask command that adds a Jira task; null when a part is missing. */
export function jiraTaskCommand(key, username, title) {
  const body = typeof title === 'string' ? title.trim() : '';
  const project = typeof key === 'string' ? key.trim() : '';
  const person = typeof username === 'string' ? username.trim() : '';
  if (!project || !person || !body) return null;
  return `add a task for +${person} in @${project}: ${body}`;
}

/** The /api/ask command that moves a Jira task to a status; null when a part is missing. */
export function jiraTransitionCommand(key, name) {
  const issue = typeof key === 'string' ? key.trim() : '';
  const status = typeof name === 'string' ? name.trim() : '';
  if (!issue || !status) return null;
  return `move ${issue} to ${status}`;
}

/** The /api/ask command that adds a comment to a Jira task; null when a part is missing. */
export function jiraCommentCommand(key, text) {
  const issue = typeof key === 'string' ? key.trim() : '';
  const body = typeof text === 'string' ? text.trim() : '';
  if (!issue || !body) return null;
  return `comment on ${issue}: ${body}`;
}
