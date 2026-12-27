export const API_URL =
  // A production build without VITE_API_URL is served by the API server itself: its own address ('') (S7-06).
  (import.meta.env && import.meta.env.VITE_API_URL) || (import.meta.env && import.meta.env.PROD ? '' : 'http://localhost:8000');

export class ApiError extends Error {
  constructor(status, code, message, retryAfterSeconds = null, reason = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.reason = reason;
  }
}

function parseRetryAfter(response) {
  const raw = response.headers.get('Retry-After');
  if (!raw) return null;
  const seconds = Number.parseInt(raw, 10);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

/**
 * Checks who is currently signed in via the session cookie.
 * Returns the user object on 200, or null on 401.
 */
export async function getCurrentUser() {
  let response;
  try {
    response = await fetch(`${API_URL}/api/auth/me`, {
      method: 'GET',
      credentials: 'include',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  if (response.status === 401) {
    return null;
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new ApiError(response.status, 'INVALID_RESPONSE', 'Received an invalid response from the server.');
  }

  if (!response.ok) {
    const code = data?.error?.code || 'SERVER_ERROR';
    const message = data?.error?.message || 'An unexpected error occurred.';
    throw new ApiError(response.status, code, message);
  }

  return data;
}

/**
 * Signs in with username and password (POST /api/auth/login).
 */
export async function login(username, password) {
  let response;
  try {
    response = await fetch(`${API_URL}/api/auth/login`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username, password }),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Unable to sign in right now. Please try again.');
  }

  if (response.status === 429) {
    const retrySeconds = parseRetryAfter(response) || 900;
    const minutes = Math.max(1, Math.ceil(retrySeconds / 60));
    throw new ApiError(
      429,
      'TOO_MANY_ATTEMPTS',
      `Too many attempts. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
      retrySeconds,
    );
  }

  if (response.status === 401) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password.');
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new ApiError(response.status, 'INVALID_RESPONSE', 'Unable to sign in right now. Please try again.');
  }

  if (!response.ok) {
    throw new ApiError(
      response.status,
      data?.error?.code || 'SERVER_ERROR',
      'Unable to sign in right now. Please try again.',
    );
  }

  return data;
}

/**
 * Signs out the current session (POST /api/auth/logout).
 */
export async function logout() {
  try {
    await fetch(`${API_URL}/api/auth/logout`, {
      method: 'POST',
      credentials: 'include',
    });
  } catch {
    // Even if the network fails, clear client state so the user returns to login.
  }
}

/**
 * Sends a question to POST /api/ask using the active session cookie.
 */
export async function askQuestion(question) {
  let response;
  try {
    response = await fetch(`${API_URL}/api/ask`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ question }),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Please check your connection.');
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new ApiError(response.status, 'INVALID_RESPONSE', 'Received an invalid response from the server.');
  }

  if (!response.ok) {
    const code = data?.error?.code || 'SERVER_ERROR';
    const message = data?.error?.message || 'An unexpected error occurred.';
    throw new ApiError(response.status, code, message);
  }

  return data;
}

/**
 * Fetches security audit events for the admin panel (GET /api/admin/events).
 */
export async function getAdminEvents(limit = 50) {
  let response;
  try {
    response = await fetch(`${API_URL}/api/admin/events?limit=${limit}`, {
      method: 'GET',
      credentials: 'include',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  if (response.status === 401) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in.');
  }

  if (response.status === 403) {
    throw new ApiError(403, 'FORBIDDEN', 'Admins only.');
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new ApiError(response.status, 'INVALID_RESPONSE', 'Received an invalid response from the server.');
  }

  if (!response.ok) {
    const code = data?.error?.code || 'SERVER_ERROR';
    const message = data?.error?.message || 'Could not load security events.';
    throw new ApiError(response.status, code, message);
  }

  return Array.isArray(data?.events) ? data.events : [];
}

/**
 * Fetches masked prompts and suspicious messages for the admin panel (GET /api/admin/masked-texts).
 */
export async function getAdminMaskedTexts(limit = 50) {
  let response;
  try {
    response = await fetch(`${API_URL}/api/admin/masked-texts?limit=${limit}`, {
      method: 'GET',
      credentials: 'include',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  if (response.status === 401) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in.');
  }

  if (response.status === 403) {
    throw new ApiError(403, 'FORBIDDEN', "You don't have permission.");
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new ApiError(response.status, 'INVALID_RESPONSE', 'Received an invalid response from the server.');
  }

  if (!response.ok) {
    const code = data?.error?.code || 'SERVER_ERROR';
    const message = data?.error?.message || 'Could not load masked texts.';
    throw new ApiError(response.status, code, message);
  }

  return Array.isArray(data?.items) ? data.items : [];
}

/**
 * Fetches the list of channels the signed-in user can ask about (GET /api/channels).
 */
export async function getChannels() {
  let response;
  try {
    response = await fetch(`${API_URL}/api/channels`, {
      method: 'GET',
      credentials: 'include',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    if (response.ok) {
      throw new ApiError(
        response.status,
        'INVALID_RESPONSE',
        'Received an invalid response from the server.',
      );
    }
  }

  if (!response.ok) {
    const defaultCode = response.status === 401 ? 'UNAUTHENTICATED' : 'SERVER_ERROR';
    const defaultMessage =
      response.status === 401 ? 'Please sign in.' : 'Could not load channels.';
    const code = data?.error?.code || defaultCode;
    const message = data?.error?.message || defaultMessage;
    throw new ApiError(response.status, code, message);
  }

  return Array.isArray(data?.channels) ? data.channels : [];
}

/**
 * Fetches the Jira projects the signed-in user can ask about (GET /api/jira/projects, v6 section 9j).
 */
export async function getJiraProjects() {
  let response;
  try {
    response = await fetch(`${API_URL}/api/jira/projects`, {
      method: 'GET',
      credentials: 'include',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    if (response.ok) {
      throw new ApiError(
        response.status,
        'INVALID_RESPONSE',
        'Received an invalid response from the server.',
      );
    }
  }

  if (!response.ok) {
    const defaultCode = response.status === 401 ? 'UNAUTHENTICATED' : 'SERVER_ERROR';
    const defaultMessage =
      response.status === 401 ? 'Please sign in.' : 'Could not load Jira projects.';
    const code = data?.error?.code || defaultCode;
    const message = data?.error?.message || defaultMessage;
    throw new ApiError(response.status, code, message);
  }

  return Array.isArray(data?.projects) ? data.projects : [];
}

/** GET of a user (non-admin) endpoint that answers JSON; errors become ApiError (S6-02). */
async function userGet(path, defaultMessage) {
  let response;
  try {
    response = await fetch(`${API_URL}${path}`, { method: 'GET', credentials: 'include' });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    if (response.ok) {
      throw new ApiError(
        response.status,
        'INVALID_RESPONSE',
        'Received an invalid response from the server.',
      );
    }
  }

  if (!response.ok) {
    const defaultCode = response.status === 401 ? 'UNAUTHENTICATED' : 'SERVER_ERROR';
    const message = response.status === 401 ? 'Please sign in.' : defaultMessage;
    throw new ApiError(response.status, data?.error?.code || defaultCode, data?.error?.message || message);
  }
  return data;
}

/** Names of the repositories the signed-in user can ask about (GET /api/github/repos, v7 9m C1). */
export async function getGithubRepos() {
  const data = await userGet('/api/github/repos', 'Could not load repositories.');
  return Array.isArray(data?.repos) ? data.repos.map((repo) => repo?.name).filter(Boolean) : [];
}

/** Folders of a repository the user can ask about (GET /api/github/repos/{name}/folders, v7 9m C1). */
export async function getGithubRepoFolders(name) {
  const data = await userGet(
    `/api/github/repos/${encodeURIComponent(name)}/folders`,
    'Could not load folders.',
  );
  return Array.isArray(data?.folders) ? data.folders : [];
}

/**
 * The map of a repository the user can ask about (GET /api/github/repos/{name}/map, v7 9q).
 * Keeps only { repo, map_status, map_updated_at, lines: [{ path, line }] } so nothing else can reach the screen.
 */
export async function getGithubRepoMap(name) {
  const data = await userGet(
    `/api/github/repos/${encodeURIComponent(name)}/map`,
    'Could not load the repository map.',
  );
  const lines = Array.isArray(data?.lines) ? data.lines : [];
  return {
    repo: typeof data?.repo === 'string' ? data.repo : name,
    map_status: typeof data?.map_status === 'string' ? data.map_status : 'none',
    map_updated_at: typeof data?.map_updated_at === 'string' ? data.map_updated_at : null,
    lines: lines
      .filter((entry) => entry && typeof entry.path === 'string' && typeof entry.line === 'string')
      .map((entry) => ({ path: entry.path, line: entry.line })),
  };
}

/**
 * One file of a repository the user can ask about (GET /api/github/repos/{name}/file?path=, v7 9q).
 * Keeps only { repo, path, status, lines, can_edit, edit_note }; `lines` only when the status is "ok".
 */
export async function getGithubFile(name, path) {
  const data = await userGet(
    `/api/github/repos/${encodeURIComponent(name)}/file?path=${encodeURIComponent(path)}`,
    'Could not load the file.',
  );
  const status = data?.status === 'ok' || data?.status === 'withheld' ? data.status : 'skipped';
  return {
    repo: typeof data?.repo === 'string' ? data.repo : name,
    path: typeof data?.path === 'string' ? data.path : path,
    status,
    lines:
      status === 'ok' && Array.isArray(data?.lines) ? data.lines.filter((line) => typeof line === 'string') : [],
    can_edit: status === 'ok' && data?.can_edit === true,
    edit_note: typeof data?.edit_note === 'string' && data.edit_note ? data.edit_note : null,
  };
}

/**
 * Proposes a change of one block of a file (POST /api/github/repos/{name}/edit, v7 9q). Nothing is written to GitHub:
 * the answer is the approval card (`{ status: "action_proposed", action }`), approved with the usual approve call.
 * A refusal is an ApiError whose `code` is the short code of the server (422) or TOO_MANY_REQUESTS (429).
 */
export async function proposeGithubEdit(name, { path, old, new: replacement }) {
  let response;
  try {
    response = await fetch(`${API_URL}/api/github/repos/${encodeURIComponent(name)}/edit`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, old, new: replacement }),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    if (response.ok) {
      throw new ApiError(response.status, 'INVALID_RESPONSE', 'Received an invalid response from the server.');
    }
  }

  if (!response.ok) {
    const fallbackCode = response.status === 401 ? 'UNAUTHENTICATED' : 'SERVER_ERROR';
    throw new ApiError(
      response.status,
      data?.error?.code || fallbackCode,
      data?.error?.message || 'Could not propose this change.',
      parseRetryAfter(response),
    );
  }
  return {
    status: typeof data?.status === 'string' ? data.status : '',
    action: data?.action && typeof data.action === 'object' ? data.action : null,
  };
}

/**
 * Fetches active people handles for the `+` target picker (GET /api/people/handles, v7 section 9l / C1).
 * Keeps only `{ username }` so extra fields can never reach the screen.
 */
export async function getPeopleHandles() {
  let response;
  try {
    response = await fetch(`${API_URL}/api/people/handles`, {
      method: 'GET',
      credentials: 'include',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    if (response.ok) {
      throw new ApiError(
        response.status,
        'INVALID_RESPONSE',
        'Received an invalid response from the server.',
      );
    }
  }

  if (!response.ok) {
    const defaultCode = response.status === 401 ? 'UNAUTHENTICATED' : 'SERVER_ERROR';
    const defaultMessage =
      response.status === 401 ? 'Please sign in.' : 'Could not load people.';
    const code = data?.error?.code || defaultCode;
    const message = data?.error?.message || defaultMessage;
    throw new ApiError(response.status, code, message);
  }

  if (!Array.isArray(data?.people)) {
    return [];
  }
  return data.people
    .map((person) => {
      const username =
        typeof person === 'string'
          ? person.trim()
          : person && typeof person === 'object' && typeof person.username === 'string'
            ? person.username.trim()
            : '';
      return username ? { username } : null;
    })
    .filter(Boolean);
}

/**
 * Validates an invite link without a session (GET /api/invites/{token}, v6 section 9d).
 * Security (K2): token is placed only in the URL path, never logged or returned in errors.
 */
export async function getInvite(token) {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken) {
    throw new ApiError(
      404,
      'INVITE_INVALID',
      'This invite link is not valid. Ask your admin for a new one.',
    );
  }

  let response;
  try {
    response = await fetch(`${API_URL}/api/invites/${encodeURIComponent(cleanToken)}`, {
      method: 'GET',
      credentials: 'include',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    if (response.ok) {
      throw new ApiError(
        response.status,
        'INVALID_RESPONSE',
        'Received an invalid response from the server.',
      );
    }
  }

  if (!response.ok) {
    if (response.status === 404) {
      throw new ApiError(
        404,
        data?.error?.code || 'INVITE_INVALID',
        data?.error?.message || 'This invite link is not valid. Ask your admin for a new one.',
      );
    }
    if (response.status === 429) {
      throw new ApiError(
        429,
        data?.error?.code || 'TOO_MANY_REQUESTS',
        data?.error?.message || 'Too many requests. Please try again later.',
        parseRetryAfter(response),
      );
    }
    throw new ApiError(
      response.status,
      data?.error?.code || 'SERVER_ERROR',
      data?.error?.message || 'Could not verify this invite link.',
    );
  }

  return data;
}

/**
 * Accepts an invite link and sets the account password (POST /api/invites/{token}/accept, v6 section 9d).
 * Returns null on 204 (session cookie is set by the server).
 * Security (K2): token is placed only in the URL path, NEVER in the JSON request body.
 */
export async function acceptInvite(token, password) {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken) {
    throw new ApiError(
      404,
      'INVITE_INVALID',
      'This invite link is not valid. Ask your admin for a new one.',
    );
  }

  let response;
  try {
    response = await fetch(`${API_URL}/api/invites/${encodeURIComponent(cleanToken)}/accept`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ password }),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  if (response.status === 204 || response.ok) {
    return null;
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Non-JSON error body; fall back to status-appropriate message below.
  }

  if (response.status === 404) {
    throw new ApiError(
      404,
      data?.error?.code || 'INVITE_INVALID',
      data?.error?.message || 'This invite link is not valid. Ask your admin for a new one.',
    );
  }
  if (response.status === 429) {
    throw new ApiError(
      429,
      data?.error?.code || 'TOO_MANY_REQUESTS',
      data?.error?.message || 'Too many requests. Please try again later.',
      parseRetryAfter(response),
    );
  }

  throw new ApiError(
    response.status,
    data?.error?.code || (response.status === 422 ? 'WEAK_PASSWORD' : 'SERVER_ERROR'),
    data?.error?.message || 'Could not create your account.',
  );
}

/** Full-page OAuth redirect URLs for connecting Slack or Jira (v6 section 9f). */
export const SLACK_CONNECT_URL = `${API_URL}/api/slack/connect`;
export const JIRA_CONNECT_URL = `${API_URL}/api/jira/connect`;
export const GITHUB_CONNECT_URL = `${API_URL}/api/github/connect`;

export function getConnectUrl(provider, baseUrl = API_URL) {
  const normalized = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
  if (normalized !== 'slack' && normalized !== 'jira' && normalized !== 'github') return '';
  const base = String(baseUrl || API_URL).replace(/\/+$/, '');
  return `${base}/api/${normalized}/connect`;
}

export function getSlackConnectUrl(baseUrl = API_URL) {
  return getConnectUrl('slack', baseUrl);
}

export function getJiraConnectUrl(baseUrl = API_URL) {
  return getConnectUrl('jira', baseUrl);
}

export function getGithubConnectUrl(baseUrl = API_URL) {
  return getConnectUrl('github', baseUrl);
}

// ---- Admin endpoints (API contract v6, sections 9d, 9e, 9g, 9h, 9k) --------------------

async function adminRequest(path, { method = 'GET', body, allowNotFound = false } = {}) {
  const hasBody = body !== undefined;
  let response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      credentials: 'include',
      headers: hasBody ? { 'Content-Type': 'application/json' } : undefined,
      body: hasBody ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  if (response.status === 401) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in.');
  }
  if (response.status === 403) {
    throw new ApiError(403, 'FORBIDDEN', "You don't have permission.");
  }
  if (response.status === 204) {
    return null;
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    if (response.ok) {
      throw new ApiError(
        response.status,
        'INVALID_RESPONSE',
        'Received an invalid response from the server.',
      );
    }
  }

  if (response.status === 404 || response.status === 405) {
    if (allowNotFound || data?.error?.code) {
      throw new ApiError(
        response.status,
        data?.error?.code || 'NOT_FOUND',
        data?.error?.message || 'The requested item was not found.',
      );
    }
    throw new ApiError(
      response.status,
      'NOT_AVAILABLE',
      'This part is not connected to the server yet.',
    );
  }

  if (!response.ok) {
    const code = data?.error?.code || 'SERVER_ERROR';
    const message = data?.error?.message || 'Could not load this part.';
    throw new ApiError(response.status, code, message);
  }
  return data;
}

/** Security overview summary counts from audit_events (GET /api/admin/summary?hours=24, v6 9g). */
export async function getAdminSummary(hours = 24) {
  return adminRequest(`/api/admin/summary?hours=${encodeURIComponent(hours)}`);
}

/** Full detail of a single request (GET /api/admin/requests/{id}, v6 9h). Unknown id -> 404 NOT_FOUND. */
export async function getAdminRequestDetail(requestId) {
  const cleanId = typeof requestId === 'string' ? requestId.trim() : '';
  if (!cleanId) {
    throw new ApiError(404, 'NOT_FOUND', 'There is no such request.');
  }
  return adminRequest(`/api/admin/requests/${encodeURIComponent(cleanId)}`, {
    allowNotFound: true,
  });
}

/** AI call totals and recent call records (GET /api/admin/ai-calls?limit=100, v6 9h). */
export async function getAdminAiCalls(limit = 100) {
  const data = await adminRequest(`/api/admin/ai-calls?limit=${encodeURIComponent(limit)}`);
  const calls = Array.isArray(data?.calls) ? data.calls : [];
  const totals =
    data?.totals && typeof data.totals === 'object'
      ? {
          calls: Number(data.totals.calls) || 0,
          tokens: Number(data.totals.tokens) || 0,
          avg_duration_ms: Number(data.totals.avg_duration_ms) || 0,
          failed: Number(data.totals.failed) || 0,
        }
      : {
          calls: calls.length,
          tokens: calls.reduce(
            (sum, c) => sum + (Number(c?.input_tokens) || 0) + (Number(c?.output_tokens) || 0),
            0,
          ),
          avg_duration_ms: calls.length
            ? calls.reduce((sum, c) => sum + (Number(c?.duration_ms) || 0), 0) / calls.length
            : 0,
          failed: calls.filter((c) => c?.result !== 'ok').length,
        };
  return { totals, calls };
}

/** Active sessions: username, name, timestamps (GET /api/admin/sessions, v6 9h). Never session tokens. */
export async function getAdminSessions() {
  const data = await adminRequest('/api/admin/sessions');
  return Array.isArray(data?.sessions) ? data.sessions : [];
}

/**
 * Every message the assistant kept away from the AI, always masked (GET /api/admin/flagged, v6 9h):
 * removed by the detector, secrets hidden at sync, or secrets typed into a question.
 */
export async function getAdminFlagged(kind = 'all', limit = 100) {
  const data = await adminRequest(
    `/api/admin/flagged?kind=${encodeURIComponent(kind)}&limit=${encodeURIComponent(limit)}`,
  );
  return Array.isArray(data?.items) ? data.items : [];
}

/** Hidden instruction detector status, threshold, last measurement and recent scores (GET /api/admin/detector, v6 9h). */
export async function getAdminDetector() {
  return adminRequest('/api/admin/detector');
}

/** Slack channels, Jira projects, blocked counts and last sync runs (GET /api/admin/sources, v6 9k). */
export async function getAdminSources() {
  return adminRequest('/api/admin/sources');
}

/** Starts a background sync for Slack and Jira (POST /api/admin/sync, v6 9k). 202 started; 409 SYNC_RUNNING. */
export async function triggerAdminSync() {
  return adminRequest('/api/admin/sync', { method: 'POST', body: {} });
}

export const startAdminSync = triggerAdminSync;

/** Accounts list: username, name, role, active, linked status, pending invite (GET /api/admin/people, v6 9e). */
export async function getAdminPeople() {
  const data = await adminRequest('/api/admin/people');
  return Array.isArray(data?.people) ? data.people : [];
}

/** Creates an account invite and returns the one-time invite URL (POST /api/admin/invites, v6 9d). */
export async function createAdminInvite(username, name) {
  return adminRequest('/api/admin/invites', {
    method: 'POST',
    body: { username, name },
  });
}

/** Deactivates a person and ends their active sessions (POST /api/admin/people/{username}/deactivate, v6 9e). */
export async function deactivateAdminPerson(username) {
  return adminRequest(`/api/admin/people/${encodeURIComponent(username)}/deactivate`, {
    method: 'POST',
    allowNotFound: true,
  });
}

/** Reactivates an inactive person (POST /api/admin/people/{username}/activate, v6 9e). */
export async function activateAdminPerson(username) {
  return adminRequest(`/api/admin/people/${encodeURIComponent(username)}/activate`, {
    method: 'POST',
    allowNotFound: true,
  });
}

/** Repositories of the organization with their status (GET /api/admin/repos, v7 9m C4). */
export async function getAdminRepos() {
  return adminRequest('/api/admin/repos');
}

/** Allows a repository and starts a GitHub sync (POST /api/admin/repos/{repo_id}/add, v7 9m C4). 202 {started}. */
export async function addAdminRepo(repoId) {
  return adminRequest(`/api/admin/repos/${encodeURIComponent(repoId)}/add`, {
    method: 'POST',
    body: {},
    allowNotFound: true,
  });
}

/** Removes a repository and its stored data (POST /api/admin/repos/{repo_id}/remove, v7 9m C4). 204. */
export async function removeAdminRepo(repoId) {
  return adminRequest(`/api/admin/repos/${encodeURIComponent(repoId)}/remove`, {
    method: 'POST',
    body: {},
    allowNotFound: true,
  });
}

/** The repo map of a repository: status, lines and the last 20 updates (GET /api/admin/repos/{repo_id}/map, v7 9m C4). */
export async function getAdminRepoMap(repoId) {
  return adminRequest(`/api/admin/repos/${encodeURIComponent(repoId)}/map`, { allowNotFound: true });
}

/** Saves one corrected map line (PUT /api/admin/repos/{repo_id}/map, body {path, line}). 204; 422 MAP_LINE_REFUSED. */
export async function saveAdminRepoMapLine(repoId, path, line) {
  return adminRequest(`/api/admin/repos/${encodeURIComponent(repoId)}/map`, {
    method: 'PUT',
    body: { path, line },
    allowNotFound: true,
  });
}

/** Rewrites every map line (POST /api/admin/repos/{repo_id}/rebuild, v7 9m C4). 202 {started}. */
export async function rebuildAdminRepoMap(repoId) {
  return adminRequest(`/api/admin/repos/${encodeURIComponent(repoId)}/rebuild`, {
    method: 'POST',
    body: {},
    allowNotFound: true,
  });
}

// ---- Actions endpoints (API contract v7, section 9l / C4-C7) -----------------------------

/** Lists the signed-in person's actions (GET /api/actions?status=pending|all, v7 9l / C4). */
export async function getActions(status = 'pending') {
  const mode = status === 'all' ? 'all' : 'pending';
  let response;
  try {
    response = await fetch(`${API_URL}/api/actions?status=${encodeURIComponent(mode)}`, {
      method: 'GET',
      credentials: 'include',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    if (response.ok) {
      throw new ApiError(
        response.status,
        'INVALID_RESPONSE',
        'Received an invalid response from the server.',
      );
    }
  }

  if (!response.ok) {
    const defaultCode = response.status === 401 ? 'UNAUTHENTICATED' : 'SERVER_ERROR';
    const defaultMessage =
      response.status === 401 ? 'Please sign in.' : 'Could not load actions.';
    throw new ApiError(
      response.status,
      data?.error?.code || defaultCode,
      data?.error?.message || defaultMessage,
    );
  }

  return Array.isArray(data?.actions) ? data.actions : [];
}

/**
 * Approves an action (POST /api/actions/{id}/approve, v7 9l / C5).
 * Contract C5 requires a strictly empty body (any byte, even `{}`, returns 422).
 */
export async function approveAction(actionId) {
  const cleanId = typeof actionId === 'string' ? actionId.trim() : '';
  if (!cleanId) {
    throw new ApiError(404, 'NOT_FOUND', 'This action is not available.');
  }

  let response;
  try {
    response = await fetch(`${API_URL}/api/actions/${encodeURIComponent(cleanId)}/approve`, {
      method: 'POST',
      credentials: 'include',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    if (response.ok) {
      throw new ApiError(
        response.status,
        'INVALID_RESPONSE',
        'Received an invalid response from the server.',
      );
    }
  }

  if (!response.ok) {
    const fallbackCode =
      response.status === 401
        ? 'UNAUTHENTICATED'
        : response.status === 404
          ? 'NOT_FOUND'
          : response.status === 409
            ? 'ACTION_STALE'
            : response.status === 410
              ? 'ACTION_EXPIRED'
              : response.status === 502
                ? 'TARGET_ERROR'
                : 'SERVER_ERROR';
    const code = data?.error?.code || fallbackCode;
    const message = data?.error?.message || 'The action could not be completed.';
    const reason =
      typeof data?.error?.reason === 'string' && data.error.reason
        ? data.error.reason
        : typeof data?.reason === 'string' && data.reason
          ? data.reason
          : null;
    throw new ApiError(response.status, code, message, null, reason);
  }

  return data;
}

/**
 * Cancels, snoozes, or dismisses an open action (POST /api/actions/{id}/cancel, v7 9l / C6).
 * `reason` must be `'cancel' | 'not_now' | 'dismiss'`. Returns null on 204.
 */
export async function cancelAction(actionId, reason = 'cancel') {
  const cleanId = typeof actionId === 'string' ? actionId.trim() : '';
  if (!cleanId) {
    throw new ApiError(404, 'NOT_FOUND', 'This action is not available.');
  }

  let response;
  try {
    response = await fetch(`${API_URL}/api/actions/${encodeURIComponent(cleanId)}/cancel`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason }),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  if (response.status === 204 || response.ok) {
    return null;
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Non-JSON error response; fall back below.
  }

  const fallbackCode =
    response.status === 401
      ? 'UNAUTHENTICATED'
      : response.status === 404
        ? 'NOT_FOUND'
        : response.status === 409
          ? 'ACTION_NOT_PENDING'
          : response.status === 410
            ? 'ACTION_EXPIRED'
            : 'SERVER_ERROR';
  throw new ApiError(
    response.status,
    data?.error?.code || fallbackCode,
    data?.error?.message || 'Could not cancel this action.',
  );
}

/**
 * Admin actions log (GET /api/admin/actions?limit=100, v7 9l / C7).
 * Keeps strictly the C7 metadata fields — never payload, title, text, diff, or result URLs.
 */
export async function getAdminActions(limit = 100) {
  const data = await adminRequest(`/api/admin/actions?limit=${encodeURIComponent(limit)}`);
  const rows = Array.isArray(data?.actions) ? data.actions : [];
  return rows
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({
      id: typeof row.id === 'string' ? row.id : '',
      created_at: typeof row.created_at === 'string' ? row.created_at : null,
      kind: typeof row.kind === 'string' ? row.kind : '',
      origin: typeof row.origin === 'string' ? row.origin : '',
      requested_by: typeof row.requested_by === 'string' ? row.requested_by : null,
      approver: typeof row.approver === 'string' ? row.approver : null,
      status: typeof row.status === 'string' ? row.status : '',
      decided_at: typeof row.decided_at === 'string' ? row.decided_at : null,
      result_ref: typeof row.result_ref === 'string' ? row.result_ref : null,
      error_code: typeof row.error_code === 'string' ? row.error_code : null,
    }));
}

// ---- Assistant feed (API contract v7, 9m C5; S6-05) ---------------------------------------

/** The robot's feed (GET /api/assistant/feed): `{ notifications, suggestions }`, always both lists. */
export async function getAssistantFeed() {
  const data = await userGet('/api/assistant/feed', 'Could not load the assistant.');
  return {
    notifications: Array.isArray(data?.notifications) ? data.notifications : [],
    suggestions: Array.isArray(data?.suggestions) ? data.suggestions : [],
  };
}

/** Dismisses one notification (POST /api/assistant/notifications/{id}/dismiss). Returns null on 204. */
export async function dismissAssistantNotification(id) {
  const cleanId = Number.isInteger(id) && id > 0 ? String(id) : '';
  if (!cleanId) {
    throw new ApiError(404, 'NOT_FOUND', 'This notification is not available.');
  }

  let response;
  try {
    response = await fetch(`${API_URL}/api/assistant/notifications/${cleanId}/dismiss`, {
      method: 'POST',
      credentials: 'include',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  if (response.status === 204 || response.ok) {
    return null;
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Non-JSON error response; fall back below.
  }
  const fallbackCode =
    response.status === 401 ? 'UNAUTHENTICATED' : response.status === 404 ? 'NOT_FOUND' : 'SERVER_ERROR';
  throw new ApiError(
    response.status,
    data?.error?.code || fallbackCode,
    data?.error?.message || 'Could not dismiss this notification.',
  );
}

function browseQuery({ before, limit } = {}) {
  const params = new URLSearchParams();
  if (before) params.set('before', before);
  if (limit) params.set('limit', String(limit));
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** Messages of a channel (GET /api/slack/channels/{name}/messages, v7 9o). */
export async function getSlackMessages(name, options = {}) {
  const data = await userGet(
    `/api/slack/channels/${encodeURIComponent(name)}/messages${browseQuery(options)}`,
    'Could not load messages.',
  );
  return {
    channel: data?.channel || { name },
    messages: Array.isArray(data?.messages) ? data.messages : [],
    next_before: typeof data?.next_before === 'string' ? data.next_before : null,
  };
}

/** Tasks of a Jira project (GET /api/jira/projects/{key}/items, v7 9o). */
export async function getJiraItems(key, options = {}) {
  const data = await userGet(
    `/api/jira/projects/${encodeURIComponent(key)}/items${browseQuery(options)}`,
    'Could not load tasks.',
  );
  return {
    project: data?.project || { key },
    items: Array.isArray(data?.items) ? data.items : [],
    next_before: typeof data?.next_before === 'string' ? data.next_before : null,
  };
}

/**
 * Searches one tab (GET /api/{slack|jira|github}/search?q=, v7 9r). Returns { results, truncated }; keeps only the
 * fixed fields of each result (plain text, no ids).
 */
export async function searchTab(tab, query) {
  if (tab !== 'slack' && tab !== 'jira' && tab !== 'github') throw new Error('Unknown tab.');
  const data = await userGet(`/api/${tab}/search?q=${encodeURIComponent(query)}`, 'Could not search.');
  const text = (value) => (typeof value === 'string' ? value : '');
  const list = Array.isArray(data?.results) ? data.results : [];
  const results = list
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => {
      if (tab === 'slack') {
        return entry.type === 'channel'
          ? { type: 'channel', channel: text(entry.channel) }
          : {
              type: 'message',
              channel: text(entry.channel),
              ts: text(entry.ts),
              author: text(entry.author),
              sent_at: text(entry.sent_at),
              text: text(entry.text),
            };
      }
      if (tab === 'jira') {
        return {
          key: text(entry.key),
          project: text(entry.project),
          title: text(entry.title),
          status: typeof entry.status === 'string' && entry.status ? entry.status : null,
          updated_at: text(entry.updated_at),
        };
      }
      return entry.type === 'file'
        ? { type: 'file', repo: text(entry.repo), path: text(entry.path) }
        : {
            type: 'line',
            repo: text(entry.repo),
            path: text(entry.path),
            line_no: Number.isInteger(entry.line_no) ? entry.line_no : null,
            text: text(entry.text),
          };
    });
  return { results, truncated: data?.truncated === true };
}

/** Status names an issue can move to now, read live from Jira (GET /api/jira/issues/{key}/transitions, v7 9p). */
export async function getJiraTransitions(key) {
  const data = await userGet(
    `/api/jira/issues/${encodeURIComponent(key)}/transitions`,
    'Could not load statuses.',
  );
  const list = Array.isArray(data?.transitions) ? data.transitions : [];
  return list.filter((entry) => entry && typeof entry.name === 'string' && entry.name.trim() !== '');
}

/** Asks the server to sync one source now (POST /api/browse/refresh, v7 9o). Returns { started }. */
export async function refreshBrowse(source, target) {
  let response;
  try {
    response = await fetch(`${API_URL}/api/browse/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, target }),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    if (response.ok) {
      throw new ApiError(response.status, 'INVALID_RESPONSE', 'Received an invalid response from the server.');
    }
  }

  if (!response.ok) {
    const fallbackCode =
      response.status === 401 ? 'UNAUTHENTICATED' : response.status === 429 ? 'TOO_MANY_REQUESTS' : 'SERVER_ERROR';
    throw new ApiError(
      response.status,
      data?.error?.code || fallbackCode,
      data?.error?.message || 'Could not refresh.',
      parseRetryAfter(response),
    );
  }
  return { started: data?.started === true };
}
