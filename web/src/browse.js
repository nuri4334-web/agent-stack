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

/** Texts of the GitHub tab (S6-27); the shared ones (loading, retry, not found) come from BROWSE_TEXTS. */
export const GITHUB_TEXTS = {
  noRepos: 'No repository you can browse. Connect GitHub first or ask your admin.',
  chooseRepo: 'Choose a repository.',
  mapNone: 'The map of this repository is not ready yet.',
  mapBuilding: 'The map of this repository is being built. Check back in a few minutes.',
  mapError: 'The map of this repository could not be built. Ask your admin.',
  mapEmpty: 'This map has no lines yet.',
  mapUpdated: 'Updated',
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

/** The text that tells why a repository map is not (fully) ready; null when it is ready. */
export function mapStatusText(status) {
  if (status === 'ready') return null;
  if (status === 'building') return GITHUB_TEXTS.mapBuilding;
  if (status === 'error') return GITHUB_TEXTS.mapError;
  return GITHUB_TEXTS.mapNone;
}

/** The small hint above a map: how to ask about the repository in the question box. */
export function repoAskHint(name) {
  return `Ask about it: repo:${name} \u2026`;
}

/** Splits map lines into the repo line (path "") and the rows, each with a display name and a depth (0 = top). */
export function mapRows(lines) {
  const list = Array.isArray(lines) ? lines : [];
  const overview = list.find((entry) => entry.path === '') || null;
  const rows = list
    .filter((entry) => entry.path !== '')
    .map((entry) => {
      const isFolder = entry.path.endsWith('/');
      const parts = entry.path.split('/').filter((part) => part !== '');
      const name = parts.length > 0 ? `${parts[parts.length - 1]}${isFolder ? '/' : ''}` : entry.path;
      return { path: entry.path, name, depth: Math.max(parts.length - 1, 0), isFolder, line: entry.line };
    });
  return { overview: overview ? overview.line : null, rows };
}
