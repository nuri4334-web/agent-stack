// Pure, DOM-free target helpers for Slack channels (#), Jira projects (@), people (+),
// and extensible target picker sources (e.g. repo:, /).
// Follows API contract v7 (sections 8, 9a, 9i, 9j, 9l / C1, C2, D), preserving all S4-11 & S5-06 rules.

import {
  getChannels,
  getGithubRepoFolders,
  getGithubRepos,
  getJiraProjects,
  getPeopleHandles,
} from './api.js';
import { filterChannels, getChannelTokenColor, normalizeChannelList } from './security.js';

export const TARGET_PICKER_HINT =
  'Pick a Slack channel with #, a Jira project with @, a repository with repo: or a person with +.';
export const EMPTY_CHANNELS_MESSAGE = 'No channels you can ask about yet';
export const EMPTY_PROJECTS_MESSAGE = 'No projects you can ask about yet';
export const EMPTY_PEOPLE_MESSAGE = 'No people found.';
export const EMPTY_REPOS_MESSAGE =
  'No repositories you can ask about. Use Connect GitHub on your profile first.';
export const EMPTY_FOLDERS_MESSAGE = 'No folders found.';

// Mirrors server/app/data_selection/github.py: `repo:<name>` not right after a letter or digit.
const REPO_NAME_CHARS = /[A-Za-z0-9_.-]+/;
const REPO_BEFORE_TOKEN = /(?<![A-Za-z0-9])repo:([A-Za-z0-9_.-]+)[ \t]+$/i;

function extractRepoName(repo) {
  if (typeof repo === 'string') {
    return repo.trim().toLowerCase();
  }
  if (repo && typeof repo === 'object' && typeof repo.name === 'string') {
    return repo.name.trim().toLowerCase();
  }
  return '';
}

function repoDisplayName(repo) {
  if (typeof repo === 'string') return repo.trim();
  if (repo && typeof repo === 'object' && typeof repo.name === 'string') return repo.name.trim();
  return '';
}

/**
 * Filters repositories (`['payments']` or `[{ name }]`) by the typed part, case-insensitively:
 * names that start with it first, then names that contain it, each group in the given order.
 */
export function filterRepos(items, query = '') {
  const list = Array.isArray(items) ? items.filter((item) => repoDisplayName(item)) : [];
  const needle = (typeof query === 'string' ? query : '').trim().toLowerCase();
  if (!needle) return list;
  const starts = [];
  const contains = [];
  for (const item of list) {
    const name = repoDisplayName(item).toLowerCase();
    if (name.startsWith(needle)) starts.push(item);
    else if (name.includes(needle)) contains.push(item);
  }
  return [...starts, ...contains];
}

/**
 * Filters folder paths (`["src/", "src/refunds/"]`) by the typed part after `/`, case-insensitively, in three
 * groups (each keeps the given order; an item is only in its first matching group):
 * (a) the last folder name of the path starts with it, (b) the path starts with it, (c) the path contains it.
 */
export function filterFolders(items, query = '') {
  const list = Array.isArray(items)
    ? items.filter((item) => typeof item === 'string' && item.length > 0)
    : [];
  const needle = (typeof query === 'string' ? query : '').trim().toLowerCase();
  if (!needle) return list;
  const lastName = [];
  const starts = [];
  const contains = [];
  for (const item of list) {
    const path = item.toLowerCase();
    const segments = path.split('/').filter(Boolean);
    const last = segments.length > 0 ? segments[segments.length - 1] : '';
    if (last.startsWith(needle)) lastName.push(item);
    else if (path.startsWith(needle)) starts.push(item);
    else if (path.includes(needle)) contains.push(item);
  }
  return [...lastName, ...starts, ...contains];
}

/**
 * Names written as `repo:<name>` in `text` (same rule as the server): not right after a letter or digit,
 * `repo:` in any case, name of letters, digits, `_`, `.`, `-`, lower-cased, trailing `.` stripped.
 * First-seen order, no repeats.
 */
export function repoNamesInText(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const names = [];
  const pattern = /(?<![A-Za-z0-9])repo:([A-Za-z0-9_.-]+)/gi;
  let match = pattern.exec(text);
  while (match) {
    const name = match[1].toLowerCase().replace(/\.+$/, '');
    if (name && !names.includes(name)) names.push(name);
    match = pattern.exec(text);
  }
  return names;
}

/**
 * Context of the `/` (folder) source: a `repo:<name>` token that ends right before the spaces or tabs
 * before the token, whose name is in the loaded repository list. Returns `{ repo }` or `null`.
 * Without a `sourceState` the list is not checked (pure text rule only).
 */
function folderContextOf(textBefore, sourceState) {
  if (typeof textBefore !== 'string') return null;
  const match = REPO_BEFORE_TOKEN.exec(textBefore);
  if (!match) return null;
  const name = match[1].toLowerCase().replace(/\.+$/, '');
  if (!name) return null;
  if (sourceState && typeof sourceState === 'object') {
    const entry = sourceState['repo:'];
    const items = Array.isArray(entry?.items) ? entry.items : [];
    if (!entry?.loaded || !items.some((item) => extractRepoName(item) === name)) return null;
  }
  return { repo: name };
}

// API contract v6 (section 9i) & Decision K3c: @ + capital letter + 1-9 capital letters or digits.
export const JIRA_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/; // example: DEV

// API contract v7 (section 9l / C2): mirrors server/app/accounts/rules.py::USERNAME_PATTERN.
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;

function extractChannelName(channel) {
  if (typeof channel === 'string') {
    return channel.trim().replace(/^#+/, '').toLowerCase();
  }
  if (channel && typeof channel === 'object' && typeof channel.name === 'string') {
    return channel.name.trim().replace(/^#+/, '').toLowerCase();
  }
  return '';
}

function extractProjectKey(project) {
  if (typeof project === 'string') {
    return project.trim().replace(/^@+/, '').toUpperCase();
  }
  if (project && typeof project === 'object' && typeof project.key === 'string') {
    return project.key.trim().replace(/^@+/, '').toUpperCase();
  }
  return '';
}

function formatProjectLabel(project) {
  const key = extractProjectKey(project);
  const name =
    project && typeof project === 'object' && typeof project.name === 'string'
      ? project.name.trim()
      : '';
  return name ? `${key} — ${name}` : key;
}

/**
 * Extracts only the normalized lowercase username from a person entry (`"ali"` or `{ username: "ali" }`).
 * Never reads display names, emails, roles, ids, or link states (API contract v7 C1 / K6).
 */
export function extractPersonUsername(person) {
  if (typeof person === 'string') {
    return person.trim().replace(/^\++/, '').toLowerCase();
  }
  if (person && typeof person === 'object' && typeof person.username === 'string') {
    return person.username.trim().replace(/^\++/, '').toLowerCase();
  }
  return '';
}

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
    const key = extractProjectKey(item);
    const name =
      item && typeof item === 'object' && typeof item.name === 'string' ? item.name.trim() : '';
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
 * Normalizes a list of people handle objects (`[{ username }]`) or strings (`['ali']`)
 * into a deduplicated array of lowercase usernames, discarding any other fields (K6).
 */
export function normalizePeopleList(people) {
  if (!Array.isArray(people)) {
    return [];
  }
  const seen = new Set();
  const result = [];
  for (const item of people) {
    const username = extractPersonUsername(item);
    if (username && !seen.has(username)) {
      seen.add(username);
      result.push(username);
    }
  }
  return result;
}

/**
 * Filters people handles by lowercase username prefix (ignoring a leading `+`).
 */
export function filterPeople(people, query = '') {
  const list = normalizePeopleList(people);
  if (typeof query !== 'string') {
    return list;
  }
  const prefix = (query.startsWith('+') ? query.slice(1) : query).trim().toLowerCase();
  if (!prefix) {
    return list;
  }
  return list.filter((username) => username.startsWith(prefix));
}

/**
 * Single source of truth for the `+username` rule (API contract v7 C2 / S6-24 #4):
 * - `+` must not follow a letter, digit, or `+`.
 * - Immediately after `+` must be a username start character (`[a-z0-9]`), continuing with `[a-z0-9._-]*`.
 * - `+` followed by space, end of text, or non-username start is plain text (`2 + 2`, `+ add`).
 * - When `allowPartial` is true (active picker query), matches a 1+ char prefix up to the end of `text`.
 * - When `allowPartial` is false (complete handle in text), strips trailing `._-`, stops before
 *   apostrophe suffixes (`+ali'ye` -> `ali`), rejects trailing letters/digits (`+alişan`), and checks `USERNAME_PATTERN`.
 */
export function matchPlusHandle(text, plusIndex, { allowPartial = false } = {}) {
  if (
    typeof text !== 'string' ||
    typeof plusIndex !== 'number' ||
    plusIndex < 0 ||
    plusIndex >= text.length ||
    text[plusIndex] !== '+'
  ) {
    return null;
  }
  const prevChar = plusIndex > 0 ? text[plusIndex - 1] : '';
  if (prevChar && /[\p{L}\p{N}+]/u.test(prevChar)) {
    return null;
  }
  const rest = text.slice(plusIndex + 1);
  const match = /^([a-z0-9][a-z0-9._-]*)/.exec(rest);
  if (!match) {
    return null;
  }
  const raw = match[1];
  const rawEnd = plusIndex + 1 + raw.length;
  const nextChar = rawEnd < text.length ? text[rawEnd] : '';
  if (nextChar && /[\p{L}\p{N}]/u.test(nextChar)) {
    return null;
  }
  if (allowPartial) {
    if (rawEnd !== text.length) {
      return null;
    }
    return {
      username: raw,
      query: raw,
      start: plusIndex,
      end: rawEnd,
    };
  }
  const cleaned = raw.replace(/[._-]+$/, '');
  if (!USERNAME_PATTERN.test(cleaned)) {
    return null;
  }
  return {
    username: cleaned,
    query: cleaned,
    start: plusIndex,
    end: plusIndex + 1 + cleaned.length,
  };
}

/**
 * Extracts valid `+username` handles from `text` in first-seen order without repeats (API contract v7 C2).
 */
export function handlesInQuestion(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return [];
  }
  const names = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '+') continue;
    const matched = matchPlusHandle(text, i, { allowPartial: false });
    if (matched && !names.includes(matched.username)) {
      names.push(matched.username);
    }
  }
  return names;
}

const sourcesRegistrySymbol = Symbol.for('agentstack.targetSources');

const DEFAULT_TARGET_SOURCES = [
  {
    trigger: '#',
    load: () => getChannels(),
    filter: (items, query) => filterChannels(items, query),
    label: (item) => extractChannelName(item),
    value: (item) => extractChannelName(item),
    ariaLabel: 'Channels',
    testId: 'channel-picker',
    emptyText: EMPTY_CHANNELS_MESSAGE,
  },
  {
    trigger: '@',
    load: () => getJiraProjects(),
    filter: (items, query) => filterProjects(items, query),
    label: (item) => formatProjectLabel(item),
    value: (item) => extractProjectKey(item),
    ariaLabel: 'Jira projects',
    testId: 'project-picker',
    emptyText: EMPTY_PROJECTS_MESSAGE,
  },
  {
    trigger: '+',
    load: () => getPeopleHandles(),
    filter: (items, query) => filterPeople(items, query),
    label: (item) => extractPersonUsername(item),
    value: (item) => extractPersonUsername(item),
    ariaLabel: 'People',
    testId: 'people-picker',
    emptyText: EMPTY_PEOPLE_MESSAGE,
  },
  {
    trigger: 'repo:',
    load: () => getGithubRepos(),
    filter: (items, query) => filterRepos(items, query),
    label: (item) => repoDisplayName(item),
    value: (item) => repoDisplayName(item),
    ariaLabel: 'Repositories',
    testId: 'repo-picker',
    emptyText: EMPTY_REPOS_MESSAGE,
  },
  {
    trigger: '/',
    contextOf: folderContextOf,
    load: (context) => getGithubRepoFolders(context.repo),
    filter: (items, query) => filterFolders(items, query),
    label: (folder) => `/${folder}`,
    value: (folder) => folder,
    ariaLabel: 'Folders',
    testId: 'folder-picker',
    emptyText: EMPTY_FOLDERS_MESSAGE,
  },
];

if (!Array.isArray(globalThis[sourcesRegistrySymbol])) {
  globalThis[sourcesRegistrySymbol] = DEFAULT_TARGET_SOURCES;
}

/**
 * Unified target picker source configuration table (S6-24 #1).
 * New sources (such as `repo:` and `/`) only add a row here without changing picker or keyboard code.
 */
export const TARGET_SOURCES = globalThis[sourcesRegistrySymbol];

export const PICKER_SOURCES = TARGET_SOURCES;

/**
 * Source rows with one row per trigger: when two rows share a trigger, the later one replaces the earlier one
 * (a row added to the table overrides the built-in row of the same trigger).
 */
export function uniqueTargetSources(sources = TARGET_SOURCES) {
  if (!Array.isArray(sources)) return [];
  const lastIndex = new Map();
  sources.forEach((src, idx) => {
    if (src && typeof src.trigger === 'string') lastIndex.set(src.trigger, idx);
  });
  return sources.filter((src, idx) => !src || typeof src.trigger !== 'string' || lastIndex.get(src.trigger) === idx);
}

function kindForTrigger(trigger) {
  if (trigger === '#') return 'slack';
  if (trigger === '@') return 'jira';
  if (trigger === '+') return 'people';
  if (trigger === 'repo:') return 'github';
  if (trigger === '/') return 'folder';
  return trigger;
}

/**
 * Resolves a picker source object from `TARGET_SOURCES` (or a custom `sources` list)
 * by explicit `source`, `trigger`, or legacy `kind`.
 */
export function findTargetSource({ source = null, trigger = '', kind = '' } = {}, sources = TARGET_SOURCES) {
  if (source && typeof source === 'object' && typeof source.trigger === 'string') {
    return source;
  }
  const list = Array.isArray(sources) ? sources : TARGET_SOURCES;
  if (trigger) {
    const byTrigger = [...list].reverse().find((s) => s && s.trigger === trigger);
    if (byTrigger) return byTrigger;
  }
  if (kind) {
    const mappedTrigger =
      kind === 'slack' || kind === 'channel'
        ? '#'
        : kind === 'jira' || kind === 'project'
          ? '@'
          : kind === 'people' || kind === 'person' || kind === 'handle'
            ? '+'
            : kind === 'github' || kind === 'repo'
              ? 'repo:'
              : kind === 'folder'
                ? '/'
                : kind;
    const byKind = list.find((s) => s && s.trigger === mappedTrigger);
    if (byKind) return byKind;
  }
  return list[0] || null;
}

/**
 * Finds an active picker query at the end of `text.slice(0, cursorIndex)` across all configured `sources`.
 * - `+` uses the single C2 rule (`matchPlusHandle` with `allowPartial: true`).
 * - `#`, `@`, and extensible triggers (`repo:`, `/`, etc.) match at the start of `text` or after whitespace.
 * - A source with `contextOf(textBefore, sourceState)` applies only when it returns an object (its `context`);
 *   `cacheKey` is `trigger` or `trigger:JSON(context)`.
 */
export function getActiveTargetQuery(
  text,
  cursorIndex = text?.length,
  sources = TARGET_SOURCES,
  sourceState = undefined,
) {
  if (typeof text !== 'string' || text.length === 0 || !Array.isArray(sources)) {
    return null;
  }
  const resolvedCursor =
    typeof cursorIndex === 'number' && !Number.isNaN(cursorIndex)
      ? Math.min(Math.max(0, cursorIndex), text.length)
      : text.length;
  const prefix = text.slice(0, resolvedCursor);
  if (!prefix) {
    return null;
  }

  const wsMatch = /\S+$/.exec(prefix);
  if (!wsMatch) {
    return null;
  }
  const tokenStart = wsMatch.index;
  const trailingToken = wsMatch[0];

  const orderedSources = uniqueTargetSources(sources)
    .filter((s) => s && typeof s.trigger === 'string' && s.trigger.length > 0)
    .sort((a, b) => b.trigger.length - a.trigger.length);

  for (const src of orderedSources) {
    if (src.trigger === '+') {
      const lastPlus = prefix.lastIndexOf('+');
      if (lastPlus >= tokenStart) {
        const plusMatch = matchPlusHandle(prefix, lastPlus, { allowPartial: true });
        if (plusMatch) {
          return {
            kind: 'people',
            trigger: '+',
            sigil: '+',
            query: plusMatch.query,
            start: plusMatch.start,
            end: plusMatch.end,
            source: src,
            context: null,
            cacheKey: src.trigger,
          };
        }
      }
      continue;
    }

    if (trailingToken.slice(0, src.trigger.length).toLowerCase() !== src.trigger.toLowerCase()) {
      continue;
    }
    let context = null;
    if (typeof src.contextOf === 'function') {
      context = src.contextOf(prefix.slice(0, tokenStart), sourceState);
      if (!context || typeof context !== 'object') {
        continue;
      }
    }
    const query = trailingToken.slice(src.trigger.length);
    const validQuery =
      src.trigger === '#' || src.trigger === '@'
        ? /^[\p{L}\p{N}_-]*$/u.test(query)
        : /^[\p{L}\p{N}._/-]*$/u.test(query);
    if (!validQuery) {
      continue;
    }
    return {
      kind: kindForTrigger(src.trigger),
      trigger: src.trigger,
      sigil: src.trigger,
      query,
      start: tokenStart,
      end: resolvedCursor,
      source: src,
      context,
      cacheKey: context ? `${src.trigger}:${JSON.stringify(context)}` : src.trigger,
    };
  }

  return null;
}

/**
 * Finds an active `@query` (Jira project) at `cursorIndex`, or `null`.
 */
export function getActiveProjectQuery(text, cursorIndex = text?.length) {
  const active = getActiveTargetQuery(text, cursorIndex);
  if (!active || active.trigger !== '@') {
    return null;
  }
  return active;
}

function resolveInsertedValue(source, itemOrValue) {
  if (source && typeof source.value === 'function') {
    try {
      const extracted = source.value(itemOrValue);
      if (typeof extracted === 'string' && extracted.trim()) {
        return extracted.trim();
      }
    } catch {
      // Fall back when `itemOrValue` is already an extracted value string.
    }
  }
  return typeof itemOrValue === 'string' ? itemOrValue.trim() : '';
}

/**
 * Replaces the active target fragment at `cursorIndex` with `<trigger><value>` and one trailing space,
 * avoiding a double space if a space already follows `active.end`, and returns `{ text, cursor }`
 * with `cursor` right after the single space (S6-24 #3, K1, K4, K5).
 */
export function completeTargetSelection(
  text,
  itemOrValue,
  cursorIndex = text?.length,
  sources = TARGET_SOURCES,
  sourceState = undefined,
) {
  if (typeof text !== 'string') {
    return { text: '', cursor: 0 };
  }
  const fallbackCursor =
    typeof cursorIndex === 'number' && !Number.isNaN(cursorIndex)
      ? Math.min(Math.max(0, cursorIndex), text.length)
      : text.length;
  const active = getActiveTargetQuery(text, fallbackCursor, sources, sourceState);
  if (!active) {
    return { text, cursor: fallbackCursor };
  }

  const rawResolved = resolveInsertedValue(active.source, itemOrValue);
  const cleaned = rawResolved.startsWith(active.trigger)
    ? rawResolved.slice(active.trigger.length).trim()
    : rawResolved.trim();
  if (!cleaned) {
    return { text, cursor: active.end };
  }

  const before = text.slice(0, active.start);
  const after = text.slice(active.end);
  const token = `${active.trigger}${cleaned}`;
  const hasTrailingSpace = after.startsWith(' ');
  const nextText = hasTrailingSpace ? `${before}${token}${after}` : `${before}${token} ${after}`;
  const nextCursor = before.length + token.length + 1;

  return { text: nextText, cursor: nextCursor };
}

/**
 * Replaces the active `@query` up to `cursorIndex` with UPPERCASE `@KEY ` (Decision K3c, K4).
 */
export function applyProjectSelection(text, projectOrKey, cursorIndex = text?.length) {
  if (typeof text !== 'string') {
    return '';
  }
  const active = getActiveProjectQuery(text, cursorIndex);
  if (!active) {
    return text;
  }
  const cleanedKey = extractProjectKey(projectOrKey);
  if (!cleanedKey) {
    return text;
  }
  return completeTargetSelection(text, cleanedKey, cursorIndex).text;
}

/**
 * Replaces the active target query up to `cursorIndex` with `<trigger><value> ` (single trailing space).
 */
export function applyTargetSelection(
  text,
  value,
  cursorIndex = text?.length,
  sources = TARGET_SOURCES,
) {
  if (typeof text !== 'string') {
    return '';
  }
  return completeTargetSelection(text, value, cursorIndex, sources).text;
}

/**
 * Pure keyboard decision helper for the target picker (S6-24 #2, K1, K2, K5, K7):
 * - Closed picker (`!open`) or `Shift+Tab` -> `{ handled: false }` (normal browser focus / form behavior).
 * - Open picker: `ArrowDown` / `ArrowUp` wrap, `Tab` and `Enter` select the highlighted item, `Escape` closes;
 *   `Tab` with an empty list closes it without handling the key (`{ handled: false, action: 'close' }`).
 */
export function resolveTargetPickerKey(
  key,
  { open = false, shiftKey = false, items = [], highlightedIndex = 0, source = null } = {},
) {
  if (!open) {
    return { handled: false };
  }
  if (key === 'Escape') {
    return { handled: true, action: 'close' };
  }
  const list = Array.isArray(items) ? items : [];
  const safeIndex = list.length > 0 ? Math.min(Math.max(0, highlightedIndex), list.length - 1) : 0;

  if (key === 'Tab') {
    if (shiftKey) {
      return { handled: false };
    }
    if (list.length === 0) {
      // Nothing to pick: the picker closes and the browser moves the focus on (S6-07).
      return { handled: false, action: 'close' };
    }
    const item = list[safeIndex];
    const value = resolveInsertedValue(source, item);
    return { handled: true, action: 'select', index: safeIndex, item, value };
  }

  if (list.length === 0) {
    return { handled: false };
  }

  if (key === 'ArrowDown') {
    return {
      handled: true,
      action: 'move',
      index: (safeIndex + 1) % list.length,
    };
  }
  if (key === 'ArrowUp') {
    return {
      handled: true,
      action: 'move',
      index: (safeIndex - 1 + list.length) % list.length,
    };
  }
  if (key === 'Enter') {
    const item = list[safeIndex];
    const value = resolveInsertedValue(source, item);
    return { handled: true, action: 'select', index: safeIndex, item, value };
  }

  return { handled: false };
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
 * Determines the highlight color ('green' | null) for a single `+username` token (S6-24 #6):
 * - Valid C2 `+username` present in `knownPeople` -> `'green'`
 * - Unknown or non-handle `+...` -> `null` (never red; never rejects a question)
 */
export function getPersonTokenColor(token, knownPeople) {
  if (typeof token !== 'string' || !token.startsWith('+')) {
    return null;
  }
  const withoutSuffix = token.replace(/['’][\p{L}\p{N}_-]*$/u, '');
  const matched = matchPlusHandle(withoutSuffix, 0, { allowPartial: false });
  if (!matched) {
    return null;
  }
  const trailingRest = withoutSuffix.slice(matched.end);
  if (trailingRest && !/^[._-]+$/.test(trailingRest)) {
    return null;
  }
  const knownSet = new Set(normalizePeopleList(knownPeople));
  return knownSet.has(matched.username) ? 'green' : null;
}

/**
 * Determines the highlight color ('blue' | 'red' | 'green' | null) for a `#channel`, `@KEY`, or `+person` token.
 */
export function getTargetTokenColor(
  token,
  knownChannels = [],
  knownProjects = [],
  knownPeople = [],
) {
  if (typeof token !== 'string') {
    return null;
  }
  if (token.startsWith('#')) {
    return getChannelTokenColor(token, knownChannels);
  }
  if (token.startsWith('@')) {
    return getProjectTokenColor(token, knownProjects);
  }
  if (token.startsWith('+')) {
    return getPersonTokenColor(token, knownPeople);
  }
  return null;
}

/**
 * Splits question text into contiguous segments without losing any characters:
 * `{ text, color: 'blue' | 'red' | 'green' | null, kind: 'slack' | 'jira' | 'people' | null, target, channel, project, person }`.
 *
 * Rules:
 * - Preserves all S4-11 `#channel` rules (`#42`, `C#` plain; `#genel'i` splits apostrophe suffix).
 * - Preserves Decision K3c for `@` (known uppercase `@KEY` -> `'blue'`; lowercase `@dev` or unknown `@OPS` -> `'red'`;
 *   emails & `<@U...>` -> plain).
 * - S6-24 #6 for `+`: valid C2 `+username` in `knownPeople` -> `'green'`; unknown `+username` -> plain (`color: null`).
 */
export function tokenizeQuestionTargets(
  text,
  channelsOrOptions = [],
  knownProjects = [],
  knownPeople = [],
) {
  if (typeof text !== 'string' || text.length === 0) {
    return [];
  }

  let channelsList = channelsOrOptions;
  let projectsList = knownProjects;
  let peopleList = knownPeople;
  let reposList = [];

  if (
    channelsOrOptions &&
    typeof channelsOrOptions === 'object' &&
    !Array.isArray(channelsOrOptions)
  ) {
    channelsList = channelsOrOptions.channels ?? channelsOrOptions.knownChannels ?? [];
    projectsList = channelsOrOptions.projects ?? channelsOrOptions.knownProjects ?? [];
    peopleList =
      channelsOrOptions.people ??
      channelsOrOptions.handles ??
      channelsOrOptions.knownPeople ??
      [];
    reposList = channelsOrOptions.repos ?? channelsOrOptions.knownRepos ?? [];
  }

  const knownChannelSet = new Set(normalizeChannelList(channelsList));
  const knownProjectSet = new Set(normalizeProjectList(projectsList).map((p) => p.key));
  const knownPeopleSet = new Set(normalizePeopleList(peopleList));
  const knownRepoSet = new Set(
    (Array.isArray(reposList) ? reposList : []).map(extractRepoName).filter(Boolean),
  );

  const segments = [];
  let plainStart = 0;
  let i = 0;

  const pushPlainUpTo = (endIdx) => {
    if (endIdx > plainStart) {
      segments.push({
        text: text.slice(plainStart, endIdx),
        color: null,
        kind: null,
        target: null,
        channel: null,
        project: null,
        person: null,
      });
    }
  };

  while (i < text.length) {
    const ch = text[i];

    if (ch === '#') {
      const hashMatch = /^#([\p{L}\p{N}_-]+)/u.exec(text.slice(i));
      if (hashMatch) {
        const fullToken = hashMatch[0];
        const rawName = hashMatch[1];
        const prevChar = i > 0 ? text[i - 1] : '';
        if (!(prevChar && /[\p{L}\p{N}_]/u.test(prevChar)) && !/^\d+$/.test(rawName)) {
          pushPlainUpTo(i);
          const channel = rawName.toLowerCase();
          const color = knownChannelSet.has(channel) ? 'blue' : 'red';
          segments.push({
            text: fullToken,
            color,
            kind: 'slack',
            target: channel,
            channel,
            project: null,
            person: null,
          });
          i += fullToken.length;
          plainStart = i;
          continue;
        }
        i += fullToken.length;
        continue;
      }
    } else if (ch === '@') {
      const atMatch = /^@([\p{L}\p{N}_-]+)/u.exec(text.slice(i));
      if (atMatch) {
        const fullToken = atMatch[0];
        const rawName = atMatch[1];
        const prevChar = i > 0 ? text[i - 1] : '';
        if (!(prevChar && /[\p{L}\p{N}_.<+%-]/u.test(prevChar)) && /^\p{L}/u.test(rawName)) {
          pushPlainUpTo(i);
          const isUpperValid = JIRA_KEY_PATTERN.test(rawName);
          const color = isUpperValid && knownProjectSet.has(rawName) ? 'blue' : 'red';
          segments.push({
            text: fullToken,
            color,
            kind: 'jira',
            target: rawName,
            channel: null,
            project: rawName,
            person: null,
          });
          i += fullToken.length;
          plainStart = i;
          continue;
        }
        i += fullToken.length;
        continue;
      }
    } else if (ch === 'r' || ch === 'R') {
      const prevChar = i > 0 ? text[i - 1] : '';
      const repoMatch =
        text.slice(i, i + 5).toLowerCase() === 'repo:' && !/[A-Za-z0-9]/.test(prevChar)
          ? new RegExp(`^${REPO_NAME_CHARS.source}`).exec(text.slice(i + 5))
          : null;
      if (repoMatch) {
        const name = repoMatch[0].toLowerCase().replace(/\.+$/, '');
        const tokenEnd = i + 5 + repoMatch[0].replace(/\.+$/, '').length;
        if (name) {
          pushPlainUpTo(i);
          segments.push({
            text: text.slice(i, tokenEnd),
            color: knownRepoSet.has(name) ? 'blue' : 'red',
            kind: 'github',
            target: name,
            repo: name,
            channel: null,
            project: null,
            person: null,
          });
          i = tokenEnd;
          plainStart = i;
          continue;
        }
        i += 5 + repoMatch[0].length;
        continue;
      }
    } else if (ch === '+') {
      const plusMatch = matchPlusHandle(text, i, { allowPartial: false });
      if (plusMatch && knownPeopleSet.has(plusMatch.username)) {
        pushPlainUpTo(i);
        const fullToken = text.slice(plusMatch.start, plusMatch.end);
        segments.push({
          text: fullToken,
          color: 'green',
          kind: 'people',
          target: plusMatch.username,
          channel: null,
          project: null,
          person: plusMatch.username,
        });
        i = plusMatch.end;
        plainStart = i;
        continue;
      }
    }

    i += 1;
  }

  pushPlainUpTo(text.length);
  return segments;
}

/**
 * Formats source badge metadata strictly from `item.source` (API contract v6, section 8).
 * Never guesses Jira vs Slack from `id` or `channel`.
 * - `source === 'jira'`: item key extracted from `jira:<project_id>:<item_key>` (fallback: `channel`).
 * - `source === 'github'` (S6-04): `repo:<channel>`.
 * - anything else (`'slack'` or missing): `#<channel>`.
 */
export function formatSourceMeta(item) {
  if (!item || typeof item !== 'object') {
    return { source: 'slack', badge: '', isJira: false };
  }
  if (item.source === 'github') {
    const channel = typeof item.channel === 'string' ? item.channel : '';
    return { source: 'github', badge: channel ? `repo:${channel}` : '', isJira: false };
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
