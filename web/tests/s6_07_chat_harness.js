// Shared Chat harness for the S6-07 tests: copied from s6_02b.test.js (Node VDOM + React 19 hooks, no jsdom).
import assert from 'node:assert/strict';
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

export { SAMPLE_USER, loadSrcModule, settle, mountChat, typeAndSettle, optionIds, createComponentHarness };
