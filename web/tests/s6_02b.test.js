// S6-02b: target picker sources `repo:` (repositories) and `/` (folders of the repo written just before).
// Test writer file (acceptance K1-K8, see S6-02b-TEKNIK-ARAYUZ.md). Screen only: no server, no real network.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';


const SAMPLE_USER = {
  username: 'ali',
  name: 'Ali Kaya',
  role: 'user',
  slack_linked: true,
  jira_linked: true,
};

const NEW_HINT =
  'Pick a Slack channel with #, a Jira project with @, a repository with repo: or a person with +.';
const NEW_PLACEHOLDER = 'Type your question… (e.g. #dev, @DEV or repo:payments)';
const REPOS_EMPTY = 'No repositories you can ask about. Use Connect GitHub on your profile first.';

const moduleCache = new Map();

async function loadSrcModule(relFromSrc) {
  if (!moduleCache.has(relFromSrc)) {
    const loaded = await runnerImport(`./src/${relFromSrc}`);
    moduleCache.set(relFromSrc, loaded.module);
  }
  return moduleCache.get(relFromSrc);
}

function decodeHtmlEntities(html) {
  return html
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

async function flushAsync(ticks = 8) {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

/**
 * Lightweight Node VDOM + React 19 hook harness for testing `<Chat />`
 * keyboard, cursor, fetch, and touch/mouse picker interactions without jsdom.
 */
function createComponentHarness(Component, initialProps = {}) {
  const internals =
    React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  assert.ok(internals, 'React 19 client internals must be available');

  let currentProps = initialProps;
  const instances = new Map();
  let pendingEffects = [];
  let tree = null;

  const inputDom = {
    value: '',
    selectionStart: 0,
    selectionEnd: 0,
    focused: false,
    selectionCalls: [],
    focus() {
      this.focused = true;
    },
    blur() {
      this.focused = false;
    },
    setSelectionRange(start, end = start) {
      this.selectionStart = start;
      this.selectionEnd = end;
      this.selectionCalls.push([start, end]);
    },
  };

  function attachRef(refProp, target) {
    if (!refProp) return;
    if (typeof refProp === 'function') {
      refProp(target);
    } else if (typeof refProp === 'object') {
      refProp.current = target;
    }
  }

  function createDispatcher(record) {
    let hookIdx = 0;

    const stateHook = (initial) => {
      const i = hookIdx;
      hookIdx += 1;
      if (record.hooks.length <= i) {
        record.hooks.push(typeof initial === 'function' ? initial() : initial);
      }
      const setter = (next) => {
        const prevVal = record.hooks[i];
        record.hooks[i] = typeof next === 'function' ? next(prevVal) : next;
      };
      return [record.hooks[i], setter];
    };

    const reducerHook = (reducer, initArg, init) => {
      const i = hookIdx;
      hookIdx += 1;
      if (record.hooks.length <= i) {
        record.hooks.push(typeof init === 'function' ? init(initArg) : initArg);
      }
      const dispatch = (action) => {
        record.hooks[i] = reducer(record.hooks[i], action);
      };
      return [record.hooks[i], dispatch];
    };

    const refHook = (initial) => {
      const i = hookIdx;
      hookIdx += 1;
      if (record.hooks.length <= i) {
        record.hooks.push({ current: initial });
      }
      return record.hooks[i];
    };

    const memoHook = (factory, deps) => {
      const i = hookIdx;
      hookIdx += 1;
      const prev = record.hooks[i];
      const changed =
        !prev ||
        !deps ||
        !prev.deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, k) => !Object.is(d, prev.deps[k]));
      if (changed) {
        record.hooks[i] = { value: factory(), deps };
      }
      return record.hooks[i].value;
    };

    const callbackHook = (fn, deps) => memoHook(() => fn, deps);

    const effectHook = (effectFn, deps) => {
      const i = hookIdx;
      hookIdx += 1;
      const prev = record.effects[i];
      const changed =
        !prev ||
        !deps ||
        !prev.deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, k) => !Object.is(d, prev.deps[k]));
      if (changed) {
        record.effects[i] = { deps, cleanup: prev?.cleanup };
        pendingEffects.push(() => {
          if (prev && typeof prev.cleanup === 'function') {
            prev.cleanup();
          }
          const cleanup = effectFn();
          record.effects[i] = { deps, cleanup };
        });
      }
    };

    const contextHook = (ctx) => ctx?._currentValue;

    const idHook = () => {
      const i = hookIdx;
      hookIdx += 1;
      if (record.hooks.length <= i) {
        record.hooks.push(`:h${i}:`);
      }
      return record.hooks[i];
    };

    const transitionHook = () => [false, (cb) => cb()];

    const syncStoreHook = (_subscribe, getSnapshot, getServerSnapshot) =>
      typeof getSnapshot === 'function'
        ? getSnapshot()
        : typeof getServerSnapshot === 'function'
          ? getServerSnapshot()
          : undefined;

    return {
      ['use' + 'State']: stateHook,
      ['use' + 'Reducer']: reducerHook,
      ['use' + 'Ref']: refHook,
      ['use' + 'Memo']: memoHook,
      ['use' + 'Callback']: callbackHook,
      ['use' + 'Effect']: effectHook,
      ['use' + 'LayoutEffect']: effectHook,
      ['use' + 'InsertionEffect']: effectHook,
      ['use' + 'Context']: contextHook,
      ['use' + 'Id']: idHook,
      ['use' + 'Transition']: transitionHook,
      ['use' + 'DeferredValue']: (val) => val,
      ['use' + 'SyncExternalStore']: syncStoreHook,
      ['use' + 'ImperativeHandle']: (ref, create) => attachRef(ref, create()),
      ['use' + 'DebugValue']: () => {},
    };
  }

  function renderVNode(node, treePath, activeKeys) {
    if (
      node === null ||
      node === undefined ||
      typeof node === 'boolean' ||
      typeof node === 'string' ||
      typeof node === 'number'
    ) {
      return node;
    }

    if (Array.isArray(node)) {
      return node.map((child, idx) => renderVNode(child, `${treePath}[${idx}]`, activeKeys));
    }

    if (typeof node !== 'object') {
      return node;
    }

    const { type, props } = node;

    if (type === React.Fragment) {
      return renderVNode(props?.children, `${treePath}.frag`, activeKeys);
    }

    if (type && typeof type === 'object') {
      // React.memo
      if (type.type) {
        return renderVNode({ ...node, type: type.type }, treePath, activeKeys);
      }
      // React.forwardRef
      if (typeof type.render === 'function') {
        const compName = type.displayName || type.render.name || 'ForwardRef';
        const key = `${treePath}:${compName}:${node.key ?? ''}`;
        activeKeys.add(key);
        let record = instances.get(key);
        if (!record) {
          record = { hooks: [], effects: [] };
          instances.set(key, record);
        }
        const prevH = internals.H;
        internals.H = createDispatcher(record);
        let out;
        try {
          const cleanProps = { ...(props || {}) };
          const refProp = cleanProps.ref;
          delete cleanProps.ref;
          out = type.render(cleanProps, refProp);
        } finally {
          internals.H = prevH;
        }
        return renderVNode(out, key, activeKeys);
      }
    }

    if (typeof type === 'function') {
      const compName = type.displayName || type.name || 'Component';
      const key = `${treePath}:${compName}:${node.key ?? ''}`;
      activeKeys.add(key);
      let record = instances.get(key);
      if (!record) {
        record = { hooks: [], effects: [] };
        instances.set(key, record);
      }
      const prevH = internals.H;
      internals.H = createDispatcher(record);
      let out;
      try {
        out = type(props || {});
      } finally {
        internals.H = prevH;
      }
      return renderVNode(out, key, activeKeys);
    }

    if (typeof type === 'string') {
      if (type === 'input' && props?.['aria-label'] === 'Your question') {
        if (typeof props.value === 'string') {
          inputDom.value = props.value;
        }
        attachRef(props.ref, inputDom);
      } else if (props?.ref) {
        attachRef(props.ref, {});
      }

      if (props && props.children !== undefined) {
        const nextChildren = renderVNode(props.children, `${treePath}.${type}`, activeKeys);
        const childArgs = Array.isArray(nextChildren) ? nextChildren : [nextChildren];
        return React.cloneElement(node, undefined, ...childArgs);
      }
    }

    return node;
  }

  function rerender(nextProps) {
    if (nextProps !== undefined) {
      currentProps = nextProps;
    }
    let guard = 0;
    do {
      const activeKeys = new Set();
      tree = renderVNode(React.createElement(Component, currentProps), 'root', activeKeys);
      for (const [key, record] of instances.entries()) {
        if (!activeKeys.has(key)) {
          for (const eff of record.effects) {
            if (eff && typeof eff.cleanup === 'function') eff.cleanup();
          }
          instances.delete(key);
        }
      }
      if (pendingEffects.length === 0) break;
      const batch = pendingEffects;
      pendingEffects = [];
      for (const run of batch) run();
      guard += 1;
    } while (pendingEffects.length > 0 && guard < 10);
    return tree;
  }

  function walkVNode(node, predicate, acc) {
    if (!node || typeof node !== 'object') return acc;
    if (Array.isArray(node)) {
      for (const item of node) walkVNode(item, predicate, acc);
      return acc;
    }
    if (predicate(node)) acc.push(node);
    if (node.props && node.props.children !== undefined) {
      walkVNode(node.props.children, predicate, acc);
    }
    return acc;
  }

  function findAll(predicate, ...rest) {
    const rootNode = rest.length > 0 ? rest[0] : tree;
    return walkVNode(rootNode, predicate, []);
  }

  function getQuestionInput() {
    const matches = findAll(
      (n) => n.type === 'input' && n.props?.['aria-label'] === 'Your question',
    );
    assert.equal(matches.length, 1, 'Expected Chat to render the question <input>');
    return matches[0];
  }

  function getListbox() {
    const matches = findAll((n) => n.props?.role === 'listbox');
    return matches[0] || null;
  }

  function getOptions() {
    return findAll((n) => n.props?.role === 'option');
  }

  function typeQuestion(value, cursorIndex = value.length) {
    const input = getQuestionInput();
    inputDom.value = value;
    inputDom.selectionStart = cursorIndex;
    inputDom.selectionEnd = cursorIndex;
    input.props.onChange({
      target: inputDom,
      currentTarget: inputDom,
      preventDefault() {},
    });
    rerender();
  }

  function pressKey(key, extra = {}) {
    const input = getQuestionInput();
    let defaultPrevented = false;
    const event = {
      key,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      ...extra,
      target: inputDom,
      currentTarget: inputDom,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {},
    };
    input.props.onKeyDown?.(event);
    rerender();
    return { defaultPrevented };
  }

  function toHtml() {
    if (!tree) return '';
    const wrapper = Array.isArray(tree)
      ? React.createElement(React.Fragment, null, ...tree)
      : tree;
    return decodeHtmlEntities(renderToStaticMarkup(wrapper));
  }

  function unmount() {
    for (const record of instances.values()) {
      for (const eff of record.effects) {
        if (eff && typeof eff.cleanup === 'function') eff.cleanup();
      }
    }
    instances.clear();
  }

  return {
    inputDom,
    rerender,
    findAll,
    getQuestionInput,
    getListbox,
    getOptions,
    typeQuestion,
    pressKey,
    toHtml,
    unmount,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Fetch stub for the three existing sources plus the two GitHub endpoints (counts every request).
// ---------------------------------------------------------------------------------------------------------
function createRepoFetch({
  repos = ['payments', 'billing', 'api-payments'],
  repoStatus = 200,
  folders = {
    payments: ['src/', 'src/refunds/', 'docs/'],
    billing: ['api/', 'api/v1/'],
  },
  folderStatus = {},
  gates = {},
} = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(String(url), 'http://localhost:8000');
    calls.push({ url: String(url), pathname: parsed.pathname, options });
    const reply = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    });
    if (parsed.pathname === '/api/channels') return reply(200, { channels: [{ name: 'dev' }] });
    if (parsed.pathname === '/api/jira/projects') {
      return reply(200, { projects: [{ key: 'DEV', name: 'Development' }] });
    }
    if (parsed.pathname === '/api/people/handles') return reply(200, { people: [{ username: 'ali' }] });
    if (parsed.pathname === '/api/github/repos') {
      if (repoStatus !== 200) return reply(repoStatus, { error: { code: 'X', message: 'repo list failed' } });
      return reply(200, { repos: repos.map((name) => ({ name })) });
    }
    const folderMatch = /^\/api\/github\/repos\/([^/]+)\/folders$/.exec(parsed.pathname);
    if (folderMatch) {
      const name = decodeURIComponent(folderMatch[1]);
      if (gates[name]) await gates[name].promise;
      const status = folderStatus[name] ?? 200;
      if (status !== 200) return reply(status, { error: { code: 'X', message: 'folder list failed' } });
      return reply(200, { folders: folders[name] ?? [] });
    }
    throw new Error(`Unexpected fetch request in S6-02b test: ${parsed.pathname}`);
  };
  return { fetchImpl, calls };
}

function makeGate() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function settle(harness) {
  for (let i = 0; i < 3; i += 1) {
    await flushAsync(12);
    harness.rerender();
  }
}

async function mountChat(config = {}, chatProps = {}) {
  const chatMod = await loadSrcModule('pages/Chat.jsx');
  assert.equal(typeof chatMod.Chat, 'function', 'pages/Chat.jsx must export Chat');
  const originalFetch = globalThis.fetch;
  const originalRaf = globalThis.requestAnimationFrame;
  const fx = createRepoFetch(config);
  globalThis.fetch = fx.fetchImpl;
  if (typeof globalThis.requestAnimationFrame !== 'function') {
    globalThis.requestAnimationFrame = (cb) => {
      Promise.resolve().then(() => cb(0));
      return 1;
    };
  }
  const lost = { count: 0 };
  const onSessionLost = () => {
    lost.count += 1;
  };
  const harness = createComponentHarness(chatMod.Chat, {
    currentUser: SAMPLE_USER,
    onSessionLost,
    ...chatProps,
  });
  const cleanup = () => {
    harness.unmount();
    globalThis.fetch = originalFetch;
    globalThis.requestAnimationFrame = originalRaf;
  };
  try {
    harness.rerender();
    await settle(harness);
  } catch (err) {
    cleanup();
    throw err;
  }
  const folderCalls = () => fx.calls.filter((c) => /^\/api\/github\/repos\/[^/]+\/folders$/.test(c.pathname));
  const repoCalls = () => fx.calls.filter((c) => c.pathname === '/api/github/repos');
  return { harness, fx, lost, cleanup, folderCalls, repoCalls };
}

async function typeAndSettle(harness, value, cursor = value.length) {
  harness.typeQuestion(value, cursor);
  await settle(harness);
}

function optionIds(harness) {
  return harness.getOptions().map((o) => o.props['data-testid']);
}

function coloredSpans(html) {
  const spans = [];
  const re = /<span[^>]*class="[^"]*channel-token-(blue|red|green)[^"]*"[^>]*>([^<]*)<\/span>/g;
  let m = re.exec(html);
  while (m) {
    spans.push({ color: m[1], text: m[2] });
    m = re.exec(html);
  }
  return spans;
}

function textOf(html) {
  return html.replace(/<[^>]+>/g, '');
}

const nameOf = (x) => (typeof x === 'string' ? x : x?.name);

async function sourceRows() {
  const targets = await loadSrcModule('targets.js');
  const rows = targets.TARGET_SOURCES;
  return {
    targets,
    rows,
    repoRow: rows.find((r) => r.trigger === 'repo:'),
    folderRow: rows.find((r) => r.trigger === '/'),
  };
}

const STATE = { 'repo:': { items: ['payments', 'billing'], loaded: true } };

async function activeQuery(text, cursor = text.length, state = STATE) {
  const { targets } = await sourceRows();
  return targets.getActiveTargetQuery(text, cursor, targets.TARGET_SOURCES, state);
}

describe('S6-02b: target picker repo: and / sources', () => {
  describe('Names, texts and source rows (interface, K5, K7)', () => {
    it('test_k5_k7_exports_texts_and_helpers_exist_with_exact_wording', async () => {
      const t = await loadSrcModule('targets.js');
      assert.equal(t.EMPTY_REPOS_MESSAGE, REPOS_EMPTY);
      assert.equal(t.EMPTY_FOLDERS_MESSAGE, 'No folders found.');
      assert.equal(t.TARGET_PICKER_HINT, NEW_HINT);
      for (const fn of ['filterRepos', 'filterFolders', 'repoNamesInText']) {
        assert.equal(typeof t[fn], 'function', `targets.js must export ${fn}`);
      }
    });

    it('test_source_table_has_repo_and_folder_rows_after_plus_with_contract_fields', async () => {
      const { targets, rows, repoRow, folderRow } = await sourceRows();
      assert.deepEqual(
        rows.map((r) => r.trigger),
        ['#', '@', '+', 'repo:', '/'],
        'repo: and / rows come after the existing #, @, + rows',
      );
      for (const row of [repoRow, folderRow]) {
        assert.ok(row, 'row missing');
        for (const fn of ['load', 'filter', 'label', 'value']) {
          assert.equal(typeof row[fn], 'function', `${row.trigger}: ${fn} must be a function`);
        }
      }
      assert.equal(repoRow.ariaLabel, 'Repositories');
      assert.equal(repoRow.testId, 'repo-picker');
      assert.equal(repoRow.emptyText, targets.EMPTY_REPOS_MESSAGE);
      assert.equal(repoRow.contextOf, undefined, 'repo: has no context (loads once at sign-in)');
      assert.equal(folderRow.ariaLabel, 'Folders');
      assert.equal(folderRow.testId, 'folder-picker');
      assert.equal(folderRow.emptyText, targets.EMPTY_FOLDERS_MESSAGE);
      assert.equal(typeof folderRow.contextOf, 'function', '/ row must have contextOf');
      const sampleRepos = ['api-payments', 'payments', 'billing'];
      assert.deepEqual(repoRow.filter(sampleRepos, 'pay'), targets.filterRepos(sampleRepos, 'pay'));
      const sampleFolders = ['lib/src/', 'src/'];
      assert.deepEqual(folderRow.filter(sampleFolders, 'src'), targets.filterFolders(sampleFolders, 'src'));
    });

    it('test_source_labels_and_values_for_repo_and_folder_items', async () => {
      const { repoRow, folderRow } = await sourceRows();
      // getGithubRepos() returns plain names (strings); objects {name} must work too.
      for (const item of ['payments', { name: 'payments' }]) {
        assert.equal(repoRow.label(item), 'payments');
        assert.equal(repoRow.value(item), 'payments');
      }
      assert.equal(folderRow.label('src/refunds/'), '/src/refunds/');
      assert.equal(folderRow.value('src/refunds/'), 'src/refunds/');
    });

    it('test_source_load_calls_the_github_endpoints_with_session_cookie', async () => {
      const { repoRow, folderRow } = await sourceRows();
      const original = globalThis.fetch;
      const fx = createRepoFetch();
      globalThis.fetch = fx.fetchImpl;
      try {
        const repos = await repoRow.load();
        assert.deepEqual(repos.map(nameOf), ['payments', 'billing', 'api-payments']);
        const folders = await folderRow.load({ repo: 'payments' });
        assert.deepEqual(folders, ['src/', 'src/refunds/', 'docs/']);
      } finally {
        globalThis.fetch = original;
      }
      assert.deepEqual(
        fx.calls.map((c) => c.pathname),
        ['/api/github/repos', '/api/github/repos/payments/folders'],
      );
      for (const c of fx.calls) assert.equal(c.options.credentials, 'include');
    });
  });

  describe('K1: filterRepos', () => {
    const REPOS = ['payments', 'api-payments', 'pay-core', 'billing', 'Support-Pay'];

    it('test_k1_filter_repos_prefix_group_first_then_contains_each_in_server_order', async () => {
      const { targets } = await sourceRows();
      assert.deepEqual(targets.filterRepos(REPOS, 'pay').map(nameOf), [
        'payments',
        'pay-core',
        'api-payments',
        'Support-Pay',
      ]);
    });

    it('test_k1_filter_repos_is_case_insensitive_both_ways', async () => {
      const { targets } = await sourceRows();
      assert.deepEqual(
        targets.filterRepos(REPOS, 'PAY').map(nameOf),
        targets.filterRepos(REPOS, 'pay').map(nameOf),
      );
      assert.deepEqual(targets.filterRepos(['Payments', 'billing'], 'pay').map(nameOf), ['Payments']);
    });

    it('test_k1_filter_repos_empty_query_keeps_server_order_and_no_match_gives_nothing', async () => {
      const { targets } = await sourceRows();
      assert.deepEqual(targets.filterRepos(REPOS, '').map(nameOf), REPOS);
      assert.deepEqual(targets.filterRepos(REPOS, 'zzz'), []);
    });

    it('test_k1_filter_repos_accepts_name_objects_and_returns_items_in_the_same_shape', async () => {
      const { targets } = await sourceRows();
      const objects = REPOS.map((name) => ({ name }));
      const out = targets.filterRepos(objects, 'pay');
      assert.deepEqual(out.map(nameOf), ['payments', 'pay-core', 'api-payments', 'Support-Pay']);
      assert.ok(out.every((item) => objects.includes(item)));
    });
  });

  describe('K2: filterFolders', () => {
    const FOLDERS = ['docs/', 'lib/srcutil/', 'src/', 'src/refunds/', 'tests/src/'];

    it('test_k2_filter_folders_prefix_on_the_path_first_then_contains_server_order_kept', async () => {
      const { targets } = await sourceRows();
      assert.deepEqual(targets.filterFolders(FOLDERS, 'src'), [
        'lib/srcutil/',
        'src/',
        'tests/src/',
        'src/refunds/',
      ]); // S6-07: last-folder-name group first
      assert.deepEqual(targets.filterFolders(FOLDERS, 'refunds'), ['src/refunds/']);
      assert.deepEqual(targets.filterFolders(FOLDERS, 'src/r'), ['src/refunds/']);
    });

    it('test_k2_filter_folders_is_case_insensitive_and_empty_query_returns_all_in_order', async () => {
      const { targets } = await sourceRows();
      assert.deepEqual(targets.filterFolders(FOLDERS, 'SRC'), targets.filterFolders(FOLDERS, 'src'));
      assert.deepEqual(targets.filterFolders(FOLDERS, ''), FOLDERS);
      assert.deepEqual(targets.filterFolders(FOLDERS, 'nothing'), []);
    });
  });

  describe('K1-K3: getActiveTargetQuery for repo: and / (context and cache key)', () => {
    it('test_k1_repo_query_has_no_context_and_cache_key_is_the_trigger', async () => {
      const active = await activeQuery('ask repo:p');
      assert.ok(active, 'repo:p must be an active query');
      assert.equal(active.trigger, 'repo:');
      assert.equal(active.query, 'p');
      assert.equal(active.start, 4);
      assert.equal(active.end, 10);
      assert.equal(active.context, null);
      assert.equal(active.cacheKey, 'repo:');
      assert.equal(active.source.testId, 'repo-picker');
    });

    it('test_existing_sources_keep_cache_key_equal_to_trigger_and_null_context', async () => {
      const hash = await activeQuery('#d');
      assert.equal(hash.cacheKey, '#');
      assert.equal(hash.context, null);
      const plus = await activeQuery('+a');
      assert.equal(plus.cacheKey, '+');
      assert.equal(plus.context, null);
    });

    it('test_k2_folder_query_returns_repo_context_cache_key_and_token_position', async () => {
      const active = await activeQuery('repo:payments /r');
      assert.ok(active, '"repo:payments /r" must open the folder query');
      assert.equal(active.trigger, '/');
      assert.equal(active.query, 'r');
      assert.equal(active.start, 14);
      assert.equal(active.end, 16);
      assert.deepEqual(active.context, { repo: 'payments' });
      assert.equal(active.cacheKey, '/:{"repo":"payments"}');
      assert.equal(active.source.testId, 'folder-picker');
      const bare = await activeQuery('repo:payments /');
      assert.equal(bare.query, '');
      assert.deepEqual(bare.context, { repo: 'payments' });
    });

    it('test_k2_folder_cache_key_differs_per_repo', async () => {
      const a = await activeQuery('repo:payments /');
      const b = await activeQuery('repo:billing /');
      assert.notEqual(a.cacheKey, b.cacheKey);
      assert.equal(b.cacheKey, '/:{"repo":"billing"}');
    });

    it('test_k2_folder_list_opens_after_tabs_several_spaces_dot_and_uppercase_repo_token', async () => {
      for (const text of [
        'repo:payments\t/r',
        'repo:payments  \t  /r',
        'repo:payments. /r',
        'repo:payments.. /r',
        'REPO:Payments /r',
        'what is in repo:payments /r',
        'repo:billing repo:payments /r',
      ]) {
        const active = await activeQuery(text);
        assert.ok(active, `${JSON.stringify(text)} must open the folder list`);
        assert.equal(active.trigger, '/', text);
        assert.deepEqual(active.context, { repo: 'payments' }, text);
      }
    });

    it('test_k2_folder_context_works_when_the_loaded_repo_items_are_name_objects', async () => {
      const state = { 'repo:': { items: [{ name: 'payments' }], loaded: true } };
      const active = await activeQuery('repo:payments /r', 16, state);
      assert.deepEqual(active?.context, { repo: 'payments' });
    });

    it('test_k2_contextOf_gets_the_text_before_the_token_and_the_source_state', async () => {
      const { folderRow } = await sourceRows();
      assert.deepEqual(folderRow.contextOf('repo:payments ', STATE), { repo: 'payments' });
      assert.deepEqual(folderRow.contextOf('x REPO:Payments.\t ', STATE), { repo: 'payments' });
      assert.equal(folderRow.contextOf('', STATE), null);
      assert.equal(folderRow.contextOf('repo:payments', STATE), null, 'no separator before the token');
    });

    it('test_k3_folder_list_never_opens_without_a_repo_token_right_before', async () => {
      assert.ok(await activeQuery('repo:payments /x'), 'control: the same shape with a repo token opens');
      for (const text of [
        'a /b',
        '/x',
        'a/b',
        'http://x',
        'repo:payments http://x',
        'repo:payments hello /x',
        'repo:payments /src/ /x',
        'repo:payments\n/x',
        'myrepo:payments /x',
        '2repo:payments /x',
        'repo: /x',
      ]) {
        const active = await activeQuery(text);
        assert.equal(active, null, `${JSON.stringify(text)} must not open any list`);
      }
    });

    it('test_k3_folder_list_never_opens_for_a_repo_not_in_the_loaded_list', async () => {
      assert.ok(await activeQuery('repo:payments /x'), 'control: a loaded repo opens');
      assert.equal(await activeQuery('repo:nope /x'), null);
      assert.equal(await activeQuery('repo:payments repo:nope /x'), null, 'the repo right before decides');
      assert.equal(await activeQuery('repo:paym /x'), null, 'a prefix of a repo name is not a repo');
      assert.equal(await activeQuery('repo:payments /x', 16, {}), null, 'repo list not loaded');
      assert.equal(
        await activeQuery('repo:payments /x', 16, { 'repo:': { items: [], loaded: true } }),
        null,
        'empty repo list',
      );
    });
  });

  describe('K1, K2: completeTargetSelection', () => {
    it('test_k1_repo_p_completes_to_repo_payments_with_one_space_and_cursor_after_it', async () => {
      const { targets } = await sourceRows();
      const out = targets.completeTargetSelection('repo:p', 'payments', 6, targets.TARGET_SOURCES, STATE);
      assert.deepEqual(out, { text: 'repo:payments ', cursor: 14 });
      const mid = targets.completeTargetSelection(
        'repo:p more',
        'payments',
        6,
        targets.TARGET_SOURCES,
        STATE,
      );
      assert.deepEqual(mid, { text: 'repo:payments more', cursor: 14 }, 'no double space');
    });

    it('test_k2_folder_completes_with_leading_slash_one_space_and_cursor', async () => {
      const { targets } = await sourceRows();
      const out = targets.completeTargetSelection(
        'repo:payments /r',
        'src/refunds/',
        16,
        targets.TARGET_SOURCES,
        STATE,
      );
      assert.deepEqual(out, { text: 'repo:payments /src/refunds/ ', cursor: 28 });
      const mid = targets.completeTargetSelection(
        'repo:payments /r more',
        'src/refunds/',
        16,
        targets.TARGET_SOURCES,
        STATE,
      );
      assert.deepEqual(mid, { text: 'repo:payments /src/refunds/ more', cursor: 28 });
    });

    it('test_k1_applyTargetSelection_also_handles_repo_values', async () => {
      const { targets } = await sourceRows();
      assert.equal(targets.applyTargetSelection('repo:b', 'billing', 6), 'repo:billing ');
    });
  });

  describe('K4: repoNamesInText (the server rule)', () => {
    it('test_k4_names_are_lower_cased_trailing_dots_stripped_first_seen_no_repeats', async () => {
      const { targets } = await sourceRows();
      const f = targets.repoNamesInText;
      assert.deepEqual(f('repo:payments'), ['payments']);
      assert.deepEqual(f('REPO:Payments.'), ['payments']);
      assert.deepEqual(f('repo:payments...'), ['payments']);
      assert.deepEqual(f('repo:pay.ments'), ['pay.ments']);
      assert.deepEqual(f('repo:b repo:a REPO:B repo:a.'), ['b', 'a']);
      assert.deepEqual(f('repo:a/b'), ['a']);
      assert.deepEqual(f('repo:payments /src/refunds/'), ['payments']);
    });

    it('test_k4_names_not_right_after_a_letter_or_digit_and_empty_names_are_ignored', async () => {
      const { targets } = await sourceRows();
      const f = targets.repoNamesInText;
      assert.deepEqual(f('myrepo:x'), []);
      assert.deepEqual(f('2repo:x'), []);
      assert.deepEqual(f('repo: x'), []);
      assert.deepEqual(f('repo:'), []);
      assert.deepEqual(f('repo:.'), []);
      assert.deepEqual(f(''), []);
      assert.deepEqual(f('(repo:x)'), ['x']);
      assert.deepEqual(f('a_repo:x'), ['x'], 'the server only refuses a letter or digit before repo:');
    });
  });

  describe('K4: tokenizeQuestionTargets with repos', () => {
    const KNOWN = { channels: ['dev'], projects: [{ key: 'DEV', name: 'Dev' }], people: ['ali'], repos: ['payments'] };

    it('test_k4_known_repo_is_blue_with_the_github_segment_shape', async () => {
      const t = await loadSrcModule('targets.js');
      assert.deepEqual(t.tokenizeQuestionTargets('repo:payments', KNOWN), [
        {
          text: 'repo:payments',
          color: 'blue',
          kind: 'github',
          target: 'payments',
          repo: 'payments',
          channel: null,
          project: null,
          person: null,
        },
      ]);
    });

    it('test_k4_unknown_repo_is_red_and_case_is_ignored_for_known_ones', async () => {
      const t = await loadSrcModule('targets.js');
      const red = t.tokenizeQuestionTargets('ask repo:other now', KNOWN);
      assert.deepEqual(
        red.map((s) => [s.text, s.color, s.kind]),
        [
          ['ask ', null, null],
          ['repo:other', 'red', 'github'],
          [' now', null, null],
        ],
      );
      const mixed = t.tokenizeQuestionTargets('REPO:Payments', KNOWN);
      assert.equal(mixed[0].color, 'blue');
      assert.equal(mixed[0].repo, 'payments');
      assert.equal(mixed[0].target, 'payments');
      assert.equal(mixed[0].text, 'REPO:Payments');
    });

    it('test_k4_repos_option_may_hold_name_objects', async () => {
      const t = await loadSrcModule('targets.js');
      const seg = t.tokenizeQuestionTargets('repo:payments', { repos: [{ name: 'payments' }] });
      assert.equal(seg[0].color, 'blue');
    });

    it('test_k4_trailing_dot_is_part_of_the_server_name_rule_and_no_character_is_lost', async () => {
      const t = await loadSrcModule('targets.js');
      const text = 'see REPO:Payments. ok';
      const segs = t.tokenizeQuestionTargets(text, KNOWN);
      assert.equal(segs.map((s) => s.text).join(''), text);
      const repoSeg = segs.find((s) => s.kind === 'github');
      assert.equal(repoSeg.color, 'blue');
      assert.equal(repoSeg.repo, 'payments');
      assert.ok(['REPO:Payments', 'REPO:Payments.'].includes(repoSeg.text));
    });

    it('test_k4_myrepo_2repo_and_repo_space_are_plain_text', async () => {
      const t = await loadSrcModule('targets.js');
      for (const text of ['myrepo:payments', '2repo:payments', 'repo: payments', 'repo:']) {
        const segs = t.tokenizeQuestionTargets(text, KNOWN);
        assert.ok(segs.every((s) => s.color === null), `${text} must be plain`);
        assert.equal(segs.map((s) => s.text).join(''), text);
      }
      const paren = t.tokenizeQuestionTargets('(repo:payments)', KNOWN);
      assert.deepEqual(
        paren.map((s) => [s.text, s.color]),
        [
          ['(', null],
          ['repo:payments', 'blue'],
          [')', null],
        ],
      );
    });

    it('test_k4_a_folder_token_is_never_coloured', async () => {
      const t = await loadSrcModule('targets.js');
      const text = 'repo:payments /src/refunds/ and /nope';
      const segs = t.tokenizeQuestionTargets(text, KNOWN);
      assert.equal(segs.map((s) => s.text).join(''), text);
      const coloured = segs.filter((s) => s.color);
      assert.equal(coloured.length, 1);
      assert.equal(coloured[0].text, 'repo:payments');
      assert.ok(segs.every((s) => !(s.color && s.text.includes('/'))));
      assert.equal(t.tokenizeQuestionTargets('/src/refunds/', KNOWN).every((s) => s.color === null), true);
    });

    it('test_k4_existing_hash_at_plus_colouring_is_unchanged_next_to_repo_tokens', async () => {
      const t = await loadSrcModule('targets.js');
      const text = '#dev @DEV +ali repo:payments #nope @OPS';
      const withRepos = t.tokenizeQuestionTargets(text, KNOWN);
      assert.deepEqual(
        withRepos.filter((s) => s.color).map((s) => [s.text, s.color, s.kind]),
        [
          ['#dev', 'blue', 'slack'],
          ['@DEV', 'blue', 'jira'],
          ['+ali', 'green', 'people'],
          ['repo:payments', 'blue', 'github'],
          ['#nope', 'red', 'slack'],
          ['@OPS', 'red', 'jira'],
        ],
      );
      const noRepoText = '#dev @DEV +ali #nope @OPS';
      assert.deepEqual(
        t.tokenizeQuestionTargets(noRepoText, KNOWN),
        t.tokenizeQuestionTargets(noRepoText, { ...KNOWN, repos: undefined }),
        'the repos option does not change # @ + results',
      );
      // positional (old) signature still works
      const old = t.tokenizeQuestionTargets('#dev', ['dev'], [], []);
      assert.equal(old[0].color, 'blue');
    });

    it('test_k4_without_a_repos_option_every_repo_token_is_red', async () => {
      const t = await loadSrcModule('targets.js');
      const segs = t.tokenizeQuestionTargets('repo:payments', { channels: [], projects: [], people: [] });
      assert.equal(segs[0].color, 'red');
    });
  });

  describe('K1-K3: picker rendering and keyboard through the unchanged generic code', () => {
    it('test_k1_target_picker_renders_repo_and_folder_rows_with_their_labels', async () => {
      const { repoRow, folderRow } = await sourceRows();
      const pickerMod = await loadSrcModule('components/TargetPicker.jsx');
      const TargetPicker = pickerMod.TargetPicker ?? pickerMod.default;
      const repoHtml = renderToStaticMarkup(
        React.createElement(TargetPicker, { open: true, source: repoRow, filteredItems: ['payments', 'api-payments'] }),
      );
      assert.ok(repoHtml.includes('data-testid="repo-picker"'));
      assert.ok(repoHtml.includes('aria-label="Repositories"'));
      assert.ok(repoHtml.includes('data-testid="repo-option-payments"'));
      assert.ok(textOf(repoHtml).includes('repo:payments'));
      const folderHtml = renderToStaticMarkup(
        React.createElement(TargetPicker, {
          open: true,
          source: folderRow,
          filteredItems: ['src/', 'src/refunds/'],
        }),
      );
      assert.ok(folderHtml.includes('data-testid="folder-picker"'));
      assert.ok(folderHtml.includes('aria-label="Folders"'));
      assert.ok(textOf(folderHtml).includes('/src/refunds/'), 'items are shown as /src/refunds/');
      for (const li of folderHtml.split('</li>').filter((x) => x.includes('<li'))) {
        assert.equal(textOf(li).startsWith('//'), false, 'the slash is shown once per item');
      }
      const emptyHtml = renderToStaticMarkup(
        React.createElement(TargetPicker, { open: true, source: folderRow, filteredItems: [] }),
      );
      assert.ok(emptyHtml.includes('No folders found.'));
    });

    it('test_k1_tab_and_enter_select_the_highlighted_repo_or_folder_value', async () => {
      const { targets, repoRow, folderRow } = await sourceRows();
      for (const key of ['Tab', 'Enter']) {
        const repo = targets.resolveTargetPickerKey(key, {
          open: true,
          items: ['payments', 'api-payments'],
          highlightedIndex: 1,
          source: repoRow,
        });
        assert.equal(repo.action, 'select');
        assert.equal(repo.value, 'api-payments');
        const folder = targets.resolveTargetPickerKey(key, {
          open: true,
          items: ['src/', 'src/refunds/'],
          highlightedIndex: 1,
          source: folderRow,
        });
        assert.equal(folder.action, 'select');
        assert.equal(folder.value, 'src/refunds/');
      }
      assert.deepEqual(
        targets.resolveTargetPickerKey('Tab', { open: false, items: ['payments'], source: repoRow }),
        { handled: false },
      );
    });
  });

  describe('Chat behaviour (K1-K7) with a fetch stub', () => {
    it('test_k1_chat_repo_p_lists_matching_repos_prefix_first_and_tab_completes', async () => {
      const { harness, cleanup, repoCalls, folderCalls } = await mountChat();
      try {
        assert.equal(repoCalls().length, 1, 'the repo list loads once at sign-in');
        assert.equal(folderCalls().length, 0, 'no folder request at sign-in');
        await typeAndSettle(harness, 'repo:p');
        assert.ok(harness.getListbox(), 'repo:p opens the repository list');
        assert.equal(harness.getListbox().props['aria-label'], 'Repositories');
        assert.deepEqual(optionIds(harness), ['repo-option-payments', 'repo-option-api-payments']);
        harness.inputDom.selectionCalls = [];
        const tab = harness.pressKey('Tab');
        await settle(harness);
        assert.equal(tab.defaultPrevented, true);
        assert.equal(harness.getQuestionInput().props.value, 'repo:payments ');
        assert.equal(harness.getListbox(), null, 'list closes after Tab');
        assert.equal(harness.inputDom.focused, true);
        if (harness.inputDom.selectionCalls.length > 0) {
          assert.deepEqual(harness.inputDom.selectionCalls.at(-1), [14, 14]);
        }
        assert.equal(folderCalls().length, 0, 'choosing a repo does not load folders');
      } finally {
        cleanup();
      }
    });

    it('test_k1_chat_repo_filter_is_case_insensitive_and_keys_work_as_for_hash', async () => {
      const { harness, cleanup } = await mountChat();
      try {
        await typeAndSettle(harness, 'repo:PAY');
        assert.deepEqual(optionIds(harness), ['repo-option-payments', 'repo-option-api-payments']);
        assert.equal(harness.getOptions()[0].props['aria-selected'], true);
        assert.equal(harness.pressKey('ArrowDown').defaultPrevented, true);
        assert.equal(harness.getOptions()[1].props['aria-selected'], true);
        assert.equal(harness.pressKey('ArrowDown').defaultPrevented, true);
        assert.equal(harness.getOptions()[0].props['aria-selected'], true, 'wraps');
        assert.equal(harness.pressKey('ArrowUp').defaultPrevented, true);
        assert.equal(harness.getOptions()[1].props['aria-selected'], true);
        harness.pressKey('Enter');
        await settle(harness);
        assert.equal(harness.getQuestionInput().props.value, 'repo:api-payments ');
        assert.equal(harness.getListbox(), null);

        await typeAndSettle(harness, 'repo:b');
        assert.ok(harness.getListbox());
        assert.equal(harness.pressKey('Escape').defaultPrevented, true);
        assert.equal(harness.getListbox(), null, 'Esc closes');
      } finally {
        cleanup();
      }
    });

    it('test_k6_chat_phone_tap_selects_repo_and_folder_like_the_other_sources', async () => {
      const { harness, cleanup } = await mountChat();
      try {
        await typeAndSettle(harness, 'repo:b');
        harness.getOptions()[0].props.onMouseDown({ preventDefault() {} });
        await settle(harness);
        assert.equal(harness.getQuestionInput().props.value, 'repo:billing ');

        await typeAndSettle(harness, 'repo:payments /ref');
        assert.deepEqual(optionIds(harness), ['folder-option-src/refunds/']);
        harness.getOptions()[0].props.onClick();
        await settle(harness);
        assert.equal(harness.getQuestionInput().props.value, 'repo:payments /src/refunds/ ');
        assert.equal(harness.getListbox(), null);
      } finally {
        cleanup();
      }
    });

    it('test_k2_chat_folder_list_loads_on_first_need_filters_and_tab_completes', async () => {
      const { harness, cleanup, folderCalls } = await mountChat();
      try {
        await typeAndSettle(harness, 'repo:payments /');
        assert.equal(folderCalls().length, 1);
        assert.equal(folderCalls()[0].pathname, '/api/github/repos/payments/folders');
        assert.equal(folderCalls()[0].options.credentials, 'include');
        assert.ok(harness.getListbox(), 'the folder list opens after the folders arrived');
        assert.equal(harness.getListbox().props['aria-label'], 'Folders');
        assert.deepEqual(optionIds(harness), [
          'folder-option-src/',
          'folder-option-src/refunds/',
          'folder-option-docs/',
        ]);
        assert.ok(textOf(harness.toHtml()).includes('/src/refunds/'));

        await typeAndSettle(harness, 'repo:payments /ref');
        assert.deepEqual(optionIds(harness), ['folder-option-src/refunds/']);
        const tab = harness.pressKey('Tab');
        await settle(harness);
        assert.equal(tab.defaultPrevented, true);
        assert.equal(harness.getQuestionInput().props.value, 'repo:payments /src/refunds/ ');
        assert.equal(harness.getListbox(), null);
        assert.equal(folderCalls().length, 1, 'one request for the whole interaction');
      } finally {
        cleanup();
      }
    });

    it('test_k2_chat_folder_prefix_group_comes_before_contains_group', async () => {
      const { harness, cleanup } = await mountChat({
        folders: { payments: ['lib/src/', 'src/', 'docs/', 'src/refunds/'] },
      });
      try {
        await typeAndSettle(harness, 'repo:payments\t/src');
        assert.deepEqual(optionIds(harness), [
          'folder-option-lib/src/',
          'folder-option-src/',
          'folder-option-src/refunds/',
        ]); // S6-07: last-folder-name group first
      } finally {
        cleanup();
      }
    });

    it('test_k2_chat_folder_list_is_loaded_once_per_repo_and_kept_for_the_session', async () => {
      const { harness, cleanup, folderCalls } = await mountChat();
      try {
        await typeAndSettle(harness, 'repo:payments /');
        await typeAndSettle(harness, 'repo:payments /s');
        await typeAndSettle(harness, '');
        await typeAndSettle(harness, 'repo:payments /do');
        assert.deepEqual(optionIds(harness), ['folder-option-docs/']);
        assert.equal(folderCalls().length, 1, 'same repo again: no new request');

        await typeAndSettle(harness, 'repo:billing /');
        assert.equal(folderCalls().length, 2, 'another repo loads its own folders');
        assert.equal(folderCalls()[1].pathname, '/api/github/repos/billing/folders');
        assert.deepEqual(optionIds(harness), ['folder-option-api/', 'folder-option-api/v1/']);

        await typeAndSettle(harness, 'repo:payments /');
        await typeAndSettle(harness, 'repo:billing /');
        assert.equal(folderCalls().length, 2);
      } finally {
        cleanup();
      }
    });

    it('test_k2_chat_empty_folder_list_shows_no_folders_found', async () => {
      const { harness, cleanup } = await mountChat({ folders: { payments: [] } });
      try {
        await typeAndSettle(harness, 'repo:payments /');
        assert.ok(harness.getListbox());
        assert.ok(harness.toHtml().includes('No folders found.'));
      } finally {
        cleanup();
      }
    });

    it('test_k3_chat_folder_list_does_not_open_and_no_request_when_no_repo_token_is_before', async () => {
      const { harness, cleanup, folderCalls } = await mountChat();
      try {
        await typeAndSettle(harness, 'repo:billing /');
        assert.ok(harness.getListbox(), 'control: a known repo opens its folder list');
        assert.equal(folderCalls().length, 1);
        for (const text of ['a /b', '/x', 'a/b', 'http://x', 'repo:payments hello /x', 'myrepo:payments /x', 'repo:payments /src/ /x']) {
          await typeAndSettle(harness, text);
          assert.equal(harness.getListbox(), null, `${text}: no list`);
          const tab = harness.pressKey('Tab');
          assert.equal(tab.defaultPrevented, false, `${text}: Tab keeps its normal behaviour`);
        }
        assert.equal(folderCalls().length, 1, 'none of these asks the server for folders (only the control did)');
      } finally {
        cleanup();
      }
    });

    it('test_k3_chat_unknown_repo_never_opens_the_folder_list_or_asks_the_server', async () => {
      const { harness, cleanup, folderCalls } = await mountChat();
      try {
        await typeAndSettle(harness, 'repo:billing /');
        assert.ok(harness.getListbox(), 'control: a known repo opens its folder list');
        await typeAndSettle(harness, 'repo:secret /');
        assert.equal(harness.getListbox(), null);
        await typeAndSettle(harness, 'repo:secret /sr');
        assert.equal(harness.getListbox(), null);
        assert.equal(folderCalls().length, 1, 'no probing of repos that are not in the list (only the control asked)');
      } finally {
        cleanup();
      }
    });

    it('test_k3_chat_list_stays_closed_while_folders_load_and_loads_only_once', async () => {
      const gate = makeGate();
      const { harness, cleanup, folderCalls } = await mountChat({ gates: { payments: gate } });
      try {
        await typeAndSettle(harness, 'repo:payments /');
        assert.equal(harness.getListbox(), null, 'closed while loading');
        assert.equal(harness.pressKey('Tab').defaultPrevented, false);
        await typeAndSettle(harness, 'repo:payments /s');
        await typeAndSettle(harness, 'repo:payments /sr');
        assert.equal(harness.getListbox(), null);
        assert.equal(folderCalls().length, 1, 'no second request while the first is loading');
        gate.resolve();
        await settle(harness);
        assert.ok(harness.getListbox(), 'opens when the folders arrived');
        assert.deepEqual(optionIds(harness), ['folder-option-src/', 'folder-option-src/refunds/']);
        assert.equal(folderCalls().length, 1);
      } finally {
        cleanup();
      }
    });

    it('test_k3_chat_failed_folder_request_keeps_the_list_closed_without_error_text_or_retry', async () => {
      for (const status of [404, 500]) {
        const { harness, cleanup, folderCalls } = await mountChat({ folderStatus: { payments: status } });
        try {
          await typeAndSettle(harness, 'repo:payments /');
          assert.equal(harness.getListbox(), null, `${status}: list stays closed`);
          await typeAndSettle(harness, 'repo:payments /s');
          await typeAndSettle(harness, 'repo:payments /sr');
          await typeAndSettle(harness, '');
          await typeAndSettle(harness, 'repo:payments /');
          assert.equal(harness.getListbox(), null);
          assert.equal(folderCalls().length, 1, `${status}: not asked again in the same session`);
          const html = harness.toHtml();
          assert.equal(/could not load folders|folder list failed|error/i.test(textOf(html)), false, 'no error text');
          // the question still works
          assert.equal(harness.getQuestionInput().props.value, 'repo:payments /');
          // another repo is unaffected
          await typeAndSettle(harness, 'repo:billing /');
          assert.deepEqual(optionIds(harness), ['folder-option-api/', 'folder-option-api/v1/']);
          assert.equal(harness.getOptions().length, 2);
        } finally {
          cleanup();
        }
      }
    });

    it('test_k4_chat_colours_known_repo_blue_unknown_red_and_never_the_folder', async () => {
      const { harness, cleanup } = await mountChat();
      try {
        await typeAndSettle(harness, 'repo:payments /src/refunds/ repo:nope /x');
        const spans = coloredSpans(harness.toHtml());
        assert.deepEqual(spans, [
          { color: 'blue', text: 'repo:payments' },
          { color: 'red', text: 'repo:nope' },
        ]);
        assert.ok(harness.toHtml().includes('A red name is not in your list'), 'the red-name note is shown');
        assert.ok(harness.toHtml().includes('data-target-kind="github"'));

        await typeAndSettle(harness, 'myrepo:x 2repo:x repo: x /src');
        assert.deepEqual(coloredSpans(harness.toHtml()), []);
        assert.equal(harness.toHtml().includes('A red name is not in your list'), false);

        await typeAndSettle(harness, 'REPO:Billing. #dev @DEV +ali');
        assert.deepEqual(
          coloredSpans(harness.toHtml()).map((s) => s.color),
          ['blue', 'blue', 'blue', 'green'],
        );
      } finally {
        cleanup();
      }
    });

    it('test_k5_chat_empty_repo_list_shows_the_connect_github_message', async () => {
      const { harness, cleanup, folderCalls } = await mountChat({ repos: [] });
      try {
        await typeAndSettle(harness, 'repo:');
        assert.ok(harness.getListbox(), 'repo: opens the (empty) list');
        assert.ok(harness.toHtml().includes(REPOS_EMPTY));
        assert.equal(harness.getOptions().length, 0);
        await typeAndSettle(harness, 'repo:payments /');
        assert.equal(harness.getListbox(), null, 'no folders for a repo that is not in the empty list');
        assert.equal(folderCalls().length, 0);
        const { folderRow } = await sourceRows();
        assert.equal(typeof folderRow.contextOf, 'function');
      } finally {
        cleanup();
      }
    });

    it('test_k5_chat_repo_endpoint_404_is_treated_as_an_empty_loaded_list', async () => {
      const { harness, cleanup, lost } = await mountChat({ repoStatus: 404 });
      try {
        await typeAndSettle(harness, 'repo:');
        assert.ok(harness.toHtml().includes(REPOS_EMPTY));
        assert.equal(lost.count, 0);
      } finally {
        cleanup();
      }
    });

    it('test_k5_chat_repo_endpoint_401_takes_the_existing_session_lost_path', async () => {
      const { harness, cleanup, lost } = await mountChat({ repoStatus: 401 });
      try {
        assert.equal(lost.count, 1, 'onSessionLost is called once');
        await typeAndSettle(harness, 'repo:');
        assert.equal(harness.toHtml().includes(REPOS_EMPTY), false, 'no empty message on a lost session');
      } finally {
        cleanup();
      }
    });

    it('test_k7_chat_placeholder_and_hint_use_the_new_texts', async () => {
      const { harness, cleanup } = await mountChat();
      try {
        assert.equal(harness.getQuestionInput().props.placeholder, NEW_PLACEHOLDER);
        const html = harness.toHtml();
        assert.ok(html.includes(NEW_HINT), 'hint paragraph shows TARGET_PICKER_HINT');
        assert.equal(html.includes('Pick a Slack channel with # or a Jira project with @.'), false);
        assert.equal(html.includes('(e.g. #dev or @DEV)'), false);
      } finally {
        cleanup();
      }
    });

    it('test_k1_chat_existing_hash_at_plus_pickers_still_load_once_and_work', async () => {
      const { harness, cleanup, fx } = await mountChat();
      try {
        for (const p of ['/api/channels', '/api/jira/projects', '/api/people/handles', '/api/github/repos']) {
          assert.equal(fx.calls.filter((c) => c.pathname === p).length, 1, p);
        }
        await typeAndSettle(harness, '#d');
        harness.pressKey('Tab');
        await settle(harness);
        assert.equal(harness.getQuestionInput().props.value, '#dev ');
        await typeAndSettle(harness, '+a');
        harness.pressKey('Tab');
        await settle(harness);
        assert.equal(harness.getQuestionInput().props.value, '+ali ');
      } finally {
        cleanup();
      }
    });
  });
});
