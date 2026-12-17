// Pure client-side path matching without any external router library.
// Supports:
//   /                          -> chat
//   /security                  -> security (overview)
//   /security/<section>        -> security (<section>)
//   /security/requests/<id>    -> security request detail (<id>)
//   /invite/<token>            -> invite (<token>)
//   /slack, /slack/<name>      -> Slack tab (S6-09)
//   /jira, /jira/<KEY>         -> Jira tab (S6-09)
//   /github, /github/<name>    -> GitHub tab (S6-27)

export const SECURITY_SECTIONS = [
  'overview',
  'stopped',
  'flagged',
  'activity',
  'actions',
  'ai',
  'masked',
  'detector',
  'channels',
  'repositories',
  'people',
  'sync',
];

function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Parses a URL pathname into a structured route object. */
export function parseRoute(pathname = '/') {
  const raw = typeof pathname === 'string' && pathname.length > 0 ? pathname : '/';
  const normalized = raw.replace(/\/+$/, '') || '/';

  if (normalized === '/' || normalized === '/chat' || normalized.endsWith('/preview.html')) {
    return { page: 'chat', target: null, section: null, requestId: null, inviteToken: null };
  }

  const browseMatch = /^\/(slack|jira|github)(?:\/([^/]+))?$/.exec(normalized);
  if (browseMatch) {
    return {
      page: browseMatch[1],
      target: browseMatch[2] ? safeDecode(browseMatch[2]) : null,
      section: null,
      requestId: null,
      inviteToken: null,
    };
  }

  const inviteMatch = /^\/invite\/([^/]+)$/.exec(normalized);
  if (inviteMatch) {
    return {
      page: 'invite',
      target: null,
      section: null,
      requestId: null,
      inviteToken: safeDecode(inviteMatch[1]),
    };
  }
  if (normalized === '/invite') {
    return { page: 'invite', target: null, section: null, requestId: null, inviteToken: '' };
  }

  const requestMatch = /^\/security\/requests\/([^/]+)$/.exec(normalized);
  if (requestMatch) {
    return {
      page: 'security',
      target: null,
      section: 'request',
      requestId: safeDecode(requestMatch[1]),
      inviteToken: null,
    };
  }

  if (normalized === '/security') {
    return { page: 'security', section: 'overview', target: null, requestId: null, inviteToken: null };
  }

  const sectionMatch = /^\/security\/([^/]+)$/.exec(normalized);
  if (sectionMatch) {
    const candidate = safeDecode(sectionMatch[1]);
    const section = SECURITY_SECTIONS.includes(candidate) ? candidate : 'overview';
    return { page: 'security', target: null, section, requestId: null, inviteToken: null };
  }

  return { page: 'chat', target: null, section: null, requestId: null, inviteToken: null };
}

export function buildChatPath() {
  return '/';
}

export function buildSlackPath(name) {
  return name ? `/slack/${encodeURIComponent(name)}` : '/slack';
}

export function buildJiraPath(key) {
  return key ? `/jira/${encodeURIComponent(key)}` : '/jira';
}

export function buildGithubPath(name) {
  return name ? `/github/${encodeURIComponent(name)}` : '/github';
}

export function buildSecurityPath(section = 'overview') {
  const safe = SECURITY_SECTIONS.includes(section) ? section : 'overview';
  return `/security/${safe}`;
}

export function buildRequestPath(requestId) {
  if (!requestId) return '/security/activity';
  return `/security/requests/${encodeURIComponent(requestId)}`;
}

export function buildInvitePath(token) {
  if (!token) return '/invite';
  return `/invite/${encodeURIComponent(token)}`;
}

/** Reads the current pathname safely (returns '/' when window is absent). */
export function getCurrentPathname(win = typeof window !== 'undefined' ? window : null) {
  if (!win || !win.location) return '/';
  return win.location.pathname || '/';
}

/** Reads the current search query string safely (returns '' when window is absent). */
export function getCurrentSearch(win = typeof window !== 'undefined' ? window : null) {
  if (!win || !win.location) return '';
  return win.location.search || '';
}

/** Pushes a new path using History API without triggering a page reload. */
export function pushPath(path, win = typeof window !== 'undefined' ? window : null) {
  if (!win || !win.history || typeof win.history.pushState !== 'function' || !path) return;
  if (!win.location || win.location.pathname !== path) {
    win.history.pushState({}, '', path);
  }
}

/** Replaces the current URL via History API without adding a history entry or reloading. */
export function replaceUrl(url, win = typeof window !== 'undefined' ? window : null) {
  if (!win || !win.history || typeof win.history.replaceState !== 'function' || !url) return;
  win.history.replaceState({}, '', url);
}
