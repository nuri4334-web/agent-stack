import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(WEB_DIR, 'src');

async function load(rel) {
  return (await runnerImport(`./src/${rel}`)).module;
}

function read(rel) {
  return fs.readFileSync(path.join(SRC_DIR, rel), 'utf8');
}

describe('S6-05 helpers', () => {
  it('counts notifications and suggestions and formats the badge', async () => {
    const { FEED_REFRESH_MS, badgeText, feedCount } = await load('assistant.js');
    assert.equal(FEED_REFRESH_MS, 60000);
    assert.equal(feedCount({ notifications: [1, 2], suggestions: [3] }), 3);
    assert.equal(feedCount({}), 0);
    assert.equal(feedCount(null), 0);
    assert.equal(badgeText(0), '');
    assert.equal(badgeText(1), '1');
    assert.equal(badgeText(9), '9');
    assert.equal(badgeText(10), '9+');
    assert.equal(badgeText(120), '9+');
    assert.equal(badgeText(undefined), '');
  });
});

describe('S6-05 api functions', () => {
  it('reads the feed and dismisses a notification', async () => {
    const api = await load('api.js');
    const calls = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      calls.push([String(url), init]);
      if (String(url).endsWith('/api/assistant/feed')) {
        return new Response(JSON.stringify({ notifications: [{ id: 7 }], suggestions: [] }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    };
    try {
      const feed = await api.getAssistantFeed();
      assert.deepEqual(feed, { notifications: [{ id: 7 }], suggestions: [] });
      assert.equal(await api.dismissAssistantNotification(7), null);
      assert.ok(calls[0][0].endsWith('/api/assistant/feed'));
      assert.equal(calls[0][1].credentials, 'include');
      assert.ok(calls[1][0].endsWith('/api/assistant/notifications/7/dismiss'));
      assert.equal(calls[1][1].method, 'POST');
      assert.equal(calls[1][1].credentials, 'include');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('turns a 401 and a 404 into ApiError', async () => {
    const api = await load('api.js');
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'x' } }), { status: 404 });
    try {
      await assert.rejects(() => api.dismissAssistantNotification(3), (e) => e.status === 404 && e.code === 'NOT_FOUND');
      await assert.rejects(() => api.dismissAssistantNotification('abc'), (e) => e.status === 404);
      globalThis.fetch = async () => new Response('{}', { status: 401 });
      await assert.rejects(() => api.getAssistantFeed(), (e) => e.status === 401);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('S6-05 robot', () => {
  it('renders a closed robot with a label and no badge at zero', async () => {
    const mod = await load('components/Assistant.jsx');
    const html = renderToStaticMarkup(
      React.createElement(mod.default, { currentUser: { username: 'ali' }, onAskQuestion() {}, onSessionLost() {} }),
    );
    assert.match(html, /data-testid="assistant-robot"/);
    assert.match(html, /aria-label="Assistant"/);
    assert.doesNotMatch(html, /assistant-badge/);
    assert.doesNotMatch(html, /assistant-panel/);
  });

  it('shows plain text only, keeps no storage and has mobile and theme rules', () => {
    const source = read('components/Assistant.jsx');
    assert.doesNotMatch(source, /dangerouslySetInnerHTML/);
    assert.doesNotMatch(source, /localStorage|sessionStorage/);
    assert.match(source, /variant="assistant"/);
    assert.match(source, /visibilityState/);
    const css = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');
    const block = css.slice(css.indexOf('S6-05: the assistant robot'));
    assert.match(block, /@media \(max-width: 640px\)/);
    assert.match(block, /var\(--forest-bg\)/);
  });

  it('the Chat box holds a requested question without sending it', async () => {
    const { Chat } = await load('pages/Chat.jsx');
    const html = renderToStaticMarkup(
      React.createElement(Chat, {
        currentUser: { username: 'ali', name: 'Ali', role: 'user', slack_linked: true, jira_linked: true },
        initialChannels: [],
        initialProjects: [],
        initialPeople: [],
        questionRequest: { text: '#dev What did Deniz ask me?', nonce: 1 },
      }),
    );
    assert.match(html, /#dev What did Deniz ask me\?/);
    assert.doesNotMatch(html, /Thinking|typing-indicator/);
  });
});
