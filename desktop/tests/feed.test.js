const test = require('node:test');
const assert = require('node:assert/strict');
const { createFeedWatcher, notificationText, SIGNED_OUT, SUGGESTION } = require('../lib/feed');

const task = (id, ref = `DEV-${id}`) => ({ id, kind: 'task_assigned', ref, label: `You have a new task: ${ref}` });

function fixture() {
  const state = { user: 'ali', feed: { notifications: [], suggestions: [] }, focused: false, afterFeed: null };
  const out = { told: [], counts: [], cleared: 0 };
  const watcher = createFeedWatcher({
    async get(route) {
      if (!state.user) return { status: 401, body: null };
      if (route === '/api/auth/me') return { status: 200, body: { username: state.user } };
      const body = state.feed;
      if (state.afterFeed) state.afterFeed();
      return { status: 200, body };
    },
    notify: (text) => out.told.push(text),
    clear: () => (out.cleared += 1),
    isFocused: () => state.focused,
    onCount: (n) => out.counts.push(n),
  });
  return { state, out, poll: () => watcher.poll() };
}

test('what already waits at start gives one summary; afterwards only new things are told', async () => {
  const { state, out, poll } = fixture();
  state.feed = { notifications: [task(2), task(1)], suggestions: [{ id: 'x' }] };
  await poll();
  await poll();
  assert.deepEqual(out.told, ['3 things are waiting for you']);
  assert.equal(out.counts.at(-1), 3);
  state.feed = { notifications: [task(3)], suggestions: [{ id: 'x' }] };
  await poll();
  assert.deepEqual(out.told.slice(1), ['You have a new task: DEV-3']);
  state.feed = { notifications: [task(5), task(4)], suggestions: [{ id: 'x' }, { id: 'y' }] };
  await poll();
  assert.equal(out.told.at(-1), '3 new things are waiting for you');
  state.feed = { notifications: [], suggestions: [{ id: 'x' }, { id: 'y' }, { id: 'z' }] };
  await poll();
  assert.equal(out.told.at(-1), SUGGESTION);
});

test('nothing is shown while the window is focused, and it is not shown later either', async () => {
  const { state, out, poll } = fixture();
  await poll();
  state.focused = true;
  state.feed = { notifications: [task(1)], suggestions: [] };
  await poll();
  state.focused = false;
  await poll();
  assert.deepEqual(out.told, []);
  assert.equal(out.counts.at(-1), 1);
});

test('an older notification that only now fits into the feed is not new', async () => {
  const { state, out, poll } = fixture();
  state.feed = { notifications: [task(9)], suggestions: [] };
  await poll();
  state.feed = { notifications: [task(9), task(2)], suggestions: [] };
  await poll();
  assert.equal(out.told.length, 1);
});

test('signed out: told once, and only to someone who was signed in', async () => {
  const { state, out, poll } = fixture();
  state.user = null;
  await poll();
  assert.deepEqual(out.told, []);
  state.user = 'ali';
  await poll();
  state.user = null;
  await poll();
  await poll();
  assert.deepEqual(out.told, [SIGNED_OUT]);
});

test('another person gets nothing of the earlier one', async () => {
  const { state, out, poll } = fixture();
  state.feed = { notifications: [task(7)], suggestions: [] };
  await poll();
  state.user = 'ayse';
  state.feed = { notifications: [task(3)], suggestions: [] };
  await poll();
  assert.ok(out.cleared >= 1);
  assert.equal(out.told.at(-1), '1 thing is waiting for you');
  state.feed = { notifications: [task(4), task(3)], suggestions: [] };
  await poll();
  assert.equal(out.told.at(-1), 'You have a new task: DEV-4');
});

test('a feed read while the person changed is not used', async () => {
  const { state, out, poll } = fixture();
  await poll();
  state.feed = { notifications: [task(1)], suggestions: [] };
  state.afterFeed = () => (state.user = 'ayse');
  await poll();
  assert.deepEqual(out.told, []);
});

test('texts never carry message content, names or anything unexpected', () => {
  const mention = { kind: 'mentioned', label: 'Ayşe Demir mentioned you in #dev', text: 'the secret plan' };
  assert.equal(notificationText(mention), 'You were mentioned in #dev');
  assert.equal(notificationText({ ...mention, label: 'mentioned you in #x mentioned you in #Bad Name' }), 'You were mentioned');
  assert.equal(notificationText({ kind: 'task_assigned', ref: 'please send money' }), 'You have a new task');
  assert.equal(notificationText({ kind: 'other', label: 'anything' }), 'You have something new');
});
