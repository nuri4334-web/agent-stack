// Where the window may go: its own address, and the sign-in pages while a "Connect ..." flow is running.
const PROVIDER_HOSTS = {
  slack: ['slack.com'],
  jira: ['atlassian.com'],
  github: ['github.com'],
};
// GitHub has one sign-in host; Slack and Atlassian use subdomains (workspace, auth, id).
const SUBDOMAINS = { slack: true, jira: true, github: false };

function parse(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isOwn(url, origin) {
  return parse(url)?.origin === origin;
}

function isProviderPage(url, provider) {
  const target = parse(url);
  if (!provider || !target || target.protocol !== 'https:' || target.port) return false;
  return PROVIDER_HOSTS[provider].some(
    (host) => target.hostname === host || (SUBDOMAINS[provider] && target.hostname.endsWith(`.${host}`)),
  );
}

/** Which connect flow is running after going to `url`: the own connect address starts one, the own screen ends it. */
function nextProvider(url, provider, origin) {
  const target = parse(url);
  if (!target || target.origin !== origin) return provider;
  const connect = /^\/api\/(slack|jira|github)\/connect$/.exec(target.pathname);
  if (connect) return connect[1];
  return target.pathname.startsWith('/api/') ? provider : null;
}

/** 'allow' (in the window), 'external' (default browser) or 'block'. */
function decide(url, provider, origin) {
  if (isOwn(url, origin) || isProviderPage(url, provider)) return 'allow';
  return isWebAddress(url) ? 'external' : 'block';
}

function isWebAddress(url) {
  const protocol = parse(url)?.protocol;
  return protocol === 'https:' || protocol === 'http:';
}

module.exports = { isOwn, isProviderPage, nextProvider, decide, isWebAddress };
