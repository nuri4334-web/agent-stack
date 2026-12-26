import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(TESTS_DIR, '..');
const SRC_DIR = path.join(WEB_DIR, 'src');
const COMPONENTS_DIR = path.join(SRC_DIR, 'components');
const PAGES_DIR = path.join(SRC_DIR, 'pages');
const THEME_CSS_PATH = path.join(SRC_DIR, 'theme.css');

const PREVIEW_FILENAMES = new Set(['preview.jsx', 'PreviewGallery.jsx', 'preview-fixtures.js']);

const SAMPLE_USER = {
  username: 'ali',
  name: 'Ali Kaya',
  role: 'user',
  slack_linked: true,
  jira_linked: true,
};

const moduleCache = new Map();

async function loadSrcModule(relFromSrc) {
  const absPath = path.join(SRC_DIR, relFromSrc);
  assert.ok(fs.existsSync(absPath), `Expected module web/src/${relFromSrc} to exist`);
  const key = path.resolve(absPath);
  if (!moduleCache.has(key)) {
    const specifier = `./src/${relFromSrc.replace(/\\/g, '/')}`;
    const loaded = await runnerImport(specifier);
    moduleCache.set(key, loaded.module);
  }
  return moduleCache.get(key);
}

function pickComponent(mod, preferredNames = []) {
  for (const name of preferredNames) {
    if (typeof mod[name] === 'function') return mod[name];
  }
  if (typeof mod.default === 'function') return mod.default;
  for (const [key, value] of Object.entries(mod)) {
    if (/^[A-Z]/.test(key) && typeof value === 'function') return value;
  }
  return null;
}

function findExportedFn(mod, preferredNames, fallbackRegex, excludeNames = new Set()) {
  for (const name of preferredNames) {
    if (!excludeNames.has(name) && typeof mod[name] === 'function') return mod[name];
  }
  if (fallbackRegex) {
    for (const [key, value] of Object.entries(mod)) {
      if (!excludeNames.has(key) && typeof value === 'function' && fallbackRegex.test(key)) {
        return value;
      }
    }
  }
  return null;
}

function decodeHtmlEntities(html) {
  return html
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripJsComments(source) {
  const withoutBlock = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return withoutBlock
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|[^:\\])\/\/.*$/, '$1'))
    .join('\n');
}

function walkFiles(dir, predicate = () => true) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, predicate));
    } else if (predicate(fullPath, entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function isSourceEntryShape(item) {
  return Boolean(
    item &&
      typeof item === 'object' &&
      typeof item.trigger === 'string' &&
      item.trigger.length > 0 &&
      typeof item.filter === 'function' &&
      typeof item.label === 'function' &&
      typeof item.value === 'function',
  );
}

/**
 * Discovers the unified target picker source configuration table across
 * `targets.js`, `components/TargetPicker.jsx`, and `pages/Chat.jsx`.
 */
async function discoverSourceTable() {
  const targetsMod = await loadSrcModule('targets.js');
  const pickerMod = await loadSrcModule('components/TargetPicker.jsx');
  const chatMod = await loadSrcModule('pages/Chat.jsx');

  let bestMatch = null;

  for (const [moduleName, mod] of [
    ['targets.js', targetsMod],
    ['components/TargetPicker.jsx', pickerMod],
    ['pages/Chat.jsx', chatMod],
  ]) {
    for (const [exportName, exportedVal] of Object.entries(mod)) {
      let candidate = exportedVal;
      if (
        typeof candidate === 'function' &&
        !/^[A-Z]/.test(exportName) &&
        candidate.length === 0 &&
        /source/i.test(exportName)
      ) {
        try {
          candidate = candidate();
        } catch {
          candidate = null;
        }
      }

      let entries = null;
      let containerKind = null;
      if (Array.isArray(candidate) && candidate.length > 0 && candidate.every(isSourceEntryShape)) {
        entries = candidate;
        containerKind = 'array';
      } else if (
        candidate &&
        typeof candidate === 'object' &&
        !Array.isArray(candidate) &&
        Object.values(candidate).length > 0 &&
        Object.values(candidate).every(isSourceEntryShape)
      ) {
        entries = Object.values(candidate);
        containerKind = 'object';
      }

      if (entries) {
        const hasLoad = entries.every((e) => typeof e.load === 'function');
        if (!bestMatch || (hasLoad && !bestMatch.hasLoad)) {
          bestMatch = {
            moduleName,
            exportName,
            container: candidate,
            containerKind,
            entries,
            hasLoad,
          };
        }
      }
    }
  }

  return bestMatch;
}

/**
 * Temporarily registers an extra source entry in the discovered source table
 * (supporting both mutable arrays/maps and frozen arrays forwarded as props/args).
 */
function withExtraSource(discovered, extraSource, callback) {
  assert.ok(discovered, 'Target picker source table must be exported');
  const { container, containerKind, entries } = discovered;
  const extendedList = [...entries, extraSource];

  if (containerKind === 'array' && !Object.isFrozen(container)) {
    container.push(extraSource);
    return Promise.resolve()
      .then(() => callback(extendedList))
      .finally(() => {
        const idx = container.indexOf(extraSource);
        if (idx !== -1) container.splice(idx, 1);
      });
  }

  if (containerKind === 'object' && !Object.isFrozen(container)) {
    const keys = Object.keys(container);
    const keyedByTrigger = keys.some((k) => k === '#' || k === '@');
    const propKey = keyedByTrigger ? extraSource.trigger : 'repo';
    container[propKey] = extraSource;
    return Promise.resolve()
      .then(() => callback(extendedList))
      .finally(() => {
        delete container[propKey];
      });
  }

  return Promise.resolve().then(() => callback(extendedList));
}

function callTokenizerWithPeople(targetsMod, text, channels = [], projects = [], people = []) {
  const fn = targetsMod.tokenizeQuestionTargets;
  assert.equal(
    typeof fn,
    'function',
    'targets.js must export tokenizeQuestionTargets',
  );

  // Primary positional signature: (text, knownChannels, knownProjects, knownPeople)
  const posResult = fn(text, channels, projects, people);
  if (
    Array.isArray(posResult) &&
    (people.length === 0 ||
      !text.includes('+') ||
      posResult.some((s) => s.color && s.color !== 'blue' && s.color !== 'red') ||
      !people.some((p) => text.includes(`+${typeof p === 'string' ? p : p.username}`)))
  ) {
    return posResult;
  }

  // Fallback options-object signature if used
  try {
    const optResult = fn(text, {
      channels,
      projects,
      people,
      knownChannels: channels,
      knownProjects: projects,
      knownPeople: people,
    });
    if (Array.isArray(optResult)) return optResult;
  } catch {
    // Ignore if positional signature is the only one
  }

  return posResult;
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
      if (type === 'textarea' && props?.['aria-label'] === 'Your question') {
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
      (n) => n.type === 'textarea' && n.props?.['aria-label'] === 'Your question',
    );
    assert.equal(matches.length, 1, 'Expected Chat to render the question <textarea>');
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

function createMockPickerFetch({
  channels = [{ name: 'dev' }, { name: 'genel' }],
  projects = [
    { key: 'DEV', name: 'Development' },
    { key: 'OPS', name: 'Operations' },
  ],
  people = [{ username: 'ali' }, { username: 'ayse' }],
} = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(String(url), 'http://localhost:8000');
    calls.push({ url: String(url), pathname: parsed.pathname, options });

    if (parsed.pathname === '/api/channels') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ channels }),
      };
    }
    if (parsed.pathname === '/api/jira/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ projects }),
      };
    }
    if (parsed.pathname === '/api/people/handles') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ people }),
      };
    }
    throw new Error(`Unexpected fetch request in picker test: ${parsed.pathname}`);
  };
  return { fetchImpl, calls };
}

async function mountChatWithMockBackend(mockConfig = {}, chatProps = {}) {
  const chatMod = await loadSrcModule('pages/Chat.jsx');
  const Chat = pickComponent(chatMod, ['Chat']);
  assert.equal(typeof Chat, 'function', 'pages/Chat.jsx must export Chat');

  const originalFetch = globalThis.fetch;
  const originalRaf = globalThis.requestAnimationFrame;
  const { fetchImpl, calls } = createMockPickerFetch(mockConfig);

  globalThis.fetch = fetchImpl;
  if (typeof globalThis.requestAnimationFrame !== 'function') {
    globalThis.requestAnimationFrame = (cb) => {
      Promise.resolve().then(() => cb(0));
      return 1;
    };
  }

  const harness = createComponentHarness(Chat, {
    currentUser: SAMPLE_USER,
    ...chatProps,
  });

  try {
    harness.rerender();
    await flushAsync();
    harness.rerender();
  } catch (err) {
    harness.unmount();
    globalThis.fetch = originalFetch;
    globalThis.requestAnimationFrame = originalRaf;
    throw err;
  }

  const cleanup = () => {
    harness.unmount();
    globalThis.fetch = originalFetch;
    globalThis.requestAnimationFrame = originalRaf;
  };

  return { harness, calls, cleanup };
}

describe('S6-24: Target picker — Tab completion, + people handles, and extensible source table', () => {
  describe('K1: Tab completion for #, @, and + triggers, cursor placement, and + handle coloring', () => {
    it('test_k1_source_table_defines_hash_at_and_plus_sources_with_contract_shape', async () => {
      const discovered = await discoverSourceTable();
      assert.ok(
        discovered,
        'A unified picker source table must be exported from targets.js, TargetPicker.jsx, or Chat.jsx',
      );

      const { entries } = discovered;
      const byTrigger = new Map(entries.map((entry) => [entry.trigger, entry]));

      assert.ok(byTrigger.has('#'), 'Source table must include "#" (Slack channels)');
      assert.ok(byTrigger.has('@'), 'Source table must include "@" (Jira projects)');
      assert.ok(byTrigger.has('+'), 'Source table must include "+" (people handles)');

      for (const trigger of ['#', '@', '+']) {
        const entry = byTrigger.get(trigger);
        assert.equal(typeof entry.trigger, 'string', `${trigger}: trigger must be a string`);
        assert.equal(typeof entry.load, 'function', `${trigger}: load() must be a function`);
        assert.equal(
          typeof entry.filter,
          'function',
          `${trigger}: filter(items, query) must be a function`,
        );
        assert.equal(
          typeof entry.label,
          'function',
          `${trigger}: label(item) must be a function`,
        );
        assert.equal(
          typeof entry.value,
          'function',
          `${trigger}: value(item) must be a function`,
        );
        assert.ok(
          typeof entry.ariaLabel === 'string' && entry.ariaLabel.trim().length > 0,
          `${trigger}: ariaLabel must be a non-empty string`,
        );
        assert.ok(
          typeof entry.testId === 'string' && entry.testId.trim().length > 0,
          `${trigger}: testId must be a non-empty string`,
        );
        assert.ok(
          (typeof entry.emptyText === 'string' && entry.emptyText.trim().length > 0) ||
            typeof entry.emptyText === 'function',
          `${trigger}: emptyText must be defined`,
        );
      }

      const plusSource = byTrigger.get('+');
      const resolvedEmptyText =
        typeof plusSource.emptyText === 'function'
          ? plusSource.emptyText(false)
          : plusSource.emptyText;
      assert.equal(
        resolvedEmptyText,
        'No people found.',
        'Empty people list message must be exactly "No people found."',
      );

      // Verify + source load() calls GET /api/people/handles with credentials: 'include'
      const apiMod = await loadSrcModule('api.js');
      const { ApiError } = apiMod;
      const getPeopleFn = findExportedFn(
        apiMod,
        [
          'getPeopleHandles',
          'fetchPeopleHandles',
          'listPeopleHandles',
          'loadPeopleHandles',
          'getPeople',
        ],
        /(?:people.*handle|handle.*people|^getPeople$)/i,
        new Set(['getAdminPeople', 'deactivateAdminPerson', 'activateAdminPerson']),
      );

      const originalFetch = globalThis.fetch;
      const calls = [];
      try {
        globalThis.fetch = async (url, options = {}) => {
          calls.push({ url: String(url), options });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              people: [{ username: 'ali' }, { username: 'ayse' }],
            }),
          };
        };

        const loadedFromSource = await plusSource.load();
        assert.equal(calls.length, 1);
        assert.ok(
          calls[0].url.endsWith('/api/people/handles'),
          `Expected + source load() to request /api/people/handles, got ${calls[0].url}`,
        );
        assert.equal(calls[0].options?.credentials, 'include');

        const filtered = plusSource.filter(loadedFromSource, 'al');
        assert.equal(filtered.length, 1);
        assert.equal(plusSource.value(filtered[0]), 'ali');

        if (getPeopleFn) {
          globalThis.fetch = async () => ({
            ok: false,
            status: 401,
            json: async () => ({
              error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' },
            }),
          });
          await assert.rejects(
            () => getPeopleFn(),
            (err) => err instanceof ApiError && err.status === 401,
          );
        }
      } finally {
        globalThis.fetch = originalFetch;
      }

      // Empty + list in TargetPicker must show "No people found."
      const pickerMod = await loadSrcModule('components/TargetPicker.jsx');
      const TargetPicker = pickComponent(pickerMod, ['TargetPicker']);
      const emptyPlusHtml = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(TargetPicker, {
            open: true,
            source: plusSource,
            trigger: '+',
            kind: 'people',
            items: [],
            people: [],
            hasAnyItems: false,
            query: 'a',
            highlightedIndex: 0,
            onSelect: () => {},
          }),
        ),
      );
      assert.ok(
        emptyPlusHtml.includes('No people found.'),
        `Empty + picker must render "No people found.", got: ${emptyPlusHtml}`,
      );
    });

    it('test_k1_tab_completes_hash_at_and_plus_with_trailing_space_cursor_at_end_and_closes_picker', async () => {
      const { harness, calls, cleanup } = await mountChatWithMockBackend({
        channels: [{ name: 'dev' }, { name: 'genel' }],
        projects: [
          { key: 'DEV', name: 'Development' },
          { key: 'OPS', name: 'Operations' },
        ],
        people: [{ username: 'ali' }, { username: 'berk' }],
      });

      try {
        assert.ok(
          calls.some((c) => c.pathname === '/api/people/handles'),
          'Chat must fetch GET /api/people/handles when signed in',
        );

        // 1. #d + Tab -> "#dev ", cursor at end (5), picker closed
        harness.typeQuestion('#d', 2);
        assert.ok(harness.getListbox(), 'Typing #d must open the channel picker');
        assert.equal(harness.getOptions().length, 1);

        harness.inputDom.focused = false;
        harness.inputDom.selectionCalls = [];
        const hashTab = harness.pressKey('Tab');
        await flushAsync();
        harness.rerender();

        assert.equal(
          hashTab.defaultPrevented,
          true,
          'Tab while picker is open must call preventDefault() so focus stays in the input',
        );
        assert.equal(harness.getQuestionInput().props.value, '#dev ');
        assert.equal(harness.getListbox(), null, 'Picker must close after Tab completion of #dev ');
        assert.equal(harness.inputDom.focused, true, 'Input must retain focus after Tab selection');
        if (harness.inputDom.selectionCalls.length > 0) {
          assert.deepEqual(harness.inputDom.selectionCalls.at(-1), [5, 5]);
        }

        // 2. @D + Tab -> "@DEV ", cursor at end (5), picker closed
        harness.typeQuestion('@D', 2);
        assert.ok(harness.getListbox(), 'Typing @D must open the project picker');
        assert.equal(harness.getOptions().length, 1);

        harness.inputDom.selectionCalls = [];
        const atTab = harness.pressKey('Tab');
        await flushAsync();
        harness.rerender();

        assert.equal(atTab.defaultPrevented, true);
        assert.equal(harness.getQuestionInput().props.value, '@DEV ');
        assert.equal(harness.getListbox(), null, 'Picker must close after Tab completion of @DEV ');
        if (harness.inputDom.selectionCalls.length > 0) {
          assert.deepEqual(harness.inputDom.selectionCalls.at(-1), [5, 5]);
        }

        // 3. +a + Tab (single matching person "ali") -> "+ali ", cursor at end (5), picker closed
        harness.typeQuestion('+a', 2);
        assert.ok(harness.getListbox(), 'Typing +a must open the people picker');
        assert.equal(harness.getOptions().length, 1);

        harness.inputDom.selectionCalls = [];
        const plusTab = harness.pressKey('Tab');
        await flushAsync();
        harness.rerender();

        assert.equal(plusTab.defaultPrevented, true);
        assert.equal(harness.getQuestionInput().props.value, '+ali ');
        assert.equal(harness.getListbox(), null, 'Picker must close after Tab completion of +ali ');
        if (harness.inputDom.selectionCalls.length > 0) {
          assert.deepEqual(harness.inputDom.selectionCalls.at(-1), [5, 5]);
        }
      } finally {
        cleanup();
      }
    });

    it('test_k1_tokenize_question_targets_colors_known_person_green_and_unknown_person_plain', async () => {
      const targetsMod = await loadSrcModule('targets.js');
      const channels = [{ name: 'dev' }];
      const projects = [{ key: 'DEV', name: 'Development' }];
      const people = [{ username: 'ali' }, { username: 'ayse' }];

      const sentence = "add a task for +ali'ye and +veli in @DEV or #dev.";
      const segments = callTokenizerWithPeople(targetsMod, sentence, channels, projects, people);

      assert.equal(
        segments.map((s) => s.text).join(''),
        sentence,
        'tokenizeQuestionTargets must preserve every character without loss',
      );

      const aliSeg = segments.find((s) => s.text === '+ali');
      assert.ok(aliSeg, 'Known handle +ali must be tokenized as its own segment (excluding suffix)');
      assert.ok(
        aliSeg.color === 'green' || aliSeg.color === 'ok',
        `Known person +ali must be colored green, got "${aliSeg.color}"`,
      );

      const suffixSeg = segments.find((s) => s.text.startsWith("'ye"));
      assert.ok(suffixSeg, "Turkish apostrophe suffix 'ye must stay outside the +ali token");
      assert.equal(suffixSeg.color, null);

      // Unknown handle +veli must remain colorless (never red!)
      const redSegments = segments.filter((s) => s.color === 'red');
      assert.deepEqual(
        redSegments,
        [],
        'Unknown +username must be colorless, never colored red',
      );
      for (const seg of segments) {
        if (seg.text.includes('+veli')) {
          assert.equal(
            seg.color,
            null,
            `Unknown person +veli must have color: null, got "${seg.color}"`,
          );
        }
      }

      // Trailing '.', '-', '_' are not part of a +username handle (C2)
      const trailingText = 'ping +ali. and +ayse- now';
      const trailingSegs = callTokenizerWithPeople(
        targetsMod,
        trailingText,
        channels,
        projects,
        ['ali', 'ayse'],
      );
      assert.equal(trailingSegs.map((s) => s.text).join(''), trailingText);
      const aliDotSeg = trailingSegs.find((s) => s.text === '+ali');
      const ayseDashSeg = trailingSegs.find((s) => s.text === '+ayse');
      assert.ok(aliDotSeg && (aliDotSeg.color === 'green' || aliDotSeg.color === 'ok'));
      assert.ok(ayseDashSeg && (ayseDashSeg.color === 'green' || ayseDashSeg.color === 'ok'));

      // In Chat UI, typing an unknown +veli must not display the red unknown-target warning
      const { harness, cleanup } = await mountChatWithMockBackend({
        channels,
        projects,
        people,
      });
      try {
        harness.typeQuestion('tell +veli on Slack: hello');
        const html = harness.toHtml();
        assert.equal(
          html.includes('A red name is not in your list'),
          false,
          'Unknown +username must not trigger the red unrecognized-target warning in Chat',
        );
      } finally {
        cleanup();
      }
    });
  });

  describe('K2: Wrapped ArrowUp/ArrowDown navigation, Tab/Enter parity, Escape close, and mobile tap', () => {
    it('test_k2_arrow_up_down_wrap_around_and_tab_and_enter_select_identical_item', async () => {
      const people = [{ username: 'ali' }, { username: 'ayse' }, { username: 'azra' }];

      // Run 1: navigate with wrapping and select via Tab
      const runTab = await mountChatWithMockBackend({ people });
      // Run 2: perform identical navigation and select via Enter
      const runEnter = await mountChatWithMockBackend({ people });

      try {
        for (const { harness } of [runTab, runEnter]) {
          harness.typeQuestion('+a', 2);
          let options = harness.getOptions();
          assert.equal(options.length, 3, 'Expected 3 matching people for +a');
          assert.equal(options[0].props['aria-selected'], true);

          // ArrowDown: 0 -> 1 -> 2 -> wraps to 0
          assert.equal(harness.pressKey('ArrowDown').defaultPrevented, true);
          assert.equal(harness.getOptions()[1].props['aria-selected'], true);

          assert.equal(harness.pressKey('ArrowDown').defaultPrevented, true);
          assert.equal(harness.getOptions()[2].props['aria-selected'], true);

          assert.equal(harness.pressKey('ArrowDown').defaultPrevented, true);
          assert.equal(
            harness.getOptions()[0].props['aria-selected'],
            true,
            'ArrowDown from last option must wrap around to index 0',
          );

          // ArrowUp from 0 -> wraps to 2 -> 1 ("ayse")
          assert.equal(harness.pressKey('ArrowUp').defaultPrevented, true);
          assert.equal(
            harness.getOptions()[2].props['aria-selected'],
            true,
            'ArrowUp from index 0 must wrap around to last option',
          );

          assert.equal(harness.pressKey('ArrowUp').defaultPrevented, true);
          options = harness.getOptions();
          assert.equal(options[1].props['aria-selected'], true);
        }

        const tabRes = runTab.harness.pressKey('Tab');
        const enterRes = runEnter.harness.pressKey('Enter');

        assert.equal(tabRes.defaultPrevented, true);
        assert.equal(enterRes.defaultPrevented, true);

        const tabValue = runTab.harness.getQuestionInput().props.value;
        const enterValue = runEnter.harness.getQuestionInput().props.value;

        assert.equal(tabValue, '+ayse ');
        assert.equal(
          tabValue,
          enterValue,
          'Tab and Enter must select the exact same highlighted item',
        );
        assert.equal(runTab.harness.getListbox(), null);
        assert.equal(runEnter.harness.getListbox(), null);
      } finally {
        runTab.cleanup();
        runEnter.cleanup();
      }
    });

    it('test_k2_escape_closes_picker_without_altering_text_and_touch_tap_selects_option', async () => {
      const { harness, cleanup } = await mountChatWithMockBackend({
        channels: [{ name: 'dev' }, { name: 'genel' }],
        projects: [{ key: 'DEV', name: 'Development' }],
        people: [{ username: 'ali' }, { username: 'ayse' }],
      });

      try {
        // Escape closes open picker and keeps typed text untouched
        harness.typeQuestion('+a', 2);
        assert.ok(harness.getListbox(), 'Picker must be open before Escape');

        const escRes = harness.pressKey('Escape');
        assert.equal(escRes.defaultPrevented, true);
        assert.equal(harness.getListbox(), null, 'Escape must close the picker');
        assert.equal(
          harness.getQuestionInput().props.value,
          '+a',
          'Escape must not alter the typed fragment',
        );

        // Typing further re-opens the picker
        harness.typeQuestion('+ay', 3);
        assert.ok(harness.getListbox(), 'Continuing to type must re-open the picker');

        // Mobile / touch tap selects via option click handler (Yapılacaklar #7)
        const ayseOption = harness.getOptions()[0];
        assert.ok(ayseOption, 'Expected +ayse option to be rendered');
        assert.equal(
          typeof ayseOption.props.onClick,
          'function',
          'Option must keep onClick handler so touch taps on mobile select the item',
        );
        ayseOption.props.onClick({ preventDefault() {} });
        harness.rerender();

        assert.equal(harness.getQuestionInput().props.value, '+ayse ');
        assert.equal(harness.getListbox(), null, 'Touch tap selection must close the picker');

        // Desktop pointer mousedown also prevents blur and selects
        harness.typeQuestion('#d', 2);
        const devOption = harness.getOptions()[0];
        assert.ok(devOption);
        if (typeof devOption.props.onMouseDown === 'function') {
          let mouseDownPrevented = false;
          devOption.props.onMouseDown({
            preventDefault() {
              mouseDownPrevented = true;
            },
          });
          harness.rerender();
          assert.equal(mouseDownPrevented, true, 'onMouseDown must prevent input blur');
          assert.equal(harness.getQuestionInput().props.value, '#dev ');
          assert.equal(harness.getListbox(), null);
        }
      } finally {
        cleanup();
      }
    });
  });

  describe('K3: Plain-text + expressions never open the people picker', () => {
    it('test_k3_math_leading_plus_space_and_mid_word_plus_do_not_open_picker', async () => {
      const targetsMod = await loadSrcModule('targets.js');
      const { getActiveTargetQuery } = targetsMod;
      assert.equal(typeof getActiveTargetQuery, 'function');

      const nonTriggerCases = [
        ['2 + 2', [3, 4, 5]],
        ['+ ekle', [1, 2, 6]],
        ['a+ali', [2, 3, 5]],
        ['++ali', [2, 3, 5]],
        ['1+ali', [2, 3, 5]],
        ['+', [1]],
        ['user+ali@example.com', [5, 8, 20]],
      ];

      for (const [text, cursors] of nonTriggerCases) {
        for (const cursor of cursors) {
          assert.equal(
            getActiveTargetQuery(text, cursor),
            null,
            `getActiveTargetQuery("${text}", ${cursor}) must return null (plain text)`,
          );
        }
      }

      // Valid + triggers must still be detected when not preceded by letter/digit/+ and followed by username char
      const validStart = getActiveTargetQuery('+a', 2);
      assert.ok(validStart, '"+a" at start of text must open the people picker');
      assert.equal(validStart.query, 'a');

      const validAfterSpace = getActiveTargetQuery('tell +al', 8);
      assert.ok(validAfterSpace, '"tell +al" after whitespace must open the people picker');
      assert.equal(validAfterSpace.query, 'al');

      // Verify in full <Chat /> component that "2 + 2", "+ ekle", and "a+ali" never open the picker
      const { harness, cleanup } = await mountChatWithMockBackend({
        people: [{ username: 'ali' }, { username: 'ayse' }, { username: 'ekle' }],
      });

      try {
        for (const [text, cursor] of [
          ['2 +', 3],
          ['2 + ', 4],
          ['2 + 2', 5],
          ['+', 1],
          ['+ ', 2],
          ['+ ekle', 6],
          ['a+a', 3],
          ['a+ali', 5],
          ['++ali', 5],
        ]) {
          harness.typeQuestion(text, cursor);
          assert.equal(
            harness.getListbox(),
            null,
            `Picker must NOT open in Chat for "${text}" at cursor ${cursor}`,
          );
        }
      } finally {
        cleanup();
      }

      // Verify tokenizer treats "2 + 2", "+ ekle", "a+ali", and "++ali" as plain colorless text
      const plainSentence = '2 + 2 ve + ekle ile a+ali ++ali';
      const segs = callTokenizerWithPeople(
        targetsMod,
        plainSentence,
        [{ name: 'dev' }],
        [{ key: 'DEV' }],
        [{ username: 'ali' }, { username: 'ekle' }],
      );
      assert.equal(segs.map((s) => s.text).join(''), plainSentence);
      assert.ok(
        segs.every((s) => s.color === null),
        'Plain-text + expressions must remain completely colorless',
      );
    });
  });

  describe('K4: Single space before existing space and mid-sentence selection preserves surrounding text', () => {
    it('test_k4_selection_before_existing_space_produces_no_double_space_and_preserves_sentence', async () => {
      const targetsMod = await loadSrcModule('targets.js');
      const { applyTargetSelection } = targetsMod;
      assert.equal(typeof applyTargetSelection, 'function');

      // Pure helper assertions: existing space right after active query -> no double space
      assert.equal(
        applyTargetSelection('#d ', 'dev', 2),
        '#dev ',
        'Selecting #dev before a trailing space must not produce a double space',
      );
      assert.equal(
        applyTargetSelection('merhaba #d dünya', 'dev', 10),
        'merhaba #dev dünya',
        'Mid-sentence #channel selection must preserve prefix and suffix without double space',
      );
      assert.equal(
        applyTargetSelection('open tasks in @D please', 'DEV', 16),
        'open tasks in @DEV please',
        'Mid-sentence @KEY selection must preserve prefix and suffix without double space',
      );
      assert.equal(
        applyTargetSelection('add a task for +a in @DEV: Fix check', 'ali', 17),
        'add a task for +ali in @DEV: Fix check',
        'Mid-sentence +username selection must preserve rest of command without double space',
      );

      // Mid-sentence without pre-existing space still inserts exactly one separating space
      assert.equal(
        applyTargetSelection('#dözetle', 'dev', 2),
        '#dev özetle',
        'Mid-sentence selection without following space must insert one space and preserve suffix',
      );

      // Full <Chat /> interactive Tab selection in the middle of a sentence with trailing space
      const { harness, cleanup } = await mountChatWithMockBackend({
        channels: [{ name: 'dev' }],
        projects: [{ key: 'DEV', name: 'Development' }],
        people: [{ username: 'ali' }],
      });

      try {
        harness.typeQuestion('add a task for +a in @DEV: Fix refund limit', 17);
        assert.ok(harness.getListbox(), 'Picker must open for mid-sentence +a at cursor 17');

        const tabRes = harness.pressKey('Tab');
        await flushAsync();
        harness.rerender();

        assert.equal(tabRes.defaultPrevented, true);
        const updatedValue = harness.getQuestionInput().props.value;
        assert.equal(
          updatedValue,
          'add a task for +ali in @DEV: Fix refund limit',
          'Chat Tab selection must not create a double space and must preserve the rest of the sentence',
        );
        assert.equal(updatedValue.includes('  '), false, 'Double spaces must never be produced');
        assert.equal(harness.getListbox(), null, 'Picker must close after mid-sentence selection');

        if (harness.inputDom.selectionCalls.length > 0) {
          const [selStart, selEnd] = harness.inputDom.selectionCalls.at(-1);
          assert.equal(selStart, selEnd);
          assert.ok(
            selStart === 19 || selStart === 20,
            `Cursor after "+ali" in mid-sentence should sit right after "+ali" or its space (19 or 20), got ${selStart}`,
          );
        }
      } finally {
        cleanup();
      }
    });
  });

  describe('K5: Adding a fake fourth source (repo:) works without changing keyboard or selection code', () => {
    it('test_k5_adding_fake_fourth_repo_source_to_table_works_with_keyboard_and_selection_unchanged', async () => {
      const discovered = await discoverSourceTable();
      assert.ok(discovered, 'Target picker source table must be exported for extensibility');

      const targetsMod = await loadSrcModule('targets.js');
      const pickerMod = await loadSrcModule('components/TargetPicker.jsx');
      const TargetPicker = pickComponent(pickerMod, ['TargetPicker']);

      let repoLoadCount = 0;
      // Strictly the 8 fields specified in the card:
      // { trigger, load, filter, label, value, ariaLabel, testId, emptyText }
      const fakeRepoSource = {
        trigger: 'repo:',
        load: async () => {
          repoLoadCount += 1;
          return [{ name: 'agent-stack' }, { name: 'api-gateway' }, { name: 'docs-site' }];
        },
        filter: (items, query = '') => {
          const raw = String(query || '');
          const q = (raw.startsWith('repo:') ? raw.slice(5) : raw).toLowerCase();
          return (Array.isArray(items) ? items : []).filter((item) => {
            const name = typeof item === 'string' ? item : item?.name || '';
            return name.toLowerCase().startsWith(q);
          });
        },
        label: (item) => (typeof item === 'string' ? item : item?.name || ''),
        value: (item) => (typeof item === 'string' ? item : item?.name || ''),
        ariaLabel: 'Repositories',
        testId: 'repo-picker',
        emptyText: 'No repositories found.',
      };

      await withExtraSource(discovered, fakeRepoSource, async (extendedSources) => {
        // 1. Active query detection for multi-character trigger "repo:"
        let activeRepo = targetsMod.getActiveTargetQuery('check repo:a', 12);
        if (!activeRepo) {
          activeRepo = targetsMod.getActiveTargetQuery('check repo:a', 12, extendedSources);
        }
        assert.ok(
          activeRepo,
          'getActiveTargetQuery must detect a fourth source ("repo:") added to the source table',
        );
        assert.equal(activeRepo.query, 'a');
        assert.equal(activeRepo.start, 6);
        assert.equal(activeRepo.end, 12);

        // 2. Selection application for "repo:" (single space & no double space)
        let appliedRepo = targetsMod.applyTargetSelection('check repo:ag', 'agent-stack', 13);
        if (appliedRepo === 'check repo:ag') {
          appliedRepo = targetsMod.applyTargetSelection(
            'check repo:ag',
            'agent-stack',
            13,
            extendedSources,
          );
        }
        assert.equal(appliedRepo, 'check repo:agent-stack ');

        let appliedMidRepo = targetsMod.applyTargetSelection(
          'check repo:ag branch',
          'agent-stack',
          13,
        );
        if (appliedMidRepo === 'check repo:ag branch') {
          appliedMidRepo = targetsMod.applyTargetSelection(
            'check repo:ag branch',
            'agent-stack',
            13,
            extendedSources,
          );
        }
        assert.equal(appliedMidRepo, 'check repo:agent-stack branch');

        // 3. TargetPicker empty state for "repo:" uses its emptyText, ariaLabel, and testId
        const emptyRepoHtml = decodeHtmlEntities(
          renderToStaticMarkup(
            React.createElement(TargetPicker, {
              open: true,
              source: fakeRepoSource,
              sources: extendedSources,
              trigger: 'repo:',
              items: [],
              hasAnyItems: false,
              query: 'z',
              highlightedIndex: 0,
              onSelect: () => {},
            }),
          ),
        );
        assert.ok(emptyRepoHtml.includes('No repositories found.'));
        assert.ok(emptyRepoHtml.includes('aria-label="Repositories"'));
        assert.ok(emptyRepoHtml.includes('data-testid="repo-picker"'));

        // 4. Full <Chat /> keyboard navigation (ArrowDown, Tab, Escape) with the 4th source
        const { harness, cleanup } = await mountChatWithMockBackend(
          {},
          { sources: extendedSources, targetSources: extendedSources },
        );

        try {
          assert.ok(
            repoLoadCount >= 1,
            'Chat must invoke load() on the fourth source from the source table',
          );

          harness.typeQuestion('check repo:a', 12);
          const listbox = harness.getListbox();
          assert.ok(listbox, 'Typing "check repo:a" must open the picker for the 4th source');
          assert.equal(listbox.props['aria-label'], 'Repositories');
          assert.equal(listbox.props['data-testid'], 'repo-picker');

          const options = harness.getOptions();
          assert.equal(
            options.length,
            2,
            'Expected "agent-stack" and "api-gateway" to match "repo:a"',
          );

          // Navigate down to 2nd option ("api-gateway") and complete with Tab
          harness.inputDom.selectionCalls = [];
          assert.equal(harness.pressKey('ArrowDown').defaultPrevented, true);
          assert.equal(harness.getOptions()[1].props['aria-selected'], true);

          const tabRes = harness.pressKey('Tab');
          await flushAsync();
          harness.rerender();

          assert.equal(tabRes.defaultPrevented, true);
          const expectedText = 'check repo:api-gateway ';
          assert.equal(harness.getQuestionInput().props.value, expectedText);
          assert.equal(
            harness.getListbox(),
            null,
            'Picker must close after multi-character trigger selection (proving cursor moved past "repo:api-gateway ")',
          );
          if (harness.inputDom.selectionCalls.length > 0) {
            assert.deepEqual(harness.inputDom.selectionCalls.at(-1), [
              expectedText.length,
              expectedText.length,
            ]);
          }
        } finally {
          cleanup();
        }
      });
    });
  });

  describe('K6: People picker displays only username even if server sends extra fields', () => {
    it('test_k6_people_picker_renders_only_username_and_strips_extra_server_fields_and_xss', async () => {
      const serverPeopleWithExtraFields = [
        {
          username: 'ali',
          name: 'Ali Kaya',
          display_name: 'Ali Kaya',
          email: 'ali.private@example.com',
          role: 'admin',
          id: 101,
          account_id: 'acc-EXAMPLE-101',
          slack_user_id: 'U0EXAMPLE101',
          jira_account_id: 'jira-EXAMPLE-101',
          slack_linked: true,
          jira_linked: true,
        },
        {
          username: 'ayse',
          name: 'Ayşe Demir',
          display_name: 'Ayşe Demir',
          email: 'ayse.private@example.com',
          role: 'user',
          id: 102,
          account_id: 'acc-EXAMPLE-102',
          slack_user_id: 'U0EXAMPLE102',
          jira_account_id: 'jira-EXAMPLE-102',
          slack_linked: false,
          jira_linked: true,
        },
      ];

      const forbiddenLeakStrings = [
        'Ali Kaya',
        'Ayşe Demir',
        'ali.private@example.com',
        'ayse.private@example.com',
        'admin',
        'acc-EXAMPLE-101',
        'acc-EXAMPLE-102',
        'U0EXAMPLE101',
        'U0EXAMPLE102',
        'jira-EXAMPLE-101',
        'jira-EXAMPLE-102',
      ];

      // 1. End-to-end check inside <Chat /> when GET /api/people/handles returns extra fields
      const { harness, cleanup } = await mountChatWithMockBackend({
        people: serverPeopleWithExtraFields,
      });

      try {
        harness.typeQuestion('+a', 2);
        const listbox = harness.getListbox();
        assert.ok(listbox, 'People picker must open for +a');

        const listboxHtml = decodeHtmlEntities(renderToStaticMarkup(listbox));
        assert.ok(listboxHtml.includes('ali'), 'People picker must display username "ali"');
        assert.ok(listboxHtml.includes('ayse'), 'People picker must display username "ayse"');

        for (const forbidden of forbiddenLeakStrings) {
          assert.equal(
            listboxHtml.includes(forbidden),
            false,
            `People picker must NEVER render extra server field value "${forbidden}" in HTML: ${listboxHtml}`,
          );
        }
      } finally {
        cleanup();
      }

      // 2. Direct <TargetPicker /> check with extra fields and XSS payload escaping
      const discovered = await discoverSourceTable();
      const plusSource = discovered?.entries.find((e) => e.trigger === '+');
      const pickerMod = await loadSrcModule('components/TargetPicker.jsx');
      const TargetPicker = pickComponent(pickerMod, ['TargetPicker']);

      const rawPickerHtml = renderToStaticMarkup(
        React.createElement(TargetPicker, {
          open: true,
          source: plusSource,
          trigger: '+',
          kind: 'people',
          items: [
            ...serverPeopleWithExtraFields,
            { username: 'bad<script>alert(1)</script>', name: 'Mallory <img src=x onerror=alert(2)>' },
          ],
          people: serverPeopleWithExtraFields,
          hasAnyItems: true,
          query: '',
          highlightedIndex: 0,
          onSelect: () => {},
        }),
      );

      assert.equal(/<script\b/i.test(rawPickerHtml), false, 'Raw <script> must never appear in picker HTML');
      assert.equal(/<img\b/i.test(rawPickerHtml), false, 'Raw <img> must never appear in picker HTML');
      for (const forbidden of forbiddenLeakStrings) {
        assert.equal(
          decodeHtmlEntities(rawPickerHtml).includes(forbidden),
          false,
          `TargetPicker for + must omit extra field "${forbidden}"`,
        );
      }
    });
  });

  describe('K7: Tab when picker is closed does not trap focus in the question box', () => {
    it('test_k7_tab_does_not_prevent_default_when_picker_is_closed_or_on_shift_tab', async () => {
      const { harness, cleanup } = await mountChatWithMockBackend({
        channels: [{ name: 'dev' }, { name: 'genel' }],
        projects: [{ key: 'DEV', name: 'Development' }],
        people: [{ username: 'ali' }, { username: 'ayse' }],
      });

      try {
        // 1. Empty question box -> picker closed -> Tab allows normal focus change
        assert.equal(harness.getListbox(), null);
        assert.equal(
          harness.pressKey('Tab').defaultPrevented,
          false,
          'Tab on empty input must not call preventDefault()',
        );

        // 2. Plain text and plain-text "+" -> picker closed -> Tab allows normal focus change
        for (const plain of ['merhaba dünya', '2 + 2', '+ ekle', 'a+ali']) {
          harness.typeQuestion(plain);
          assert.equal(harness.getListbox(), null);
          const res = harness.pressKey('Tab');
          assert.equal(
            res.defaultPrevented,
            false,
            `Tab when picker is closed on "${plain}" must not call preventDefault()`,
          );
          assert.equal(harness.getQuestionInput().props.value, plain);
        }

        // 3. After completing "#d" with Tab -> picker closes -> next Tab moves focus normally
        harness.typeQuestion('#d', 2);
        assert.ok(harness.getListbox());
        assert.equal(harness.pressKey('Tab').defaultPrevented, true);
        assert.equal(harness.getQuestionInput().props.value, '#dev ');
        assert.equal(harness.getListbox(), null);

        const secondTab = harness.pressKey('Tab');
        assert.equal(
          secondTab.defaultPrevented,
          false,
          'Once selection closes the picker, pressing Tab again must allow focus to leave the input',
        );

        // 4. After closing open picker with Escape -> Tab moves focus normally without completing
        harness.typeQuestion('#d', 2);
        assert.ok(harness.getListbox());
        assert.equal(harness.pressKey('Escape').defaultPrevented, true);
        assert.equal(harness.getListbox(), null);

        const tabAfterEsc = harness.pressKey('Tab');
        assert.equal(
          tabAfterEsc.defaultPrevented,
          false,
          'After Escape dismisses the picker, Tab must allow normal focus movement',
        );
        assert.equal(
          harness.getQuestionInput().props.value,
          '#d',
          'Tab while picker is dismissed must not auto-complete "#d"',
        );

        // 5. Shift+Tab must NEVER be intercepted, even while the picker is open (Yapılacaklar #2)
        harness.typeQuestion('+a', 2);
        assert.ok(harness.getListbox(), 'Picker must be open for Shift+Tab test');
        const shiftTabOpen = harness.pressKey('Tab', { shiftKey: true });
        assert.equal(
          shiftTabOpen.defaultPrevented,
          false,
          'Shift+Tab must never call preventDefault(), even when the picker is open',
        );
        assert.equal(
          harness.getQuestionInput().props.value,
          '+a',
          'Shift+Tab must not trigger item completion',
        );
      } finally {
        cleanup();
      }
    });
  });

  describe('K8: Module integrity, zero new dependencies, pure targets.js, and theme CSS rules', () => {
    it('test_k8_architecture_invariants_pure_targets_no_new_deps_and_theme_css_tokens', async () => {
      // 1. Zero new dependencies in web/package.json (01-ORTAK-KURALLAR.md)
      const pkg = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'package.json'), 'utf8'));
      assert.deepEqual(
        Object.keys(pkg.dependencies || {}).sort(),
        ['react', 'react-dom'],
        'No new runtime dependencies may be added to web/package.json',
      );
      assert.deepEqual(
        Object.keys(pkg.devDependencies || {}).sort(),
        [
          '@eslint/js',
          '@playwright/test',
          '@types/react',
          '@types/react-dom',
          '@vitejs/plugin-react',
          'eslint',
          'eslint-plugin-react-hooks',
          'eslint-plugin-react-refresh',
          'globals',
          'vite',
        ],
        'No unauthorized devDependencies may be added to web/package.json',
      );

      // 2. targets.js stays pure JS (no React/JSX imports, no window/document globals) and keeps S5-06 exports
      const targetsRaw = fs.readFileSync(path.join(SRC_DIR, 'targets.js'), 'utf8');
      assert.equal(
        /from\s+['"]react(?:-dom)?['"]|\.jsx['"]/.test(targetsRaw),
        false,
        'web/src/targets.js must not import React or .jsx files',
      );
      assert.equal(
        /\b(?:window|document)\./.test(stripJsComments(targetsRaw)),
        false,
        'web/src/targets.js must not access window or document',
      );

      const targetsMod = await loadSrcModule('targets.js');
      for (const expectedExport of [
        'TARGET_PICKER_HINT',
        'EMPTY_CHANNELS_MESSAGE',
        'EMPTY_PROJECTS_MESSAGE',
        'JIRA_KEY_PATTERN',
        'normalizeProjectList',
        'filterProjects',
        'getActiveTargetQuery',
        'applyTargetSelection',
        'appendTargetChip',
        'tokenizeQuestionTargets',
        'formatSourceMeta',
      ]) {
        assert.ok(
          expectedExport in targetsMod,
          `web/src/targets.js must preserve existing export "${expectedExport}" so existing tests pass unchanged`,
        );
      }

      // 3. No raw color literals outside web/src/theme.css across stylesheets and S6-24 UI files
      const cssFiles = walkFiles(
        SRC_DIR,
        (fullPath, name) =>
          name.endsWith('.css') && path.resolve(fullPath) !== path.resolve(THEME_CSS_PATH),
      );
      const s624Files = [
        path.join(SRC_DIR, 'targets.js'),
        path.join(COMPONENTS_DIR, 'TargetPicker.jsx'),
        path.join(PAGES_DIR, 'Chat.jsx'),
      ];

      const hexRe = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-zA-Z_-])/g;
      const funcRe = /\b(?:rgba?|hsla?)\s*\(/gi;
      const colorViolations = [];

      for (const file of [...cssFiles, ...s624Files]) {
        const raw = fs.readFileSync(file, 'utf8');
        const stripped = file.endsWith('.css') ? stripCssComments(raw) : stripJsComments(raw);
        const rel = path.relative(WEB_DIR, file);
        for (const m of stripped.matchAll(hexRe)) colorViolations.push(`${rel}: ${m[0]}`);
        for (const m of stripped.matchAll(funcRe)) colorViolations.push(`${rel}: ${m[0]}`);
      }

      assert.deepEqual(
        colorViolations,
        [],
        `Stylesheets and S6-24 components must use theme.css variables, never raw color literals:\n${colorViolations.join('\n')}`,
      );

      // 4. Green token highlight class is styled in index.css when known +person produces a color
      const sampleGreenSeg = callTokenizerWithPeople(
        targetsMod,
        '+ali',
        [],
        [],
        [{ username: 'ali' }],
      ).find((s) => s.text === '+ali');
      if (sampleGreenSeg?.color) {
        const indexCss = stripCssComments(
          fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8'),
        );
        assert.ok(
          indexCss.includes(`.channel-token-${sampleGreenSeg.color}`) ||
            indexCss.includes(`.target-token-${sampleGreenSeg.color}`),
          `index.css must define a token highlight rule for color "${sampleGreenSeg.color}"`,
        );
      }

      // 5. No unsafe HTML injection APIs or storage leaks in src
      const jsFiles = walkFiles(
        SRC_DIR,
        (_full, name) => /\.jsx?$/.test(name) && !PREVIEW_FILENAMES.has(name),
      );
      for (const file of jsFiles) {
        const stripped = stripJsComments(fs.readFileSync(file, 'utf8'));
        assert.equal(
          /dangerouslySetInnerHTML|\.\s*innerHTML\s*=|\.\s*outerHTML\s*=|document\.write\s*\(|\beval\s*\(/.test(
            stripped,
          ),
          false,
          `Unsafe HTML injection API must not be used in ${path.relative(WEB_DIR, file)}`,
        );
      }

      for (const file of [...s624Files, path.join(SRC_DIR, 'api.js')]) {
        const stripped = stripJsComments(fs.readFileSync(file, 'utf8'));
        assert.equal(
          /\blocalStorage\b|\bsessionStorage\b/.test(stripped),
          false,
          `${path.relative(WEB_DIR, file)} must not store data in localStorage or sessionStorage`,
        );
      }
    });
  });
});
