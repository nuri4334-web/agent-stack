export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000';

export class ApiError extends Error {
  constructor(status, code, message, retryAfterSeconds = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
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

export function getConnectUrl(provider, baseUrl = API_URL) {
  const normalized = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
  if (normalized !== 'slack' && normalized !== 'jira') return '';
  const base = String(baseUrl || API_URL).replace(/\/+$/, '');
  return `${base}/api/${normalized}/connect`;
}

export function getSlackConnectUrl(baseUrl = API_URL) {
  return getConnectUrl('slack', baseUrl);
}

export function getJiraConnectUrl(baseUrl = API_URL) {
  return getConnectUrl('jira', baseUrl);
}

// ---- Proposed admin endpoints (not in the server yet) ----------------------------------
// Some of these are from the earlier draft and differ from API contract v6 (S5-07 aligns them). Until the server has them, a 404 or 405
// becomes NOT_AVAILABLE and the screen says "not connected yet" instead of failing.

async function adminRequest(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      credentials: 'include',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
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
  if (response.status === 404 || response.status === 405) {
    throw new ApiError(response.status, 'NOT_AVAILABLE', 'This part is not connected to the server yet.');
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
    const code = data?.error?.code || 'SERVER_ERROR';
    const message = data?.error?.message || 'Could not load this part.';
    throw new ApiError(response.status, code, message);
  }
  return data;
}

/** AI call records: model, result, messages sent, tokens, duration. Never question or answer text. */
export async function getAdminAiCalls(limit = 50) {
  const data = await adminRequest(`/api/admin/ai-calls?limit=${limit}`);
  return Array.isArray(data?.calls) ? data.calls : [];
}

/** Every synced channel with its status (allowed / excluded / blocked) and members. */
export async function getAdminChannels() {
  const data = await adminRequest('/api/admin/channels');
  return Array.isArray(data?.channels) ? data.channels : [];
}

/** Accounts: user name, name, role, active, Slack linked. Never the password hash. */
export async function getAdminAccounts() {
  const data = await adminRequest('/api/admin/accounts');
  return Array.isArray(data?.accounts) ? data.accounts : [];
}

/** Open sessions: who, since when, until when. Never the session token. */
/**
 * Every message the assistant kept away from the AI, always masked (API contract v6, 9h, S5-02):
 * removed by the detector, a secret hidden at sync, a secret typed into a question.
 */
export async function getAdminFlagged(kind = 'all', limit = 100) {
  const data = await adminRequest(`/api/admin/flagged?kind=${encodeURIComponent(kind)}&limit=${limit}`);
  return Array.isArray(data?.items) ? data.items : [];
}

export async function getAdminSessions() {
  const data = await adminRequest('/api/admin/sessions');
  return Array.isArray(data?.sessions) ? data.sessions : [];
}

/** The last Slack sync and whether one is running. */
export async function getAdminSlackSync() {
  return adminRequest('/api/admin/slack-sync');
}

/** Starts a Slack sync (admin only). */
export async function startAdminSlackSync() {
  return adminRequest('/api/admin/slack-sync', { method: 'POST', body: {} });
}

/** Hidden instruction detector: is it ready, and the last measurement (counts only). */
export async function getAdminDetector() {
  return adminRequest('/api/admin/detector');
}

/** Detector scores of the messages one request checked: channel, score, verdict. Never text. */
export async function getAdminDetectorScores(requestId) {
  const data = await adminRequest(`/api/admin/requests/${encodeURIComponent(requestId)}/detector`);
  return {
    available: data?.available !== false,
    threshold: Number(data?.threshold) || 0.5,
    checked: Array.isArray(data?.checked) ? data.checked : [],
  };
}
