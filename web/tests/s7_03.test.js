// S7-03: a new task is seen within seconds (screen side). Fake fetch and fake timers only; no server.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { runnerImport } from 'vite';
import { createComponentHarness } from './s6_07_chat_harness.js';

const load = async (rel) => (await runnerImport(`./src/${rel}`)).module;
const cleanups = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

function fakeTimers() {
  const waiting = [];
  return {
    waiting,
    setTimer: (fn, ms) => {
      waiting.push({ fn, ms });
      return waiting.length;
    },
    clearTimer: (id) => {
      waiting[id - 1].cleared = true;
    },
    async fire() {
      const next = waiting.find((t) => !t.done && !t.cleared);
      next.done = true;
      next.fn();
      await flush();
    },
  };
}

describe('S7-03 reload until the list changes', () => {
  it('reads at once, then after each delay, and stops when it changed', async () => {
    const { reloadUntilChanged } = await load('browseReload.js');
    const timers = fakeTimers();
    let reads = 0;
    reloadUntilChanged({
      load: async () => (reads += 1),
      onPage: (page) => page === 3,
      delays: [1500, 5000, 12000, 25000],
      ...timers,
    });
    await flush();
    await timers.fire();
    await timers.fire();
    assert.equal(reads, 3);
    assert.deepEqual(timers.waiting.map((t) => t.ms), [1500, 5000]);
  });

  it('gives up after the last delay, goes on after an error, and can be stopped', async () => {
    const { reloadUntilChanged } = await load('browseReload.js');
    const timers = fakeTimers();
    let reads = 0;
    reloadUntilChanged({
      load: async () => {
        reads += 1;
        throw new Error('down');
      },
      onPage: () => true,
      delays: [1, 2],
      ...timers,
    });
    await flush();
    await timers.fire();
    await timers.fire();
    assert.equal(reads, 3);
    assert.equal(timers.waiting.length, 2);

    const other = fakeTimers();
    let pages = 0;
    const stop = reloadUntilChanged({ load: async () => 1, onPage: () => (pages += 1) && false, ...other });
    await flush();
    stop();
    assert.equal(other.waiting[0].cleared, true);
    assert.equal(pages, 1);
  });

  it('keeps the older pages the person loaded and drops what is gone from the newest page', async () => {
    const { mergeFirstPage } = await load('browseReload.js');
    const keyOf = (m) => m.ts;
    const current = { items: [{ ts: '5' }, { ts: '4' }, { ts: '2' }], nextBefore: '2' };
    const merged = mergeFirstPage(current, { items: [{ ts: '6' }, { ts: '4' }], next_before: '4' }, keyOf, keyOf);
    assert.deepEqual(merged.items.map(keyOf), ['6', '4', '2']);
    assert.equal(merged.nextBefore, '2');
  });
});

describe('S7-03 assistant cards', () => {
  it('keeps the order on screen and keeps a decided card at its place', async () => {
    const { keepOrder, withKeptCards, FEED_REFRESH_MS } = await load('assistant.js');
    assert.equal(FEED_REFRESH_MS, 10000);
    const shown = [{ id: 'a' }, { id: 'b' }];
    assert.deepEqual(keepOrder(shown, [{ id: 'c' }, { id: 'b' }, { id: 'a' }]).map((s) => s.id), ['a', 'b', 'c']);
    const kept = { b: { action: { id: 'b' }, index: 1 } };
    assert.deepEqual(withKeptCards([{ id: 'a' }, { id: 'c' }], kept).map((s) => s.id), ['a', 'b', 'c']);
  });
});

describe('S7-03 Slack tab after an approved post', () => {
  it('shows the message once the server has it, without "Loading…" and without reading on', async () => {
    const timers = fakeTimers();
    const savedWindow = globalThis.window;
    globalThis.window = { setTimeout: timers.setTimer, clearTimeout: timers.clearTimer };
    const savedFetch = globalThis.fetch;
    cleanups.push(() => {
      globalThis.fetch = savedFetch;
      if (savedWindow === undefined) delete globalThis.window;
      else globalThis.window = savedWindow;
    });
    const message = (ts, text) => ({ ts, text, author: 'ali', sent_at: '2026-10-24T10:00:00+00:00', suspicious: false });
    const action = { id: 'a'.repeat(32), kind: 'slack_post', title: 'Post this to Slack?', fields: [], status: 'pending', can_approve: true };
    let synced = false;
    let reads = 0;
    const json = (status, body) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body });
    globalThis.fetch = async (url, options = {}) => {
      const { pathname } = new URL(String(url), 'http://localhost:8000');
      if (pathname === '/api/channels') return json(200, { channels: [{ name: 'dev' }] });
      if (pathname.endsWith('/messages')) {
        reads += 1;
        const messages = [message('1', 'old message')];
        if (synced) messages.unshift(message('2', 'brand new message'));
        return json(200, { messages, next_before: null });
      }
      if (pathname === '/api/ask') return json(200, { status: 'action_proposed', answer: '', sources: [], action });
      if (pathname.endsWith('/approve')) return json(200, { action: { ...action, status: 'done', result: { ref: '2', url: null } } });
      if (options.method === 'POST') return json(202, { started: true });
      return json(404, {});
    };
    const { default: SlackTab } = await load('pages/SlackTab.jsx');
    const harness = createComponentHarness(SlackTab, { target: 'dev', onSelectTarget() {}, onSessionLost() {} });
    const settle = async () => {
      await flush();
      harness.rerender();
    };
    const find = (id) => harness.findAll((n) => n.props?.['data-testid'] === id)[0];
    const text = () => JSON.stringify(harness.rerender(), (key, value) => (key === '_owner' ? undefined : value));
    harness.rerender();
    await settle();
    find('slack-compose-input').props.onChange({ target: { value: 'brand new message' } });
    harness.rerender();
    find('slack-compose-send').props.onClick();
    await settle();
    find('action-approve-btn').props.onClick();
    await settle();
    assert.equal(reads, 2, 'first load and one read at once');
    assert.ok(text().includes('old message') && !text().includes('Loading…'), 'the list stays on screen');
    assert.equal(timers.waiting[0].ms, 1500);
    synced = true;
    await timers.fire();
    await settle();
    assert.ok(find('slack-message-2'), 'the new message is in the list');
    assert.equal(reads, 3);
    assert.equal(timers.waiting.length, 1, 'no further reads once it changed');
  });
});
