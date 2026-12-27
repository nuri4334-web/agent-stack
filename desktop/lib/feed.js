// The notifications of the desktop app: it reads the assistant feed and tells what is new, with fixed texts only.
// Message text, people's names and suggestion contents from the feed never reach a notification.

const SIGNED_OUT = 'You were signed out. Open Agent Stack and sign in again.';
const SUGGESTION = 'The assistant has a suggestion for you';
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,30}-[0-9]{1,10}$/;
const CHANNEL_AT_END = / mentioned you in #([\p{Ll}\p{Lo}\p{N}_-]{1,80})$/u;

const list = (value) => (Array.isArray(value) ? value : []);

function notificationText(notification) {
  if (notification.kind === 'task_assigned') {
    return ISSUE_KEY.test(notification.ref) ? `You have a new task: ${notification.ref}` : 'You have a new task';
  }
  if (notification.kind === 'mentioned') {
    const channel = CHANNEL_AT_END.exec(String(notification.label))?.[1];
    return channel ? `You were mentioned in #${channel}` : 'You were mentioned';
  }
  return 'You have something new';
}

function feedItems(feed) {
  return [
    ...list(feed?.notifications).map((n) => ({ key: `n:${n.id}`, id: n.id, text: notificationText(n) })),
    ...list(feed?.suggestions).map((s) => ({ key: `s:${s.id}`, text: SUGGESTION })),
  ];
}

/**
 * get(path) -> { status, body }. notify(text) shows one notification, clear() removes the shown ones,
 * onCount(n) is the number waiting. All memory is per person and forgotten on a change of person.
 */
function createFeedWatcher({ get, notify, clear, isFocused, onCount }) {
  let person = null;
  let seen = new Set();
  let highest = 0; // older notifications that only now fit into the feed are not new
  let busy = false;

  function forget() {
    person = null;
    seen = new Set();
    highest = 0;
    clear();
    onCount(0);
  }

  const tell = (text) => {
    if (!isFocused()) notify(text);
  };

  async function read() {
    const me = await get('/api/auth/me');
    if (me.status === 401) {
      if (person !== null) {
        forget();
        tell(SIGNED_OUT);
      }
      return;
    }
    if (me.status !== 200) return;
    const feed = await get('/api/assistant/feed');
    if (feed.status !== 200) return;
    // Someone else may have signed in between the two requests: then this feed is not used.
    const after = await get('/api/auth/me');
    if (after.status !== 200 || after.body?.username !== me.body?.username) return;

    const items = feedItems(feed.body);
    const first = person !== me.body.username;
    if (first) {
      if (person !== null) forget();
      person = me.body.username;
    }
    const fresh = items.filter((item) => !seen.has(item.key) && !(item.id !== undefined && item.id <= highest));
    for (const item of items) {
      seen.add(item.key);
      if (item.id > highest) highest = item.id;
    }
    onCount(items.length);
    if (first) {
      if (items.length) tell(items.length === 1 ? '1 thing is waiting for you' : `${items.length} things are waiting for you`);
    } else if (fresh.length) {
      tell(fresh.length === 1 ? fresh[0].text : `${fresh.length} new things are waiting for you`);
    }
  }

  return {
    async poll() {
      if (busy) return;
      busy = true;
      try {
        await read();
      } catch {
        // The server is away for a moment: the next round tries again.
      } finally {
        busy = false;
      }
    },
  };
}

module.exports = { createFeedWatcher, notificationText, SIGNED_OUT, SUGGESTION };
