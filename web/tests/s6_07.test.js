// S6-07 acceptance tests (screen + texts + scenario script): polish of the GitHub and robot screens.
// Written from the card and S6-07-TEKNIK-ARAYUZ before the code exists. Plain asserts, no network, no real services.
// Texts the interface fixes are asserted literally; component internals are not (rendered static markup + exports).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';
import { mountChat, settle, typeAndSettle } from './s6_07_chat_harness.js';
import {
  byTestId,
  clickWithBubbling,
  decodeHtmlEntities,
  makeFeed,
  makeNotification,
  makeTask,
  mountAssistant,
  stripTags,
} from './s6_07_assistant_harness.js';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(TESTS_DIR, '..');
const SRC_DIR = path.join(WEB_DIR, 'src');
const INDEX_CSS_PATH = path.join(SRC_DIR, 'index.css');

const moduleCache = new Map();
async function load(relFromSrc) {
  if (!moduleCache.has(relFromSrc)) {
    const loaded = await runnerImport(`./src/${relFromSrc}`);
    moduleCache.set(relFromSrc, loaded.module);
  }
  return moduleCache.get(relFromSrc);
}

const ok = (data) => ({ status: 'ok', data, error: null });
const textOf = (html) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Every rule of the stylesheet (also inside @media), as { selector, body }. Nested at-rules are flattened. */
function cssRules(css) {
  const rules = [];
  const text = stripCssComments(css);
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m = re.exec(text);
  while (m) {
    rules.push({ selector: m[1].trim(), body: m[2] });
    m = re.exec(text);
  }
  return rules.filter((r) => !r.selector.startsWith('@'));
}

function rulesFor(rules, className) {
  const re = new RegExp(`(^|[\\s,>+~])\\.${className}(?![\\w-])`);
  return rules.filter((r) => r.selector.split(',').some((part) => re.test(part.trim() ? ` ${part.trim()}` : '')));
}

const REPO = { repo_id: '5001', full_name: 'acme/payments', status: 'allowed', map_status: 'ready', collaborators: 2 };
const LINES = [
  { path: '', line: 'A demo payments service.', edited: false, file_changed: false, updated_at: 'x' },
  { path: 'src/', line: 'Source code.', edited: false, file_changed: false, updated_at: 'x' },
  { path: 'src/a.py', line: 'Handles a.', edited: false, file_changed: false, updated_at: 'x' },
];

const MAP_ERROR_TEXT = 'Could not update the map. Showing the last good version.';
const LOAD_ERROR_TEXT = 'Could not load. Try again.';
const NO_MAP_TEXT = 'No map yet.';
const LOADING_TEXT = 'Loading…';
const ALL_RETRY_PROPS = {
  onRetry: () => {},
  onReload: () => {},
  onRefresh: () => {},
  onTryAgain: () => {},
  onRetryMap: () => {},
  onRetryRepos: () => {},
};

// ---------------------------------------------------------------------------------------------------------------
describe('S6-07 K29-1: a map in error keeps its last good lines and says so', () => {
  const renderMap = async (map) => {
    const mod = await load('pages/security/RepoMap.jsx');
    return renderToStaticMarkup(React.createElement(mod.RepoMapView, { repo: REPO, map, ...ALL_RETRY_PROPS }));
  };

  it('test_1_1_the_warning_text_is_an_exported_constant', async () => {
    const mod = await load('pages/security/RepoMap.jsx');
    assert.equal(mod.MAP_ERROR_WARNING, MAP_ERROR_TEXT);
  });

  it('test_1_1_error_with_lines_shows_the_warning_above_all_the_lines', async () => {
    const html = await renderMap(ok({ map_status: 'error', lines: LINES, updates: [] }));
    const tag = /<[^>]*data-testid="map-error-warning"[^>]*>/.exec(html);
    assert.ok(tag, 'the warning element (data-testid="map-error-warning") must be rendered');
    assert.ok(/role="status"/.test(tag[0]), 'the warning has role="status"');
    assert.ok(textOf(html).includes(MAP_ERROR_TEXT));
    assert.equal((html.match(/data-testid="map-line"/g) || []).length, 3, 'the last good lines stay on screen');
    assert.ok(html.indexOf('map-error-warning') < html.indexOf('data-testid="map-line"'), 'warning is above the lines');
    assert.ok(textOf(html).includes('Handles a.') && textOf(html).includes('Source code.'));
  });

  it('test_1_1_the_warning_is_shown_once', async () => {
    const html = await renderMap(ok({ map_status: 'error', lines: LINES, updates: [] }));
    assert.equal((html.match(/data-testid="map-error-warning"/g) || []).length, 1);
  });

  for (const status of ['ready', 'building', 'none']) {
    it(`test_1_1_no_warning_when_the_status_is_${status}`, async () => {
      const html = await renderMap(ok({ map_status: status, lines: LINES, updates: [] }));
      assert.ok(!html.includes('map-error-warning'));
      assert.ok(!textOf(html).includes(MAP_ERROR_TEXT));
      assert.equal((html.match(/data-testid="map-line"/g) || []).length, 3);
    });
  }

  it('test_1_1_error_without_lines_has_no_warning_with_lines_and_no_lines', async () => {
    const html = await renderMap(ok({ map_status: 'error', lines: [], updates: [] }));
    assert.ok(!html.includes('map-error-warning'), 'nothing to keep: no "showing the last good version"');
    assert.ok(!textOf(html).includes('Showing the last good version'));
    assert.ok(!html.includes('data-testid="map-line"'));
    assert.ok(textOf(html).includes('Repo map failed'), 'the existing error state stays');
  });

  it('test_1_1_the_lines_are_plain_text_even_in_error', async () => {
    const hostile = '<img src=x onerror=alert(1)> [link](http://evil.example)';
    const html = await renderMap(
      ok({ map_status: 'error', lines: [{ ...LINES[1], line: hostile }], updates: [] }),
    );
    assert.ok(!html.includes('<img src=x'), 'a line is never rendered as HTML');
    assert.ok(textOf(html).includes('onerror=alert(1)'));
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('S6-07 K29-3: the code box of the action card has a maximum height of 15 lines', () => {
  const css = fs.readFileSync(INDEX_CSS_PATH, 'utf8');
  const rules = cssRules(css);
  const codeRules = rulesFor(rules, 'action-diff-code');

  it('test_1_3_the_variable_is_15', () => {
    assert.ok(/--action-diff-max-lines:\s*15\s*;/.test(stripCssComments(css)), '--action-diff-max-lines: 15');
  });

  it('test_1_3_code_panes_have_a_max_height_from_the_variable', () => {
    const withMax = codeRules.filter((r) => /max-height:\s*[^;]*var\(--action-diff-max-lines\)/.test(r.body));
    assert.ok(withMax.length >= 1, '.action-diff-code: max-height uses var(--action-diff-max-lines)');
    assert.ok(/max-height:\s*calc\(/.test(withMax[0].body), 'max-height is a calc(lines * line-height)');
  });

  it('test_1_3_code_panes_scroll_by_themselves', () => {
    const body = codeRules.map((r) => r.body).join('\n');
    const both = /overflow:\s*auto/.test(body) || (/overflow-y:\s*auto/.test(body) && /overflow-x:\s*auto/.test(body));
    assert.ok(both, '.action-diff-code: overflow auto (both directions)');
  });

  it('test_1_3_no_media_rule_removes_the_limit', () => {
    for (const r of codeRules) {
      assert.ok(!/max-height:\s*none/.test(r.body), 'no max-height: none on the code panes');
    }
  });

  it('test_1_3_nothing_else_of_the_card_scrolls', () => {
    for (const cls of ['action-diff', 'action-diff-grid', 'action-diff-pane', 'action-card']) {
      for (const r of rulesFor(rules, cls)) {
        assert.ok(!/overflow(-y)?:\s*(auto|scroll)/.test(r.body), `.${cls} must not scroll (${r.selector})`);
        assert.ok(!/max-height/.test(r.body), `.${cls} has no max-height (${r.selector})`);
      }
    }
  });

  it('test_1_3_only_theme_variables_no_raw_colors_in_the_diff_rules', () => {
    const diffRules = rules.filter((r) => /action-diff/.test(r.selector));
    assert.ok(diffRules.length > 0);
    for (const r of diffRules) {
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(r.body), `raw hex in ${r.selector}`);
      assert.ok(!/\b(rgb|rgba|hsl|hsla)\(/i.test(r.body), `raw color function in ${r.selector}`);
    }
  });

  for (const variant of ['chat', 'assistant']) {
    it(`test_1_3_a_40_line_diff_is_fully_in_the_page_in_the_${variant}_variant`, async () => {
      const { ActionCard } = await load('components/ActionCard.jsx');
      const oldText = Array.from({ length: 40 }, (_, i) => `old_line_${i + 1}()`).join('\n');
      const newText = Array.from({ length: 40 }, (_, i) => `new_line_${i + 1}()`).join('\n');
      const action = {
        id: '9f2c0000111122223333444455556666',
        kind: 'github_pr',
        origin: 'assistant',
        status: 'pending',
        created_at: '2026-12-08T10:00:00+00:00',
        expires_at: '2099-12-31T23:59:59+00:00',
        title: 'Open this pull request?',
        fields: [{ label: 'Repository', value: 'acme-test/payments' }],
        diff: { path: 'src/refunds/service.py', old: oldText, new: newText },
        warnings: [],
        can_approve: true,
      };
      const html = renderToStaticMarkup(
        React.createElement(ActionCard, { action, variant, onApprove: () => {}, onCancel: () => {} }),
      );
      assert.equal((html.match(/<pre class="action-diff-code"/g) || []).length, 2, 'old and new pane');
      assert.ok(html.includes('old_line_40()') && html.includes('new_line_40()'), 'nothing is cut: the pane scrolls');
      assert.ok(html.includes('Cancel') && html.includes('Yes, open a PR'), 'buttons stay on the card');
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------
describe('S6-07 K29-4: Tab in an empty open picker list', () => {
  it('test_1_4_tab_on_an_empty_open_list_closes_and_leaves_the_key_to_the_browser', async () => {
    const t = await load('targets.js');
    assert.deepEqual(t.resolveTargetPickerKey('Tab', { open: true, items: [], shiftKey: false }), {
      handled: false,
      action: 'close',
    });
    assert.deepEqual(t.resolveTargetPickerKey('Tab', { open: true, items: [] }), { handled: false, action: 'close' });
  });

  it('test_1_4_tab_on_a_non_empty_list_still_selects', async () => {
    const t = await load('targets.js');
    const d = t.resolveTargetPickerKey('Tab', { open: true, items: ['payments', 'billing'], highlightedIndex: 1 });
    assert.equal(d.handled, true);
    assert.equal(d.action, 'select');
    assert.equal(d.index, 1);
    assert.equal(d.item, 'billing');
  });

  it('test_1_4_shift_tab_and_a_closed_picker_are_unchanged', async () => {
    const t = await load('targets.js');
    assert.deepEqual(t.resolveTargetPickerKey('Tab', { open: true, items: ['a'], shiftKey: true }), { handled: false });
    assert.deepEqual(t.resolveTargetPickerKey('Tab', { open: true, items: [], shiftKey: true }), { handled: false });
    assert.deepEqual(t.resolveTargetPickerKey('Tab', { open: false, items: [] }), { handled: false });
  });

  it('test_1_4_other_keys_on_an_empty_list_are_unchanged', async () => {
    const t = await load('targets.js');
    assert.deepEqual(t.resolveTargetPickerKey('Escape', { open: true, items: [] }), { handled: true, action: 'close' });
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'a']) {
      assert.deepEqual(t.resolveTargetPickerKey(key, { open: true, items: [] }), { handled: false }, key);
    }
  });

  it('test_1_4_the_chat_closes_the_empty_list_on_tab_and_does_not_swallow_the_key', async () => {
    const { harness, cleanup } = await mountChat({ folders: { payments: [] } });
    try {
      await typeAndSettle(harness, 'repo:payments /');
      assert.ok(harness.getListbox(), 'precondition: an open list with "No folders found."');
      assert.ok(harness.toHtml().includes('No folders found.'));
      const tab = harness.pressKey('Tab');
      await settle(harness);
      assert.equal(tab.defaultPrevented, false, 'the browser moves the focus on');
      assert.equal(harness.getListbox(), null, 'the picker is closed');
      assert.equal(harness.getQuestionInput().props.value, 'repo:payments /', 'the text is not changed');
    } finally {
      cleanup();
    }
  });

  it('test_1_4_the_chat_still_completes_on_tab_when_there_are_matches', async () => {
    const { harness, cleanup } = await mountChat();
    try {
      await typeAndSettle(harness, 'repo:p');
      const tab = harness.pressKey('Tab');
      await typeAndSettle(harness, 'repo:p');
      assert.equal(tab.defaultPrevented, true);
    } finally {
      cleanup();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('S6-07 K29-5: folder ranking', () => {
  it('test_1_5_the_two_examples_of_the_interface', async () => {
    const t = await load('targets.js');
    assert.deepEqual(t.filterFolders(['src/', 'src/refunds/'], 'r'), ['src/refunds/', 'src/']);
    assert.deepEqual(t.filterFolders(['src/', 'src/refunds/'], 's'), ['src/', 'src/refunds/']);
  });

  it('test_1_5_last_folder_name_first_then_path_prefix_each_in_the_given_order', async () => {
    const t = await load('targets.js');
    const items = ['lib/srcutil/', 'src/', 'src/refunds/', 'tests/src/', 'docs/'];
    assert.deepEqual(t.filterFolders(items, 'src'), ['lib/srcutil/', 'src/', 'tests/src/', 'src/refunds/']);
  });

  it('test_1_5_the_three_groups_in_order', async () => {
    const t = await load('targets.js');
    const items = ['x/cab/', 'ab/z/', 'x/ab/', 'q/xabx/y/'];
    // x/ab/: last name starts with "ab"; ab/z/: path starts with "ab"; the other two only contain it.
    assert.deepEqual(t.filterFolders(items, 'ab'), ['x/ab/', 'ab/z/', 'x/cab/', 'q/xabx/y/']);
  });

  it('test_1_5_each_item_is_in_one_group_only', async () => {
    const t = await load('targets.js');
    const items = ['src/', 'src/refunds/', 'a/src/', 'src/src/', 'docs/'];
    const out = t.filterFolders(items, 'src');
    assert.equal(new Set(out).size, out.length, 'no repeats');
    assert.deepEqual([...out].sort(), ['a/src/', 'src/', 'src/refunds/', 'src/src/']);
    assert.deepEqual(out, ['src/', 'a/src/', 'src/src/', 'src/refunds/']);
  });

  it('test_1_5_given_order_is_kept_inside_a_group', async () => {
    const t = await load('targets.js');
    assert.deepEqual(t.filterFolders(['b/refunds/', 'a/refunds/', 'refunds/'], 'ref'), [
      'b/refunds/',
      'a/refunds/',
      'refunds/',
    ]);
    assert.deepEqual(t.filterFolders(['z/', 'a/', 'm/'], ''), ['z/', 'a/', 'm/']);
  });

  it('test_1_5_case_is_ignored_empty_query_is_unchanged_no_match_is_empty', async () => {
    const t = await load('targets.js');
    const items = ['docs/', 'lib/srcutil/', 'src/', 'src/refunds/', 'tests/src/'];
    assert.deepEqual(t.filterFolders(items, 'SRC'), t.filterFolders(items, 'src'));
    assert.deepEqual(t.filterFolders(items, 'Refunds'), ['src/refunds/']);
    assert.deepEqual(t.filterFolders(items, ''), items);
    assert.deepEqual(t.filterFolders(items, '   '), items);
    assert.deepEqual(t.filterFolders(items, 'nothing'), []);
  });

  it('test_1_5_a_query_with_a_slash_matches_the_path', async () => {
    const t = await load('targets.js');
    assert.deepEqual(t.filterFolders(['src/refunds/', 'src/', 'docs/refunds/'], 'src/r'), ['src/refunds/']);
  });

  it('test_1_5_the_chat_list_uses_the_new_order', async () => {
    const { harness, cleanup } = await mountChat({ folders: { payments: ['src/', 'src/refunds/', 'docs/'] } });
    try {
      await typeAndSettle(harness, 'repo:payments /r');
      const ids = harness.getOptions().map((o) => o.props['data-testid']);
      assert.deepEqual(ids, ['folder-option-src/refunds/', 'folder-option-src/']);
    } finally {
      cleanup();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('S6-07 card item 1: empty, loading and error texts', () => {
  const mapMod = () => load('pages/security/RepoMap.jsx');
  const reposMod = () => load('pages/security/Repositories.jsx');

  it('test_2_every_new_text_is_an_exported_constant', async () => {
    const mods = await Promise.all(
      [
        'pages/security/RepoMap.jsx',
        'pages/security/Repositories.jsx',
        'pages/security/shared.jsx',
        'components/Assistant.jsx',
        'components/ErrorBox.jsx',
        'components/EmptyState.jsx',
        'assistant.js',
      ].map(load),
    );
    const exported = new Set();
    for (const mod of mods) for (const v of Object.values(mod)) if (typeof v === 'string') exported.add(v);
    for (const text of [NO_MAP_TEXT, LOADING_TEXT, LOAD_ERROR_TEXT, MAP_ERROR_TEXT]) {
      assert.ok(exported.has(text), `no module exports the text "${text}" as a constant`);
    }
  });

  it('test_2_repositories_empty_text_keeps_its_first_sentence', async () => {
    const { ReposTab } = await reposMod();
    const html = renderToStaticMarkup(React.createElement(ReposTab, { repos: ok({ configured: true, repos: [] }) }));
    assert.ok(textOf(html).includes('No repositories yet.'));
  });

  it('test_2_repo_map_with_no_lines_says_no_map_yet', async () => {
    const { RepoMapView } = await mapMod();
    for (const status of ['none', 'ready', 'error']) {
      const html = renderToStaticMarkup(
        React.createElement(RepoMapView, { repo: REPO, map: ok({ map_status: status, lines: [], updates: [] }) }),
      );
      assert.ok(textOf(html).includes(NO_MAP_TEXT), `status ${status}`);
      assert.ok(!textOf(html).includes('No repo map yet.'), 'the old sentence is gone');
    }
  });

  it('test_2_the_building_text_stays_while_the_map_is_being_written', async () => {
    const { RepoMapView } = await mapMod();
    const html = renderToStaticMarkup(
      React.createElement(RepoMapView, { repo: REPO, map: ok({ map_status: 'building', lines: [], updates: [] }) }),
    );
    assert.ok(textOf(html).includes('Writing the repo map…'));
    assert.ok(!textOf(html).includes(NO_MAP_TEXT));
  });

  it('test_2_loading_state_says_loading_on_the_map_and_the_repositories', async () => {
    const { RepoMapView } = await mapMod();
    const { ReposTab } = await reposMod();
    for (const status of ['loading', 'idle']) {
      const map = renderToStaticMarkup(React.createElement(RepoMapView, { repo: REPO, map: { status } }));
      const repos = renderToStaticMarkup(React.createElement(ReposTab, { repos: { status } }));
      assert.ok(map.includes(LOADING_TEXT), `map ${status}`);
      assert.ok(repos.includes(LOADING_TEXT), `repositories ${status}`);
      assert.ok(!map.includes(LOAD_ERROR_TEXT) && !repos.includes(LOAD_ERROR_TEXT));
    }
  });

  it('test_2_load_error_on_the_map_has_the_text_and_a_try_again_button', async () => {
    const { RepoMapView } = await mapMod();
    const html = renderToStaticMarkup(
      React.createElement(RepoMapView, {
        repo: REPO,
        map: { status: 'error', data: null, error: { code: 'ZZ_TEST_CODE_77', message: '' } },
        ...ALL_RETRY_PROPS,
      }),
    );
    const visible = textOf(html);
    assert.ok(visible.includes(LOAD_ERROR_TEXT));
    assert.ok(/data-testid="[\w-]*map[\w-]*-retry"/.test(html), 'a retry button with data-testid="<screen>-retry"');
    const button = /<button[^>]*data-testid="[\w-]*-retry"[^>]*>([\s\S]*?)<\/button>/.exec(html);
    assert.ok(button && textOf(button[1]).includes('Try again'), 'the button says Try again');
    assert.ok(!visible.includes('ZZ_TEST_CODE_77') && !visible.includes('SERVER_ERROR'), 'no error code for the user');
    assert.ok(!/stack|traceback|at \w+\.(js|jsx|py):\d+/i.test(visible), 'no stack for the user');
  });

  it('test_2_load_error_on_the_repositories_has_the_text_and_a_try_again_button', async () => {
    const { ReposTab } = await reposMod();
    const html = renderToStaticMarkup(
      React.createElement(ReposTab, {
        repos: { status: 'error', data: null, error: { code: 'ZZ_TEST_CODE_77', message: '' } },
        ...ALL_RETRY_PROPS,
      }),
    );
    const visible = textOf(html);
    assert.ok(visible.includes(LOAD_ERROR_TEXT));
    assert.ok(/data-testid="repo[\w-]*-retry"/.test(html), 'a retry button with data-testid="<screen>-retry"');
    const button = /<button[^>]*data-testid="[\w-]*-retry"[^>]*>([\s\S]*?)<\/button>/.exec(html);
    assert.ok(button && textOf(button[1]).includes('Try again'));
    assert.ok(!visible.includes('ZZ_TEST_CODE_77') && !visible.includes('SERVER_ERROR'));
  });

  it('test_2_the_robot_panel_keeps_its_empty_text', async () => {
    const a = await mountAssistant({ feeds: [makeFeed()] });
    await a.open();
    assert.ok(a.text().includes('Nothing new.'), a.text());
  });

  it('test_2_light_and_dark_only_theme_variables_in_the_github_screens', () => {
    for (const file of ['pages/security/Repositories.jsx', 'pages/security/RepoMap.jsx', 'components/Assistant.jsx']) {
      const source = fs.readFileSync(path.join(SRC_DIR, file), 'utf8');
      assert.ok(!/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?![\w-])/.test(source.replace(/&#\d+;/g, '')), `raw hex in ${file}`);
    }
    const rules = cssRules(fs.readFileSync(INDEX_CSS_PATH, 'utf8'));
    for (const cls of ['map-line', 'map-list', 'map-edit', 'repo-open-map', 'map-error-warning', 'repo-row']) {
      for (const r of rulesFor(rules, cls)) {
        assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(r.body), `raw hex in ${r.selector}`);
      }
    }
  });

  it('test_2_phone_long_paths_wrap_in_the_map_and_the_repository_list', () => {
    const rules = cssRules(fs.readFileSync(INDEX_CSS_PATH, 'utf8'));
    const wraps = (r) => /overflow-wrap:\s*(anywhere|break-word)|word-break:\s*(break-all|break-word)/.test(r.body);
    for (const cls of ['map-line-path', 'map-line-text', 'repo-open-map']) {
      assert.ok(rulesFor(rules, cls).some(wraps), `.${cls} must let a long path wrap`);
    }
    const rowRules = [...rulesFor(rules, 'repo-row'), ...rulesFor(rules, 'repo-row-main')];
    const contained = (r) =>
      /flex-wrap:\s*wrap|min-width:\s*0|overflow-wrap|word-break|overflow-x:\s*(auto|hidden)/.test(r.body);
    assert.ok(rowRules.some(contained), 'a repository row cannot push the page wider than the phone');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('S6-07 card item 2: readable names in the Activity log', () => {
  it('test_3_step_names', async () => {
    const e = await load('explain.js');
    assert.equal(e.stepLabel('github_sync'), 'GitHub sync');
    assert.equal(e.stepLabel('repo_map'), 'Repo map');
    assert.equal(e.stepLabel('assistant'), 'Assistant');
    assert.equal(e.stepLabel('action'), 'Action');
    assert.equal(e.stepLabel('slack_sync'), 'Slack sync');
    assert.equal(e.stepLabel('some_unknown_step'), 'some_unknown_step', 'unknown step: the name itself');
  });

  it('test_3_step_details_are_sentences_not_the_raw_name', async () => {
    const e = await load('explain.js');
    for (const step of ['github_sync', 'repo_map', 'assistant']) {
      const detail = e.stepDetail(step);
      assert.ok(typeof detail === 'string' && detail.length >= 20, `${step} has a detail`);
      assert.ok(detail.endsWith('.'), `${step} detail ends with a period`);
      assert.notEqual(detail, step);
      assert.ok(!detail.includes('_'), `${step}: no snake_case in the text for people`);
      assert.notEqual(e.stepFriendly(step), step, `${step} has a friendly name`);
    }
  });

  const CODES = [
    'DAILY_LIMIT',
    'SAME_FILE_RECENT',
    'AI_ERROR',
    'BAD_AI_OUTPUT',
    'PATCH_NOT_APPLICABLE',
    'RISKY_CHANGE',
    'NO_GITHUB_ACCOUNT',
    'REPO_NOT_ALLOWED',
    'NO_WRITE_PERMISSION',
    'FILE_CHANGED',
    // also written to the audit log by the S6-02/S6-03 code (sync.py SOME_REPOS_FAILED, repo_map/admin.py)
    'SOME_REPOS_FAILED',
    'MAP_LINE_REFUSED',
  ];

  for (const code of CODES) {
    it(`test_3_reason_${code}_has_a_readable_text`, async () => {
      const e = await load('explain.js');
      assert.equal(e.isUnknownReasonCode(code), false, `${code} must be a known reason`);
      const info = e.explainReason(code, 'stopped');
      assert.equal(info.code, code);
      assert.ok(info.short && info.short !== code && info.short !== 'Unknown code', `short text of ${code}`);
      assert.ok(!/^[A-Z0-9_]+$/.test(info.short), `short text of ${code} is not code-like`);
      assert.ok(info.short.length <= 60, 'short stays short');
      assert.ok(info.detail && info.detail !== code && info.detail.length >= 20, `detail of ${code}`);
      assert.ok(info.detail.endsWith('.'), 'detail ends with a period');
    });
  }

  it('test_3_the_texts_of_the_codes_are_different_from_each_other', async () => {
    const e = await load('explain.js');
    const shorts = CODES.map((c) => e.explainReason(c, 'stopped').short);
    assert.equal(new Set(shorts).size, shorts.length);
  });

  it('test_3_an_unknown_code_still_shows_the_code_itself', async () => {
    const e = await load('explain.js');
    assert.equal(e.isUnknownReasonCode('ZZ_NOT_A_CODE_9'), true);
    const info = e.explainReason('ZZ_NOT_A_CODE_9', 'stopped');
    assert.equal(info.code, 'ZZ_NOT_A_CODE_9');
    assert.ok(info.detail.includes('ZZ_NOT_A_CODE_9'));
    assert.equal(e.explainReason(null, 'ok'), null);
  });

  it('test_3_existing_reasons_are_unchanged', async () => {
    const e = await load('explain.js');
    assert.equal(e.explainReason('NO_JIRA_ACCOUNT', 'stopped').short.length > 0, true);
    assert.equal(e.explainReason('TARGET_ERROR', 'error').code, 'TARGET_ERROR');
  });

  it('test_3_github_pr_actions_are_called_pull_request', async () => {
    const a = await load('actions.js');
    assert.equal(a.formatActionKindLabel('github_pr'), 'Pull request');
    assert.equal(a.formatActionKindLabel('jira_task'), 'Jira task');
    assert.equal(a.formatActionKindLabel('slack_dm'), 'Slack DM');
    assert.equal(a.formatActionKindLabel('slack_post'), 'Slack channel post');
    assert.equal(a.formatActionKindLabel('weird_kind'), 'weird_kind');
  });

  it('test_3_the_actions_table_shows_pull_request_for_a_github_pr_row', async () => {
    const { ActionsTab } = await load('pages/security/Actions.jsx');
    const row = {
      id: 'a1b20000111122223333444455557777',
      created_at: '2026-12-08T10:00:00+00:00',
      kind: 'github_pr',
      origin: 'assistant',
      requested_by: 'ali',
      approver: 'ali',
      status: 'executed',
      decided_at: '2026-12-08T10:01:00+00:00',
      result_ref: null,
      error_code: null,
    };
    const html = renderToStaticMarkup(React.createElement(ActionsTab, { actions: ok([row]) }));
    assert.ok(textOf(html).includes('Pull request'));
    assert.ok(!textOf(html).includes('GitHub PR'));
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('S6-07 card item 3: the browser scenario script', () => {
  const scriptPath = path.join(WEB_DIR, 'e2e', 's6_07_github_flow.py');
  const readmePath = path.join(WEB_DIR, 'e2e', 'README.md');
  const read = () => fs.readFileSync(scriptPath, 'utf8');

  it('test_4_script_and_readme_exist', () => {
    assert.ok(fs.existsSync(scriptPath), 'web/e2e/s6_07_github_flow.py');
    assert.ok(fs.existsSync(readmePath), 'web/e2e/README.md');
    const readme = fs.readFileSync(readmePath, 'utf8');
    assert.ok(readme.includes('s6_07_github_flow.py') && readme.includes('--base-url'));
    assert.ok(readme.split('\n').filter((l) => l.trim()).length <= 15, 'the README is short');
  });

  it('test_4_script_is_valid_python', () => {
    assert.ok(fs.existsSync(scriptPath));
    const result = spawnSync(
      'python3',
      ['-I', '-c', 'import sys; compile(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1], "exec")', scriptPath],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
  });

  it('test_4_script_has_the_steps_of_the_scenario', () => {
    const src = read();
    assert.ok(/playwright/i.test(src), 'Python Playwright');
    assert.ok(src.includes('--base-url'), 'the --base-url option');
    assert.ok(/page\.route\(/.test(src), 'every /api call is answered by a page.route mock');
    assert.ok(src.includes('/api/admin/repos'), 'step: admin adds a repo');
    assert.ok(/\/add\b/.test(src), 'step: POST .../add');
    assert.ok(src.includes('/map'), 'step: map ready');
    assert.ok(src.includes('repo:payments'), 'step: a repo:payments question');
    assert.ok(src.includes('/api/ask'), 'step: the mocked answer');
    assert.ok(src.includes('/api/assistant/feed'), 'step: the robot shows a suggestion');
    assert.ok(src.includes('src/refunds/service.py'), 'the invented file');
    assert.ok(src.includes('Cancel'), 'step: Cancel');
    assert.ok(/sys\.exit\(|raise SystemExit/.test(src), 'exit code');
    assert.ok(/exit\(\s*1\s*\)|SystemExit\(\s*1\s*\)|return 1\b/.test(src), 'exit code 1 on a failed step');
  });

  it('test_4_script_never_reads_demo_data_or_the_environment_files', () => {
    const src = read();
    assert.ok(!/demo[-_ ]?data/i.test(src), 'nothing from demo-data');
    assert.ok(!/\.env\b/.test(src), 'no .env');
    assert.ok(!/showcase/i.test(src) || !/open\(/.test(src.replace(/open\(\s*(?:sys|__file__)/g, '')));
  });

  it('test_4_script_has_no_secret_looking_strings', () => {
    const files = [read(), fs.readFileSync(readmePath, 'utf8')];
    const patterns = [
      /xox[abprs]-/,
      /ATATT/,
      /AIza/,
      /ghp_/,
      /gho_/,
      /github_pat_/,
      /-----BEGIN/,
      /AKIA[0-9A-Z]{12,}/,
      /sk-[A-Za-z0-9]{20,}/,
      /Bearer\s+[A-Za-z0-9._-]{20,}/,
      /[A-Za-z0-9+/]{40,}={0,2}/,
      /\b[0-9a-f]{40,}\b/,
    ];
    for (const text of files) {
      for (const re of patterns) assert.ok(!re.test(text), `secret-looking string: ${re}`);
    }
  });

  it('test_4_the_script_is_not_part_of_npm_test_and_adds_no_library', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'package.json'), 'utf8'));
    assert.equal(pkg.scripts.test, 'node --test tests/*.test.js');
    assert.ok(
      !Object.keys(pkg.dependencies || {}).some((n) => /playwright/i.test(n)),
      'no playwright in runtime dependencies',
    );
    const devPlaywright = Object.keys(pkg.devDependencies || {}).filter((n) => /playwright/i.test(n));
    assert.ok(
      devPlaywright.every((n) => n === '@playwright/test'),
      'only @playwright/test is allowed in devDependencies (S6-23)',
    );
    for (const entry of fs.existsSync(path.join(WEB_DIR, 'e2e')) ? fs.readdirSync(path.join(WEB_DIR, 'e2e')) : []) {
      assert.ok(!/\.test\.js$/.test(entry), 'nothing in web/e2e runs under node --test');
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('S6-07 S6-K30: a mention notification shows the message', () => {
  const SHORT = 'Can you look at the refund limit before lunch?';
  const withText = (text, overrides = {}) => makeNotification({ text, ...overrides });
  const render = (node) => renderToStaticMarkup(node);
  const textId = (id) => `assistant-notification-text-${id}`;
  const moreId = (id) => `assistant-notification-more-${id}`;
  const nodeText = (node) => decodeHtmlEntities(stripTags(render(node)));

  it('test_7_the_preview_limit_is_160', async () => {
    const mod = await load('assistant.js');
    assert.equal(mod.NOTIFICATION_TEXT_PREVIEW, 160);
  });

  it('test_7_a_short_text_is_shown_under_the_label_without_a_button', async () => {
    const a = await mountAssistant({ feeds: [makeFeed([withText(SHORT)])] });
    await a.open();
    const [box] = byTestId(a.harness, textId(7));
    assert.ok(box, 'data-testid="assistant-notification-text-7"');
    assert.equal(nodeText(box).trim(), SHORT);
    assert.equal(byTestId(a.harness, moreId(7)).length, 0, 'no Show more for a short text');
    const raw = render(React.createElement(React.Fragment, null, ...a.panel()));
    assert.ok(raw.indexOf('mentioned you in #dev') < raw.indexOf('assistant-notification-text-7'), 'under the label');
    assert.ok(a.text().includes('Deniz Test mentioned you in #dev'), 'the label stays the fixed template');
  });

  it('test_7_exactly_160_characters_has_no_button_161_has_one', async () => {
    const a = await mountAssistant({
      feeds: [makeFeed([withText('a'.repeat(160), { id: 7 }), withText('b'.repeat(161), { id: 9, ref: 'C1:2' })])],
    });
    await a.open();
    assert.equal(byTestId(a.harness, moreId(7)).length, 0);
    assert.equal(byTestId(a.harness, moreId(9)).length, 1);
    assert.equal(nodeText(byTestId(a.harness, moreId(9))[0]).trim(), 'Show more');
    assert.equal(byTestId(a.harness, moreId(9))[0].type, 'button');
    assert.equal(byTestId(a.harness, moreId(9))[0].props.type, 'button');
  });

  it('test_7_the_button_toggles_show_more_and_show_less_and_the_whole_text_stays_in_the_page', async () => {
    const long = `${'word '.repeat(80)}END`;
    const a = await mountAssistant({ feeds: [makeFeed([withText(long)])] });
    await a.open();
    const before = render(byTestId(a.harness, textId(7))[0]);
    assert.ok(nodeText(byTestId(a.harness, textId(7))[0]).includes('END'), 'collapsed by CSS, not cut in the DOM');
    clickWithBubbling(a.harness, byTestId(a.harness, moreId(7))[0]);
    await a.settle();
    assert.equal(nodeText(byTestId(a.harness, moreId(7))[0]).trim(), 'Show less');
    assert.notEqual(render(byTestId(a.harness, textId(7))[0]), before, 'the expanded box looks different');
    assert.ok(nodeText(byTestId(a.harness, textId(7))[0]).includes('END'));
    clickWithBubbling(a.harness, byTestId(a.harness, moreId(7))[0]);
    await a.settle();
    assert.equal(nodeText(byTestId(a.harness, moreId(7))[0]).trim(), 'Show more');
    assert.equal(render(byTestId(a.harness, textId(7))[0]), before);
  });

  it('test_7_each_notification_expands_on_its_own', async () => {
    const a = await mountAssistant({
      feeds: [makeFeed([withText('a'.repeat(300), { id: 7 }), withText('b'.repeat(300), { id: 9, ref: 'C1:2' })])],
    });
    await a.open();
    clickWithBubbling(a.harness, byTestId(a.harness, moreId(7))[0]);
    await a.settle();
    assert.equal(nodeText(byTestId(a.harness, moreId(7))[0]).trim(), 'Show less');
    assert.equal(nodeText(byTestId(a.harness, moreId(9))[0]).trim(), 'Show more');
  });

  it('test_7_clicking_the_text_or_the_button_does_not_ask_the_question_nor_close_the_panel', async () => {
    const a = await mountAssistant({ feeds: [makeFeed([withText('c'.repeat(400))])] });
    await a.open();
    clickWithBubbling(a.harness, byTestId(a.harness, textId(7))[0]);
    await a.settle();
    clickWithBubbling(a.harness, byTestId(a.harness, moreId(7))[0]);
    await a.settle();
    clickWithBubbling(a.harness, byTestId(a.harness, moreId(7))[0]);
    await a.settle();
    assert.deepEqual(a.asked, [], 'the ready question is not started');
    assert.ok(a.panel().length >= 1, 'the panel stays open');
    assert.equal(byTestId(a.harness, 'assistant-notification-7').length, 1, 'the notification stays');
  });

  it('test_7_clicking_the_label_still_asks_the_ready_question', async () => {
    const a = await mountAssistant({ feeds: [makeFeed([withText('c'.repeat(400))])] });
    await a.open();
    const label = a.harness.findAll((n) => n.type === 'button' && /assistant-item-main/.test(n.props.className || ''))[0];
    assert.ok(label, 'the label button');
    clickWithBubbling(a.harness, label);
    await a.settle();
    assert.deepEqual(a.asked, ['#dev What did Deniz Test ask me?']);
  });

  it('test_7_the_text_is_plain_text_html_is_escaped_and_no_link_is_made', async () => {
    const evil = '<img src=x onerror=alert(1)> <b>bold</b> https://evil.example/path';
    const a = await mountAssistant({ feeds: [makeFeed([withText(evil)])] });
    await a.open();
    const raw = render(React.createElement(React.Fragment, null, ...a.panel()));
    assert.ok(!raw.includes('<img'), 'no <img> element');
    assert.ok(!raw.includes('<b>bold'), 'no <b> element');
    assert.ok(raw.includes('&lt;img'), 'escaped');
    assert.ok(nodeText(byTestId(a.harness, textId(7))[0]).includes(evil), 'the whole text is shown as text');
    assert.equal(a.harness.findAll((n) => n.type === 'a').length, 0);
    assert.ok(!/<a[\s>]/.test(raw));
    assert.ok(!/dangerouslySetInnerHTML/.test(fs.readFileSync(path.join(SRC_DIR, 'components', 'Assistant.jsx'), 'utf8')));
  });

  it('test_7_null_missing_or_empty_text_shows_no_text_box_and_no_button', async () => {
    const a = await mountAssistant({
      feeds: [
        makeFeed([
          makeTask({ id: 8, text: null }),
          makeNotification({ id: 7 }),
          makeNotification({ id: 9, ref: 'C1:2', text: '' }),
          makeNotification({ id: 10, ref: 'C1:3', text: '   ' }),
        ]),
      ],
    });
    await a.open();
    for (const id of [7, 8, 9, 10]) {
      assert.equal(byTestId(a.harness, textId(id)).length, 0, `no text box for ${id}`);
      assert.equal(byTestId(a.harness, moreId(id)).length, 0, `no button for ${id}`);
    }
    assert.equal(byTestId(a.harness, 'assistant-notification-8').length, 1, 'the task still shows its label');
  });

  it('test_7_a_non_string_text_is_ignored_safely', async () => {
    const a = await mountAssistant({
      feeds: [makeFeed([makeNotification({ id: 7, text: { x: 1 } }), makeNotification({ id: 9, ref: 'C1:2', text: 42 })])],
    });
    await a.open();
    assert.equal(byTestId(a.harness, textId(7)).length, 0);
    assert.equal(byTestId(a.harness, textId(9)).length, 0);
  });

  it('test_7_the_dismiss_button_still_works_next_to_the_text', async () => {
    const a = await mountAssistant({ feeds: [makeFeed([withText(SHORT)]), makeFeed([])] });
    await a.open();
    const x = a.harness.findAll((n) => n.type === 'button' && n.props['data-testid'] === 'assistant-dismiss-7')[0];
    clickWithBubbling(a.harness, x);
    await a.settle();
    assert.equal(byTestId(a.harness, 'assistant-notification-7').length, 0);
    assert.deepEqual(a.asked, []);
  });

  it('test_7_css_clamps_to_3_lines_and_has_only_theme_colors', () => {
    const css = stripCssComments(fs.readFileSync(INDEX_CSS_PATH, 'utf8'));
    const rules = cssRules(css);
    const clamp = rules.filter((r) => /line-clamp:\s*3\b/.test(r.body));
    assert.ok(clamp.length >= 1 && clamp.some((r) => /assistant|notification/.test(r.selector)), '3-line clamp rule');
    for (const r of rules.filter((x) => /assistant|notification/.test(x.selector))) {
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(r.body), `raw hex in ${r.selector}`);
    }
  });
});
