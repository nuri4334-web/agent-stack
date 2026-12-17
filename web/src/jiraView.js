// Pure helpers of the Jira tab views (S6-30). They work on the tasks that are already loaded; nothing here fetches.

export const JIRA_VIEWS = ['all', 'mine', 'unassigned'];

/** True when the task is assigned to the signed-in person (the display name or the user name matches; case is ignored). */
export function isAssignedToMe(item, user) {
  const assignee = typeof item?.assignee === 'string' ? item.assignee.trim().toLowerCase() : '';
  if (!assignee || !user) return false;
  return [user.name, user.username].some((value) => typeof value === 'string' && value.trim().toLowerCase() === assignee);
}

export function isUnassigned(item) {
  return !(typeof item?.assignee === 'string' && item.assignee.trim() !== '');
}

/** Counts of the loaded tasks per view. */
export function countViews(items, user) {
  const list = Array.isArray(items) ? items : [];
  return {
    all: list.length,
    mine: list.filter((item) => isAssignedToMe(item, user)).length,
    unassigned: list.filter(isUnassigned).length,
  };
}

/** The loaded tasks of one view, in the server order. Unknown view = all. */
export function filterItems(items, view, user) {
  const list = Array.isArray(items) ? items : [];
  if (view === 'mine') return list.filter((item) => isAssignedToMe(item, user));
  if (view === 'unassigned') return list.filter(isUnassigned);
  return list;
}

/** The colour family of a status label (the label itself is always the real text): ok | info | neutral. */
export function statusTone(status) {
  const text = typeof status === 'string' ? status.toLowerCase() : '';
  if (/\b(done|closed|resolved|complete|completed)\b/.test(text)) return 'ok';
  if (/(progress|review|testing|test)/.test(text)) return 'info';
  return 'neutral';
}
