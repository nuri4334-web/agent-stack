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
  expandAll: 'Expand all',
  collapseAll: 'Collapse all',
};

/** Texts of the search box of the Slack, Jira and GitHub tabs (S6-29). */
export const SEARCH_TEXTS = {
  placeholder: 'Search…',
  search: 'Search',
  clear: 'Clear',
  noResults: 'No results.',
  searching: 'Searching…',
  tooShort: 'Type at least 2 characters.',
  tooMany: 'Too many searches. Try again in a minute.',
  moreResults: 'Showing the first 50 results. Narrow your search.',
  channelResult: 'Channel',
};

/** A stable key for one search result (never the array index). */
export function searchResultKey(tab, result) {
  if (tab === 'slack') return result.type === 'channel' ? `channel:${result.channel}` : `message:${result.channel}:${result.ts}`;
  if (tab === 'jira') return `issue:${result.key}`;
  return `${result.type}:${result.repo}:${result.path}:${result.line_no ?? ''}`;
}

/** The query as the server wants it: trimmed, 2 to 100 characters; null when it cannot be searched. */
export function searchQuery(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length >= 2 && text.length <= 100 ? text : null;
}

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

/** Texts of the GitHub file view and the change proposal (S6-28). */
export const GITHUB_FILE_TEXTS = {
  back: 'Back to map',
  edit: 'Edit',
  propose: 'Propose change',
  cancelEdit: 'Cancel',
  editorLabel: 'File text',
  withheld: '(withheld by the security check)',
  noChange: 'There is no change to propose.',
  emptyFile: 'This file is empty and cannot be changed here.',
  ambiguous: 'This change cannot be placed in the file clearly. Change a different part or a bigger part.',
  redactedLines: 'Lines with hidden secrets cannot be changed here.',
  working: 'Preparing…',
  tooMany: 'Too many proposals. Try again later.',
  refused: {
    NOT_EDITABLE: 'This file cannot be changed from Agent Stack.',
    NO_WRITE_PERMISSION: 'You need write access on this repository to change files.',
    RISKY_CHANGE: 'This file or change cannot be changed from Agent Stack.',
    PATCH_NOT_APPLICABLE: 'This change cannot be applied to the file.',
  },
};

/** The text that tells why the server refused a change proposal (by its code); plain, fixed sentences. */
export function editRefusalText(code) {
  const known = GITHUB_FILE_TEXTS.refused;
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(known, code)
    ? known[code]
    : GITHUB_FILE_TEXTS.refused.NOT_EDITABLE;
}

/** The lines of a file view with their (1-based) numbers, so each row has a stable key. */
export function numberedLines(lines) {
  return (Array.isArray(lines) ? lines : []).map((text, index) => ({ no: index + 1, text: String(text) }));
}

/** How often `part` occurs in `text`, overlapping places included (the same count as the server's). */
export function countOccurrences(text, part) {
  if (!part) return 0;
  let count = 0;
  let start = text.indexOf(part);
  while (start >= 0) {
    count += 1;
    start = text.indexOf(part, start + 1);
  }
  return count;
}

/**
 * The block a change touches, as the two texts the server needs: `old` (a block of whole lines that occurs exactly
 * once in the file) and `new` (what it becomes). Found from the first and the last line that differ; the block is
 * widened by the lines above and below until `old` is unique, is not empty, and (for a deletion) leaves a line behind.
 * Returns `{ old, new, firstLine, lastLine, lines }` (1-based lines of the old block), or `{ error }` with one of
 * 'same' (no change), 'empty' (nothing to anchor on), 'ambiguous' (no unique place).
 */
export function changedBlock(oldLines, newLines) {
  const before = Array.isArray(oldLines) ? oldLines : [];
  const after = Array.isArray(newLines) ? newLines : [];
  const n = before.length;
  const m = after.length;
  let prefix = 0;
  while (prefix < n && prefix < m && before[prefix] === after[prefix]) prefix += 1;
  if (prefix === n && prefix === m) return { error: 'same' };
  if (n === 0) return { error: 'empty' };
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && before[n - 1 - suffix] === after[m - 1 - suffix]) suffix += 1;

  const text = before.join('\n');
  let first = prefix;
  let end = n - suffix; // the old block is before[first, end)
  let up = true;
  for (;;) {
    const newFirst = first;
    const newEnd = m - (n - end);
    const oldBlock = before.slice(first, end);
    const newBlock = after.slice(newFirst, newEnd);
    if (
      oldBlock.length > 0 &&
      newBlock.length > 0 &&
      countOccurrences(text, oldBlock.join('\n')) === 1
    ) {
      return {
        old: oldBlock.join('\n'),
        new: newBlock.join('\n'),
        firstLine: first + 1,
        lastLine: end,
        lines: oldBlock,
      };
    }
    if (first === 0 && end === n) return { error: 'ambiguous' };
    if ((up && first > 0) || end === n) first -= 1;
    else end += 1;
    up = !up;
  }
}

/** True when a line of the block (the lines the change would replace) holds the secret mark. */
export function blockTouchesRedacted(block) {
  return Array.isArray(block?.lines) && block.lines.some((line) => line.includes('[REDACTED]'));
}

/** A map with at most this many rows starts fully expanded; a bigger one starts with every folder collapsed (S6-K38). */
export const MAP_AUTO_EXPAND_MAX = 30;

/** The folder paths of the rows. */
export function folderPaths(rows) {
  return (Array.isArray(rows) ? rows : []).filter((row) => row.isFolder).map((row) => row.path);
}

/** The folders that are open when the person has not toggled anything yet. */
export function defaultExpanded(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return new Set(list.length <= MAP_AUTO_EXPAND_MAX ? folderPaths(list) : []);
}

/**
 * The rows that are visible: a row is hidden when a folder above it (a folder row whose path is a prefix of the
 * row's path) is collapsed. A folder without a row of its own can never be collapsed, so it hides nothing.
 */
export function visibleMapRows(rows, expanded) {
  const list = Array.isArray(rows) ? rows : [];
  const folders = new Set(folderPaths(list));
  return list.filter((row) => {
    const parts = row.path.split('/').filter((part) => part !== '');
    for (let depth = 1; depth < parts.length; depth += 1) {
      const ancestor = `${parts.slice(0, depth).join('/')}/`;
      if (ancestor !== row.path && folders.has(ancestor) && !expanded.has(ancestor)) return false;
    }
    return true;
  });
}
