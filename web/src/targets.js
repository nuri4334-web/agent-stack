// Pure, DOM-free target helpers for Slack channels (#channel) and Jira projects (@KEY).
// Follows Decision K3c and API contract v6 (sections 8, 9a, 9i, 9j), preserving all S4-11 rules.

import { getChannelTokenColor, normalizeChannelList } from './security.js';

export const TARGET_PICKER_HINT = 'Pick a Slack channel with # or a Jira project with @.';
export const EMPTY_CHANNELS_MESSAGE = 'No channels you can ask about yet';
export const EMPTY_PROJECTS_MESSAGE = 'No projects you can ask about yet';

// API contract v6 (section 9i) & Decision K3c: @ + capital letter + 1-9 capital letters or digits.
export const JIRA_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/;

/**
 * Normalizes a list of Jira project objects (`[{ key, name }]`) or key strings (`['DEV']`)
 * into a deduplicated array of `{ key, name }` with uppercase keys.
 */
export function normalizeProjectList(projects) {
  if (!Array.isArray(projects)) {
    return [];
  }
  const seen = new Set();
  const result = [];
  for (const item of projects) {
    let rawKey = '';
    let rawName = '';
    if (typeof item === 'string') {
      rawKey = item;
    } else if (item && typeof item === 'object' && typeof item.key === 'string') {
      rawKey = item.key;
      rawName = typeof item.name === 'string' ? item.name : '';
    }
    const key = rawKey.trim().replace(/^@+/, '').toUpperCase();
    const name = rawName.trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      result.push({ key, name });
    }
  }
  return result;
}

/**
 * Filters Jira projects case-insensitively by prefix query (ignoring a leading `@`).
 * Matches against project key prefix or project name prefix.
 */
export function filterProjects(projects, query = '') {
  const list = normalizeProjectList(projects);
  if (typeof query !== 'string') {
    return list;
  }
  const prefix = (query.startsWith('@') ? query.slice(1) : query).trim().toLowerCase();
  if (!prefix) {
    return list;
  }
  return list.filter(
    (project) =>
      project.key.toLowerCase().startsWith(prefix) ||
      (project.name && project.name.toLowerCase().startsWith(prefix)),
  );
}

/**
 * Finds an active `#query` (Slack) or `@query` (Jira) at the end of `text.slice(0, cursorIndex)`.
 * The sigil must be at the start of `text` or preceded by whitespace (so emails & `<@U...>` never trigger it).
 */
export function getActiveTargetQuery(text, cursorIndex = text?.length) {
  if (typeof text !== 'string' || text.length === 0) {
    return null;
  }
  const resolvedCursor =
    typeof cursorIndex === 'number' && !Number.isNaN(cursorIndex)
      ? Math.min(Math.max(0, cursorIndex), text.length)
      : text.length;
  const prefix = text.slice(0, resolvedCursor);
  const match = /(?:^|\s)([#@])([\p{L}\p{N}_-]*)$/u.exec(prefix);
  if (!match) {
    return null;
  }
  const sigil = match[1];
  const query = match[2];
  const start = resolvedCursor - query.length - 1;
  return {
    kind: sigil === '#' ? 'slack' : 'jira',
    sigil,
    query,
    start,
    end: resolvedCursor,
  };
}

/**
 * Finds an active `@query` (Jira project) at `cursorIndex`, or `null`.
 */
export function getActiveProjectQuery(text, cursorIndex = text?.length) {
  const active = getActiveTargetQuery(text, cursorIndex);
  if (!active || active.kind !== 'jira') {
    return null;
  }
  return active;
}

/**
 * Replaces the active `@query` up to `cursorIndex` with UPPERCASE `@KEY ` (Decision K3c).
 */
export function applyProjectSelection(text, projectOrKey, cursorIndex = text?.length) {
  if (typeof text !== 'string') {
    return '';
  }
  const rawKey =
    typeof projectOrKey === 'string'
      ? projectOrKey
      : projectOrKey && typeof projectOrKey.key === 'string'
        ? projectOrKey.key
        : '';
  const cleanedKey = rawKey.trim().replace(/^@+/, '').toUpperCase();
  if (!cleanedKey) {
    return text;
  }
  const active = getActiveProjectQuery(text, cursorIndex);
  if (!active) {
    return text;
  }
  return `${text.slice(0, active.start)}@${cleanedKey} ${text.slice(active.end)}`;
}

/**
 * Replaces the active `#query` or `@query` up to `cursorIndex` with `#channel ` or `@KEY `.
 */
export function applyTargetSelection(text, value, cursorIndex = text?.length) {
  if (typeof text !== 'string') {
    return '';
  }
  const active = getActiveTargetQuery(text, cursorIndex);
  if (!active) {
    return text;
  }
  if (active.kind === 'jira') {
    return applyProjectSelection(text, value, cursorIndex);
  }
  const rawName =
    typeof value === 'string'
      ? value
      : value && typeof value.name === 'string'
        ? value.name
        : '';
  const cleanedChannel = rawName.trim().replace(/^#+/, '').toLowerCase();
  if (!cleanedChannel) {
    return text;
  }
  return `${text.slice(0, active.start)}#${cleanedChannel} ${text.slice(active.end)}`;
}

/**
 * Appends a `#channel ` or `@KEY ` target token to a question string (e.g. from a `needs_target` chip).
 */
export function appendTargetChip(text, kind, value) {
  const base = typeof text === 'string' ? text : '';
  let formatted;
  if (kind === 'jira') {
    const key = String(value || '')
      .trim()
      .replace(/^@+/, '')
      .toUpperCase();
    if (!key) return base;
    formatted = `@${key}`;
  } else {
    const channel = String(value || '')
      .trim()
      .replace(/^#+/, '')
      .toLowerCase();
    if (!channel) return base;
    formatted = `#${channel}`;
  }

  if (!base.trim()) {
    return `${formatted} `;
  }
  const separator = /\s$/.test(base) ? '' : ' ';
  return `${base}${separator}${formatted} `;
}

/**
 * Determines the highlight color ('blue' | 'red' | null) for a single `@...` token (Decision K3c):
 * - UPPERCASE `@KEY` present in `knownProjects` -> `'blue'`
 * - lowercase/mixed `@dev` or unlisted `@OPS` -> `'red'`
 * - non-target tokens (emails, `<@U...>`, numeric `@42`, bare `@`) -> `null`
 */
export function getProjectTokenColor(token, knownProjects) {
  if (typeof token !== 'string' || !token.startsWith('@')) {
    return null;
  }
  const match = /^@([\p{L}][\p{L}\p{N}_-]*)(?:['’][\p{L}\p{N}_-]*)?$/u.exec(token);
  if (!match) {
    return null;
  }
  const rawKey = match[1];
  if (!JIRA_KEY_PATTERN.test(rawKey)) {
    return 'red';
  }
  const knownKeys = new Set(normalizeProjectList(knownProjects).map((p) => p.key));
  return knownKeys.has(rawKey) ? 'blue' : 'red';
}

/**
 * Determines the highlight color ('blue' | 'red' | null) for either a `#channel` or `@KEY` token.
 */
export function getTargetTokenColor(token, knownChannels = [], knownProjects = []) {
  if (typeof token !== 'string') {
    return null;
  }
  if (token.startsWith('#')) {
    return getChannelTokenColor(token, knownChannels);
  }
  if (token.startsWith('@')) {
    return getProjectTokenColor(token, knownProjects);
  }
  return null;
}

/**
 * Splits question text into contiguous segments without losing any characters:
 * `{ text, color: 'blue' | 'red' | null, kind: 'slack' | 'jira' | null, target, channel, project }`.
 *
 * Rules:
 * - Preserves all S4-11 `#channel` rules (`#42`, `C#` plain; `#genel'i` splits apostrophe suffix).
 * - Decision K3c for `@`:
 *   - Uppercase `@KEY` in user's project list -> `'blue'`.
 *   - Lowercase `@dev` or unlisted `@OPS` -> `'red'`.
 *   - Emails (`user@dev.com`) and Slack mentions (`<@U12345>`) -> plain text (`color: null`).
 */
export function tokenizeQuestionTargets(text, knownChannels = [], knownProjects = []) {
  if (typeof text !== 'string' || text.length === 0) {
    return [];
  }
  const knownChannelSet = new Set(normalizeChannelList(knownChannels));
  const knownProjectSet = new Set(normalizeProjectList(knownProjects).map((p) => p.key));
  const segments = [];
  const regex = /([#@])([\p{L}\p{N}_-]+)/gu;
  let plainStart = 0;
  let match;

  while ((match = regex.exec(text)) !== null) {
    const matchIndex = match.index;
    const fullToken = match[0];
    const sigil = match[1];
    const rawName = match[2];
    const prevChar = matchIndex > 0 ? text[matchIndex - 1] : '';

    if (sigil === '#') {
      if ((prevChar && /[\p{L}\p{N}_]/u.test(prevChar)) || /^\d+$/.test(rawName)) {
        continue;
      }

      if (matchIndex > plainStart) {
        segments.push({
          text: text.slice(plainStart, matchIndex),
          color: null,
          kind: null,
          target: null,
          channel: null,
          project: null,
        });
      }

      const channel = rawName.toLowerCase();
      const color = knownChannelSet.has(channel) ? 'blue' : 'red';
      segments.push({
        text: fullToken,
        color,
        kind: 'slack',
        target: channel,
        channel,
        project: null,
      });
      plainStart = matchIndex + fullToken.length;
      continue;
    }

    // sigil === '@'
    // Skip email addresses (`user@dev.com`, `a.b@DEV`), Slack mentions (`<@U12345>`), and numeric `@42`.
    if ((prevChar && /[\p{L}\p{N}_.<+%-]/u.test(prevChar)) || !/^\p{L}/u.test(rawName)) {
      continue;
    }

    if (matchIndex > plainStart) {
      segments.push({
        text: text.slice(plainStart, matchIndex),
        color: null,
        kind: null,
        target: null,
        channel: null,
        project: null,
      });
    }

    const isUpperValid = JIRA_KEY_PATTERN.test(rawName);
    const color = isUpperValid && knownProjectSet.has(rawName) ? 'blue' : 'red';
    segments.push({
      text: fullToken,
      color,
      kind: 'jira',
      target: rawName,
      channel: null,
      project: rawName,
    });
    plainStart = matchIndex + fullToken.length;
  }

  if (plainStart < text.length) {
    segments.push({
      text: text.slice(plainStart),
      color: null,
      kind: null,
      target: null,
      channel: null,
      project: null,
    });
  }

  return segments;
}

/**
 * Formats source badge metadata strictly from `item.source` (API contract v6, section 8).
 * Never guesses Jira vs Slack from `id` or `channel`.
 * - `source === 'jira'`: item key extracted from `jira:<project_id>:<item_key>` (fallback: `channel`).
 * - anything else (`'slack'` or missing): `#<channel>`.
 */
export function formatSourceMeta(item) {
  if (!item || typeof item !== 'object') {
    return { source: 'slack', badge: '', isJira: false };
  }
  const isJira = item.source === 'jira';
  if (isJira) {
    const id = typeof item.id === 'string' ? item.id : '';
    const parts = id.split(':');
    const itemKey = parts.length >= 3 && parts[0] === 'jira' && parts[2] ? parts[2] : '';
    const badge = itemKey || (typeof item.channel === 'string' ? item.channel : '');
    return { source: 'jira', badge, isJira: true };
  }
  const channel = typeof item.channel === 'string' ? item.channel : '';
  return { source: 'slack', badge: channel ? `#${channel}` : '', isJira: false };
}
