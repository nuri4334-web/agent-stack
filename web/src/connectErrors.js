// Pure, DOM-free OAuth connect status & error helpers (API contract v6, section 9f).

export const CONNECT_ERROR_MESSAGES = Object.freeze({
  STATE_INVALID: 'The link expired, try again',
  WRONG_WORKSPACE: 'This Slack account is from another workspace',
  UNKNOWN_ACCOUNT: 'This account is not in our Slack workspace / Jira site',
  ACCOUNT_TAKEN: 'This account is already connected to another person',
  PROVIDER_REFUSED: 'Connecting was cancelled',
  CONNECT_NOT_CONFIGURED: 'Connecting is not set up yet. Tell your admin.',
});

export const CONNECT_SUCCESS_MESSAGES = Object.freeze({
  slack: 'Slack connected',
  jira: 'Jira connected',
  github: 'GitHub connected',
});

export const DEFAULT_CONNECT_ERROR_MESSAGE = 'Could not connect your account. Try again.';

/**
 * Maps a `connect_error` query code to a plain-English user message.
 * Returns `''` for empty/missing input and a safe fallback for unknown codes.
 */
export function getConnectErrorMessage(code) {
  if (typeof code !== 'string') return '';
  const normalized = code.trim().toUpperCase();
  if (!normalized) return '';
  return CONNECT_ERROR_MESSAGES[normalized] || DEFAULT_CONNECT_ERROR_MESSAGE;
}

export const explainConnectError = getConnectErrorMessage;

/**
 * Maps a `connected` query provider (`slack` | `jira` | `github`) to its success banner message.
 */
export function getConnectSuccessMessage(provider) {
  if (typeof provider !== 'string') return '';
  const normalized = provider.trim().toLowerCase();
  return CONNECT_SUCCESS_MESSAGES[normalized] || '';
}

/**
 * Parses `?connected=...` and `?connect_error=...` from a URL search string,
 * returning any user-facing notice and the cleaned search string with those params removed.
 */
export function parseConnectQuery(search = '') {
  const raw = typeof search === 'string' ? search : '';
  const params = new URLSearchParams(raw);
  const rawConnected = params.get('connected');
  const rawError = params.get('connect_error');
  const hasConnectParams = params.has('connected') || params.has('connect_error');

  const connected = typeof rawConnected === 'string' ? rawConnected.trim().toLowerCase() : '';
  const connectError = typeof rawError === 'string' ? rawError.trim().toUpperCase() : '';

  let notice = null;
  const successMessage = getConnectSuccessMessage(connected);
  if (successMessage) {
    notice = {
      tone: 'ok',
      provider: connected,
      code: '',
      message: successMessage,
    };
  } else if (connectError) {
    notice = {
      tone: 'stop',
      provider: '',
      code: connectError,
      message: getConnectErrorMessage(connectError),
    };
  }

  params.delete('connected');
  params.delete('connect_error');
  const remaining = params.toString();
  const cleanedSearch = remaining ? `?${remaining}` : '';

  return {
    connected: successMessage ? connected : '',
    connectError,
    notice,
    cleanedSearch,
    hasConnectParams,
  };
}

/**
 * Parses `?connected=slack|jira|github` and `?connect_error=CODE` from a search string.
 * Returns `null` when neither connect param produces a notice, otherwise returns
 * `{ tone, provider, code, message, cleanedSearch }`.
 */
export function parseConnectSearch(search = '') {
  const parsed = parseConnectQuery(search);
  if (!parsed.notice) {
    return null;
  }
  return {
    ...parsed.notice,
    cleanedSearch: parsed.cleanedSearch,
  };
}

/**
 * Builds a cleaned relative URL (pathname + remaining search + hash) with
 * `connected` and `connect_error` query parameters stripped.
 */
export function buildCleanedConnectUrl(pathname = '/', search = '', hash = '') {
  const { cleanedSearch } = parseConnectQuery(search);
  const safePath = typeof pathname === 'string' && pathname.length > 0 ? pathname : '/';
  const safeHash = typeof hash === 'string' ? hash : '';
  return `${safePath}${cleanedSearch}${safeHash}`;
}

/**
 * Removes `?connected=` and `?connect_error=` from the given window-like object via
 * `history.replaceState` and returns the cleaned URL (or `null` when no connect params exist).
 */
export function clearConnectParams(win) {
  if (!win || !win.location) return null;
  const search = win.location.search || '';
  const { hasConnectParams } = parseConnectQuery(search);
  if (!hasConnectParams) return null;
  const cleanedUrl = buildCleanedConnectUrl(
    win.location.pathname || '/',
    search,
    win.location.hash || '',
  );
  if (win.history && typeof win.history.replaceState === 'function') {
    win.history.replaceState({}, '', cleanedUrl);
  }
  return cleanedUrl;
}
