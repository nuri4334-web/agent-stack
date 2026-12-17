// Pure helpers of the redesigned Chat screen (S6-30): Sources menu data, ready-made questions, text insertion.
// No React, no DOM, no network: unit-tested in tests/s6_30_chat.test.js.
import { SUGGESTION_TEMPLATES } from './redesignTexts';

const MAX_SUGGESTIONS = 3;

function repoName(item) {
  if (typeof item === 'string') return item.trim();
  if (item && typeof item === 'object' && typeof item.name === 'string') return item.name.trim();
  return '';
}

/** Names of the repositories in a source list (strings or { name }), without empties or duplicates. */
export function repoNames(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const names = [];
  for (const item of items) {
    const name = repoName(item);
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

/** Appends `repo:<name> ` to the question text (a space is added before it when needed). */
export function appendRepoToken(text, name) {
  const base = typeof text === 'string' ? text : '';
  const clean = String(name || '').trim();
  if (!clean) return base;
  if (!base.trim()) return `repo:${clean} `;
  return `${base}${/\s$/.test(base) ? '' : ' '}repo:${clean} `;
}

/** Appends a picker trigger (`#`, `@` or `repo:`) so the picker opens as if the person had typed it. */
export function appendTrigger(text, trigger) {
  const base = typeof text === 'string' ? text : '';
  if (!base) return trigger;
  return `${base}${/\s$/.test(base) ? '' : ' '}${trigger}`;
}

/**
 * Up to three ready-made questions, one per source the person can reach (Slack, then Jira, then GitHub).
 * Each is { id, provider, title, text }; the text uses a real channel, project or repository name.
 */
export function buildSuggestions({ channels = [], projects = [], repos = [] } = {}) {
  const cards = [];
  if (channels.length > 0) {
    const name = channels[0];
    cards.push({ id: `slack-${name}`, provider: 'slack', title: SUGGESTION_TEMPLATES.slack.title, text: SUGGESTION_TEMPLATES.slack.text(name) });
  }
  if (projects.length > 0) {
    const key = projects[0].key;
    cards.push({ id: `jira-${key}`, provider: 'jira', title: SUGGESTION_TEMPLATES.jira.title, text: SUGGESTION_TEMPLATES.jira.text(key) });
  }
  if (repos.length > 0) {
    const name = repos[0];
    cards.push({ id: `github-${name}`, provider: 'github', title: SUGGESTION_TEMPLATES.github.title, text: SUGGESTION_TEMPLATES.github.text(name) });
  }
  return cards.slice(0, MAX_SUGGESTIONS);
}

/** The text of a ready-made question followed by a space (the cursor goes to its end). */
export function suggestionFill(card) {
  return `${card.text} `;
}
