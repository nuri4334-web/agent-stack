// S6-30 phase 1 tests (K-A): shared design pieces, top bar bell, page shell, Chat screen (Sources menu, ready-made
// questions, source picker). Fake fetch only; all data is synthetic.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';
import { loadSrcModule, mountChat, settle } from './s6_07_chat_harness.js';

const h = React.createElement;
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const render = (node) => renderToStaticMarkup(node);
const byId = (harness, id) => harness.findAll((n) => n.props && n.props['data-testid'] === id);
const clickEvent = () => ({ preventDefault() {}, stopPropagation() {} });

describe('S6-30 chatSources (pure helpers)', () => {
  it('appends repo tokens and triggers with one space', async () => {
    const m = await loadSrcModule('chatSources.js');
    assert.equal(m.appendRepoToken('', 'payments'), 'repo:payments ');
    assert.equal(m.appendRepoToken('Explain', 'payments'), 'Explain repo:payments ');
    assert.equal(m.appendRepoToken('Explain ', 'payments'), 'Explain repo:payments ');
    assert.equal(m.appendRepoToken('x', '  '), 'x');
    assert.equal(m.appendTrigger('', '#'), '#');
    assert.equal(m.appendTrigger('Look at', '@'), 'Look at @');
    assert.equal(m.appendTrigger('Look at ', 'repo:'), 'Look at repo:');
  });

  it('builds at most three ready-made questions, only from sources the person can reach', async () => {
    const m = await loadSrcModule('chatSources.js');
    assert.deepEqual(m.buildSuggestions({}), []);
    const slackOnly = m.buildSuggestions({ channels: ['dev', 'genel'] });
    assert.equal(slackOnly.length, 1);
    assert.equal(slackOnly[0].provider, 'slack');
    assert.equal(slackOnly[0].text, 'What happened in #dev this week?');
    const all = m.buildSuggestions({ channels: ['dev'], projects: [{ key: 'DEV', name: 'Dev' }], repos: ['payments'] });
    assert.deepEqual(all.map((c) => c.provider), ['slack', 'jira', 'github']);
    assert.equal(all[1].text, 'Open tasks in @DEV');
    assert.equal(all[2].text, 'Explain how repo:payments works');
    assert.equal(m.suggestionFill(all[1]), 'Open tasks in @DEV ');
  });

  it('repoNames accepts strings and { name } and drops empties and duplicates', async () => {
    const m = await loadSrcModule('chatSources.js');
    assert.deepEqual(m.repoNames(['a', { name: 'b' }, '', 'a', null, { x: 1 }]), ['a', 'b']);
    assert.deepEqual(m.repoNames(null), []);
  });
});

describe('S6-30 Chat screen', () => {
  async function chat() {
    const ctx = await mountChat({ repos: ['payments', 'billing'] });
    await settle(ctx.harness);
    return ctx;
  }

  it('shows the Sources menu with the real lists and the greeting with the first name', async () => {
    const { harness, cleanup } = await chat();
    try {
      const html = harness.toHtml();
      assert.ok(html.includes('data-testid="sources-menu"'));
      assert.ok(byId(harness, 'source-slack-dev').length === 1);
      assert.ok(byId(harness, 'source-jira-DEV').length === 1);
      assert.ok(byId(harness, 'source-github-payments').length === 1);
      assert.ok(byId(harness, 'source-github-billing').length === 1);
      assert.ok(html.includes('Hi Ali, what would you like to know?'));
      assert.ok(html.includes("Ask about your team's Slack and Jira"));
      assert.ok(html.includes('How your question is protected'));
      assert.ok(html.includes('Sensitive data is masked before it reaches the AI.'));
    } finally {
      cleanup();
    }
  });

  it('a click in Sources only fills the question box (Slack, Jira and GitHub)', async () => {
    const { harness, fx, cleanup } = await chat();
    try {
      byId(harness, 'source-slack-dev')[0].props.onClick(clickEvent());
      harness.rerender();
      assert.equal(harness.getQuestionInput().props.value, '#dev ');
      byId(harness, 'source-jira-DEV')[0].props.onClick(clickEvent());
      harness.rerender();
      assert.equal(harness.getQuestionInput().props.value, '#dev @DEV ');
      byId(harness, 'source-github-payments')[0].props.onClick(clickEvent());
      harness.rerender();
      assert.equal(harness.getQuestionInput().props.value, '#dev @DEV repo:payments ');
      assert.equal(fx.calls.filter((c) => c.pathname === '/api/ask').length, 0, 'nothing is sent');
    } finally {
      cleanup();
    }
  });

  it('ready-made questions come from reachable sources, fill the box and never send', async () => {
    const { harness, fx, cleanup } = await chat();
    try {
      assert.equal(byId(harness, 'chat-suggestion-slack').length, 1);
      assert.equal(byId(harness, 'chat-suggestion-jira').length, 1);
      assert.equal(byId(harness, 'chat-suggestion-github').length, 1);
      byId(harness, 'chat-suggestion-jira')[0].props.onClick(clickEvent());
      harness.rerender();
      assert.equal(harness.getQuestionInput().props.value, 'Open tasks in @DEV ');
      assert.equal(fx.calls.filter((c) => c.pathname === '/api/ask').length, 0);
    } finally {
      cleanup();
    }
  });

  it('no ready-made question for a source with no items', async () => {
    const ctx = await mountChat({ repos: [] });
    try {
      await settle(ctx.harness);
      assert.equal(byId(ctx.harness, 'chat-suggestion-github').length, 0);
      assert.equal(byId(ctx.harness, 'chat-suggestion-slack').length, 1);
      assert.ok(ctx.harness.toHtml().includes('No repositories yet.'));
    } finally {
      ctx.cleanup();
    }
  });

  it('the source button opens a menu whose items add a trigger the picker understands', async () => {
    const { harness, cleanup } = await chat();
    try {
      byId(harness, 'composer-source-btn')[0].props.onClick(clickEvent());
      harness.rerender();
      const items = harness.findAll((n) => n.type === 'button' && /^(Slack channel|Jira project|GitHub repository)$/.test(
        [].concat(n.props.children).filter((c) => typeof c === 'string').join('')));
      assert.equal(items.length, 3);
      items[2].props.onClick(clickEvent());
      await settle(harness);
      assert.equal(harness.getQuestionInput().props.value, 'repo:');
    } finally {
      cleanup();
    }
  });

  it('the old question-box controls keep their labels (input name, Send, picker hint)', async () => {
    const { harness, cleanup } = await chat();
    try {
      const html = harness.toHtml();
      assert.ok(html.includes('aria-label="Your question"'));
      assert.ok(html.includes('data-testid="channel-picker-hint"'));
      assert.ok(html.includes('data-testid="question-highlight"'));
      assert.ok(/<button[^>]*type="submit"[^>]*>.*Send/.test(html));
    } finally {
      cleanup();
    }
  });
});

describe('S6-30 top bar, shell and shared pieces', () => {
  it('the bell shows the real count, toggles the panel and is absent without a bell prop', async () => {
    const { TopBar } = (await runnerImport('./src/components/TopBar.jsx')).module;
    const user = { username: 'ali', name: 'Ali Kaya', role: 'user' };
    const none = render(h(TopBar, { user, activePage: 'chat' }));
    assert.ok(!none.includes('topbar-bell'));
    let toggled = null;
    const bell = { open: false, count: 3, setOpen: (v) => { toggled = v; }, setCount() {} };
    const withBell = render(h(TopBar, { user, activePage: 'chat', bell }));
    assert.ok(withBell.includes('data-testid="topbar-bell"'));
    assert.ok(withBell.includes('aria-label="Notifications"'));
    assert.ok(/data-testid="topbar-bell-badge"[^>]*>3</.test(withBell));
    const zero = render(h(TopBar, { user, activePage: 'chat', bell: { ...bell, count: 0 } }));
    assert.ok(!zero.includes('topbar-bell-badge'));
    assert.equal(toggled, null);
  });

  it('keeps every nav testid, the active pill and the Security entry for admins only', async () => {
    const { TopBar } = (await runnerImport('./src/components/TopBar.jsx')).module;
    const user = { username: 'ali', name: 'Ali', role: 'user', slack_linked: true };
    const html = render(h(TopBar, { user, activePage: 'github' }));
    for (const id of ['nav-slack', 'nav-jira', 'nav-github']) assert.ok(html.includes(`data-testid="${id}"`));
    assert.ok(/segment-active active[^>]*aria-current="page"[^>]*data-testid="nav-github"/.test(html));
    assert.ok(!html.includes('Security'));
    assert.ok(render(h(TopBar, { user: { ...user, role: 'admin' }, activePage: 'security' })).includes('Security'));
  });

  it('PageShell renders side, main and aside areas with drawer buttons', async () => {
    const { default: PageShell } = (await runnerImport('./src/components/PageShell.jsx')).module;
    const html = render(h(PageShell, { sidebar: h('p', null, 'S'), aside: h('p', null, 'A'), sidebarLabel: 'Menu', asideLabel: 'Details' }, h('p', null, 'M')));
    assert.ok(html.includes('has-side') && html.includes('has-aside'));
    assert.ok(html.includes('shell-btn-side') && html.includes('shell-btn-aside'));
    const mainOnly = render(h(PageShell, null, h('p', null, 'M')));
    assert.ok(!mainOnly.includes('shell-drawer-bar') && !mainOnly.includes('shell-side'));
  });

  it('StatCard, StatusPill, DataTable, SearchBox and InitialAvatar render plain text only', async () => {
    const ui = (await runnerImport('./src/ui/index.jsx')).module;
    const attack = '<img src=x onerror=alert(1)>';
    assert.ok(!render(h(ui.StatCard, { label: attack, value: attack })).includes('<img'));
    assert.ok(render(h(ui.StatusPill, { tone: 'ok' }, 'Done')).includes('pill-ok'));
    const table = render(h(ui.DataTable, { columns: [{ key: 'a', header: 'A' }], rows: [{ id: 1, a: attack }], rowKey: (r) => r.id }));
    assert.ok(table.includes('data-table') && !table.includes('<img'));
    assert.equal(render(h(ui.DataTable, { columns: [], rows: [], rowKey: () => 1, empty: h('i', null, 'none') })), '<i>none</i>');
    assert.ok(render(h(ui.SearchBox, { label: 'Search files', value: '', onChange() {} })).includes('aria-label="Search files"'));
    assert.ok(render(h(ui.InitialAvatar, { name: 'Ali Kaya' })).includes('>AK<'));
  });

  it('Mascot draws all three poses and is decorative unless titled', async () => {
    const { default: Mascot } = (await runnerImport('./src/components/Mascot.jsx')).module;
    for (const pose of ['wave', 'shield', 'celebrate']) {
      const html = render(h(Mascot, { pose }));
      assert.ok(html.includes(`mascot-${pose}`) && html.includes('aria-hidden="true"'));
    }
    assert.ok(render(h(Mascot, { pose: 'wave', title: 'Agent Stack robot' })).includes('<title>Agent Stack robot</title>'));
    assert.ok(render(h(Mascot, { pose: 'nonsense' })).includes('mascot-wave'));
  });
});

describe('S6-30 source rules', () => {
  const files = ['components/Mascot.jsx', 'components/PageShell.jsx', 'components/SourcesMenu.jsx', 'components/TopBar.jsx', 'ui/index.jsx', 'pages/Chat.jsx'];

  it('no raw HTML injection and no hard-coded colors in the new components', () => {
    for (const rel of files) {
      const src = fs.readFileSync(path.join(SRC, rel), 'utf8');
      assert.ok(!src.includes('dangerouslySetInnerHTML'), `${rel} must render plain text`);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src.replace(/\/\/.*$/gm, '')), `${rel} must not hard-code colors`);
    }
  });

  it('App.jsx stays under 200 lines and the old robot stays mounted', () => {
    const app = fs.readFileSync(path.join(SRC, 'App.jsx'), 'utf8');
    assert.ok(app.split(/\r?\n/).length < 200);
    const assistant = fs.readFileSync(path.join(SRC, 'components/Assistant.jsx'), 'utf8');
    assert.ok(assistant.includes('data-testid="assistant-robot"'));
  });
});
