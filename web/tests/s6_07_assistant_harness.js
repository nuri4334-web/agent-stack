// Shared Assistant harness for the S6-07 tests: copied from s6_05.test.js (no jsdom; fake window, fake server).
/* eslint-disable no-unused-vars */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';


const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(TESTS_DIR, '..');
const SRC_DIR = path.join(WEB_DIR, 'src');
const INDEX_CSS_PATH = path.join(SRC_DIR, 'index.css');

const ACTION_ID_1 = '9f2c0000111122223333444455556666';
const FUTURE_EXPIRES_AT = '2099-12-31T23:59:59+00:00';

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
  if (!mod) return null;
  for (const name of preferredNames) {
    if (typeof mod[name] === 'function') return mod[name];
  }
  if (typeof mod.default === 'function') return mod.default;
  for (const [key, value] of Object.entries(mod)) {
    if (/^[A-Z]/.test(key) && typeof value === 'function') return value;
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

function stripTags(html) {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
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
async function flushAsync(ticks = 10) {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

function makeAction(overrides = {}) {
  return {
    id: ACTION_ID_1,
    kind: 'jira_task',
    origin: 'command',
    status: 'pending',
    created_at: '2026-12-08T10:00:00+00:00',
    expires_at: FUTURE_EXPIRES_AT,
    title: 'Add this task to Jira?',
    fields: [
      { label: 'Project', value: 'DEV' },
      { label: 'Assignee', value: 'ali' },
      { label: 'Title', value: 'Fix refund limit check' },
    ],
    diff: null,
    warnings: [],
    can_approve: true,
    ...overrides,
  };
}
function elementVisibleText(node) {
  const parts = [];
  (function collect(curr) {
    if (curr === null || curr === undefined || typeof curr === 'boolean') return;
    if (typeof curr === 'string' || typeof curr === 'number') {
      parts.push(String(curr));
      return;
    }
    if (Array.isArray(curr)) {
      for (const item of curr) collect(item);
      return;
    }
    if (typeof curr === 'object' && curr.props && curr.props.children !== undefined) {
      collect(curr.props.children);
    }
  })(node);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Lightweight Node VDOM + React 19 hook harness for testing `<ActionCard />`,
 * `<Chat />`, and `<Security />` interactively without jsdom.
 */
function createComponentHarness(Component, initialProps = {}) {
  const internals =
    React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  assert.ok(internals, 'React 19 client internals must be available');

  let currentProps = initialProps;
  const instances = new Map();
  let pendingEffects = [];
  let stateDirty = false;
  let tree = null;

  const inputDom = {
    value: '',
    selectionStart: 0,
    selectionEnd: 0,
    focused: false,
    focus() {
      this.focused = true;
    },
    blur() {
      this.focused = false;
    },
    setSelectionRange(start, end = start) {
      this.selectionStart = start;
      this.selectionEnd = end;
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
    let effectIdx = 0;

    const stateHook = (initial) => {
      const i = hookIdx;
      hookIdx += 1;
      if (!(i in record.hooks)) {
        record.hooks[i] = typeof initial === 'function' ? initial() : initial;
      }
      const setter = (next) => {
        const prevVal = record.hooks[i];
        const nextVal = typeof next === 'function' ? next(prevVal) : next;
        if (!Object.is(prevVal, nextVal)) {
          record.hooks[i] = nextVal;
          stateDirty = true;
        }
      };
      return [record.hooks[i], setter];
    };

    const reducerHook = (reducer, initArg, init) => {
      const i = hookIdx;
      hookIdx += 1;
      if (!(i in record.hooks)) {
        record.hooks[i] = typeof init === 'function' ? init(initArg) : initArg;
      }
      const dispatch = (action) => {
        const prevVal = record.hooks[i];
        const nextVal = reducer(prevVal, action);
        if (!Object.is(prevVal, nextVal)) {
          record.hooks[i] = nextVal;
          stateDirty = true;
        }
      };
      return [record.hooks[i], dispatch];
    };

    const refHook = (initial) => {
      const i = hookIdx;
      hookIdx += 1;
      if (!(i in record.hooks)) {
        record.hooks[i] = { current: initial };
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
      const i = effectIdx;
      effectIdx += 1;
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
      if (!(i in record.hooks)) {
        record.hooks[i] = `:h${i}:`;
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
      if (props && props.children !== undefined) {
        const fragChildren = renderVNode(props.children, `${treePath}.frag`, activeKeys);
        const fragArgs = Array.isArray(fragChildren) ? fragChildren : [fragChildren];
        return React.cloneElement(node, undefined, ...fragArgs);
      }
      return node;
    }

    if (type && typeof type === 'object') {
      if (type.type) {
        return renderVNode({ ...node, type: type.type }, treePath, activeKeys);
      }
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
      stateDirty = false;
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
    } while (stateDirty && guard < 10);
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

  function getButtons() {
    return findAll((n) => n.type === 'button').map((btn) => ({
      node: btn,
      text: elementVisibleText(btn),
      disabled: Boolean(btn.props?.disabled),
    }));
  }

  function findButtonByText(labelOrRegex) {
    const buttons = getButtons();
    if (typeof labelOrRegex === 'string') {
      return buttons.find((b) => b.text === labelOrRegex) || null;
    }
    return buttons.find((b) => labelOrRegex.test(b.text)) || null;
  }

  function getAnchors() {
    return findAll((n) => n.type === 'a');
  }

  function typeAndSubmitQuestion(questionText) {
    const inputs = findAll(
      (n) => n.type === 'textarea' && n.props?.['aria-label'] === 'Your question',
    );
    assert.equal(inputs.length, 1, 'Expected Chat question input');
    inputDom.value = questionText;
    inputDom.selectionStart = questionText.length;
    inputDom.selectionEnd = questionText.length;
    inputs[0].props.onChange({
      target: inputDom,
      currentTarget: inputDom,
      preventDefault() {},
    });
    rerender();

    const forms = findAll((n) => n.type === 'form');
    assert.ok(forms.length >= 1, 'Expected Chat form');
    forms[0].props.onSubmit({ preventDefault() {} });
    rerender();
  }

  function toRawHtml() {
    if (!tree) return '';
    const wrapper = Array.isArray(tree)
      ? React.createElement(React.Fragment, null, ...tree)
      : tree;
    return renderToStaticMarkup(wrapper);
  }

  function toDecodedHtml() {
    return decodeHtmlEntities(toRawHtml());
  }

  function toText() {
    return stripTags(toRawHtml());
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
    rerender,
    findAll,
    getButtons,
    findButtonByText,
    getAnchors,
    typeAndSubmitQuestion,
    inputDom,
    toRawHtml,
    toDecodedHtml,
    toText,
    unmount,
  };
}

function withRafPolyfill() {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  if (typeof globalThis.requestAnimationFrame !== 'function') {
    globalThis.requestAnimationFrame = (cb) => {
      Promise.resolve().then(() => cb(0));
      return 1;
    };
  }
  if (typeof globalThis.cancelAnimationFrame !== 'function') {
    globalThis.cancelAnimationFrame = () => {};
  }
  return () => {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
  };
}

function makeFetchResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => {
      if (status === 204 || body === undefined) {
        throw new SyntaxError('Unexpected end of JSON input');
      }
      return body;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// S6-05 helpers: a fake browser (window, document, timers), a fake server, and mounting.
// ---------------------------------------------------------------------------------------------------------------------

const REFRESH_MS = 60000;

const USER = {
  username: 'ali',
  name: 'Ali Kaya',
  role: 'user',
  slack_linked: true,
  jira_linked: true,
  github_linked: false,
};
const ADMIN = { ...USER, username: 'admin', name: 'Admin', role: 'admin' };


function makeNotification(overrides = {}) {
  return {
    id: 7,
    kind: 'mentioned',
    source: 'slack',
    label: 'Deniz Test mentioned you in #dev',
    question: '#dev What did Deniz Test ask me?',
    ref: 'C123:1712345678.000100',
    created_at: '2026-12-13T10:00:00+00:00',
    ...overrides,
  };
}

function makeTask(overrides = {}) {
  return makeNotification({
    id: 8,
    kind: 'task_assigned',
    source: 'jira',
    label: 'You have a new task: DEV-11',
    question: '@DEV What do I need to do for DEV-11?',
    ref: 'DEV-11',
    ...overrides,
  });
}

function makeSuggestion(overrides = {}) {
  return makeAction({
    origin: 'assistant',
    kind: 'slack_dm',
    title: 'Send this Slack message?',
    fields: [
      { label: 'To', value: 'ayse' },
      { label: 'Message', value: 'Message from ali via Agent Stack: the fix is deployed' },
    ],
    ...overrides,
  });
}

function makeFeed(notifications = [], suggestions = []) {
  return { notifications, suggestions };
}

const cleanups = [];
afterEach(() => {
  while (cleanups.length) {
    const fn = cleanups.pop();
    try {
      fn();
    } catch {
      // A cleanup must never hide the result of a test.
    }
  }
});

/** Installs a fake window / document / timers. Timers of REFRESH_MS are captured; every other delay runs for real. */
function installBrowserEnv({ pathname = '/' } = {}) {
  const timers = [];
  let nextId = 1000;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const saved = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  };

  const documentStub = {
    visibilityState: 'visible',
    hidden: false,
    listeners: [],
    addEventListener(type, fn) {
      this.listeners.push({ type, fn });
    },
    removeEventListener(type, fn) {
      this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn));
    },
  };

  const fakeSet = (kind, real) => (fn, ms, ...args) => {
    if (ms === REFRESH_MS) {
      const id = nextId;
      nextId += 1;
      timers.push({ id, fn, ms, kind, cleared: false, args });
      return id;
    }
    return real(fn, ms, ...args);
  };
  const fakeClear = (real) => (id) => {
    const t = timers.find((x) => x.id === id);
    if (t) t.cleared = true;
    else real(id);
  };
  const fakeSetInterval = fakeSet('interval', realSetInterval);
  const fakeSetTimeout = fakeSet('timeout', realSetTimeout);
  const fakeClearInterval = fakeClear(realClearInterval);
  const fakeClearTimeout = fakeClear(realClearTimeout);

  const windowStub = {
    document: documentStub,
    location: { pathname, search: '', hash: '', href: `http://localhost${pathname}` },
    history: { pushState() {}, replaceState() {} },
    innerWidth: 1024,
    addEventListener() {},
    removeEventListener() {},
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };

  Object.defineProperty(globalThis, 'window', { value: windowStub, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: documentStub, configurable: true, writable: true });
  globalThis.setInterval = fakeSetInterval;
  globalThis.clearInterval = fakeClearInterval;
  globalThis.setTimeout = fakeSetTimeout;
  globalThis.clearTimeout = fakeClearTimeout;

  const restore = () => {
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    for (const name of ['window', 'document']) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
    }
  };
  cleanups.push(restore);

  return {
    document: documentStub,
    timers,
    activeTimers: () => timers.filter((t) => !t.cleared),
    /** Runs the latest active refresh timer once (an interval stays; a timeout is used up). */
    async fireRefresh() {
      const active = timers.filter((t) => !t.cleared);
      assert.ok(active.length > 0, 'expected an active refresh timer of 60000 ms');
      const timer = active[active.length - 1];
      if (timer.kind === 'timeout') timer.cleared = true;
      await timer.fn(...timer.args);
      await flushAsync(40);
    },
    restore,
  };
}

/** A fake server. `feeds` is the list of GET /api/assistant/feed answers (the last one repeats). */
function installFakeServer({ feeds = [makeFeed()], actionHandler = null, dismissStatus = 204, extra = null } = {}) {
  const original = globalThis.fetch;
  const requests = [];
  let feedIndex = 0;

  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url), 'http://localhost:8000');
    const method = (options.method || 'GET').toUpperCase();
    const entry = { url: String(url), pathname: parsed.pathname, method, options };
    requests.push(entry);

    if (method === 'GET' && parsed.pathname === '/api/assistant/feed') {
      const item = feeds[Math.min(feedIndex, feeds.length - 1)];
      feedIndex += 1;
      if (item instanceof Error) throw item;
      if (item && item.response) return makeFetchResponse(item.response.status, item.response.body);
      return makeFetchResponse(200, item);
    }
    if (method === 'POST' && /^\/api\/assistant\/notifications\/[^/]+\/dismiss$/.test(parsed.pathname)) {
      return makeFetchResponse(dismissStatus, undefined);
    }
    if (parsed.pathname.startsWith('/api/actions') && typeof actionHandler === 'function') {
      return actionHandler(entry);
    }
    if (extra) {
      const answer = await extra(entry);
      if (answer) return answer;
    }
    if (method === 'GET' && parsed.pathname === '/api/channels') return makeFetchResponse(200, { channels: [{ name: 'dev' }] });
    if (method === 'GET' && parsed.pathname === '/api/jira/projects') return makeFetchResponse(200, { projects: [{ key: 'DEV', name: 'Development' }] });
    if (method === 'GET' && parsed.pathname === '/api/people/handles') return makeFetchResponse(200, { people: [{ username: 'ali' }] });
    if (method === 'GET' && parsed.pathname === '/api/github/repos') return makeFetchResponse(200, { repos: [] });
    return makeFetchResponse(404, { error: { code: 'NOT_FOUND', message: 'No such thing in this test.' } });
  };

  const restore = () => {
    globalThis.fetch = original;
  };
  cleanups.push(restore);
  return {
    requests,
    feedGets: () => requests.filter((r) => r.method === 'GET' && r.pathname === '/api/assistant/feed'),
    restore,
  };
}

function byTestId(harness, id) {
  return harness.findAll((n) => n.props && n.props['data-testid'] === id);
}

function clickEvent() {
  const event = {
    stopped: false,
    preventDefault() {},
    stopPropagation() {
      this.stopped = true;
    },
    target: {},
    currentTarget: {},
  };
  return event;
}

function pathTo(root, target) {
  const walk = (node, trail) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = walk(item, trail);
        if (found) return found;
      }
      return null;
    }
    if (node === target) return [...trail, node];
    if (node.props && node.props.children !== undefined) return walk(node.props.children, [...trail, node]);
    return null;
  };
  return walk(root, []);
}

/** Clicks `target`, then lets the click bubble up through the parents' onClick unless stopPropagation was called. */
function clickWithBubbling(harness, target) {
  const treeRoots = harness.findAll((n) => n.props && n.props['data-testid'] === 'assistant-panel');
  let trail = null;
  for (const start of treeRoots) {
    trail = pathTo(start, target);
    if (trail) break;
  }
  if (!trail) trail = [target];
  const event = clickEvent();
  for (let i = trail.length - 1; i >= 0; i -= 1) {
    const handler = trail[i].props?.onClick;
    if (typeof handler === 'function' && !trail[i].props?.disabled) {
      handler(event);
      if (event.stopped) break;
    }
  }
}

async function mountAssistant({ feeds, props = {}, actionHandler, dismissStatus, extra } = {}) {
  const mod = await loadSrcModule('components/Assistant.jsx');
  const Assistant = pickComponent(mod, ['Assistant']);
  assert.equal(typeof Assistant, 'function', 'components/Assistant.jsx must export Assistant');
  const env = installBrowserEnv();
  const server = installFakeServer({ feeds, actionHandler, dismissStatus, extra });
  const asked = [];
  const lost = [];
  const harness = createComponentHarness(Assistant, {
    currentUser: USER,
    onAskQuestion: (text) => asked.push(text),
    onSessionLost: () => lost.push(true),
    ...props,
  });
  cleanups.push(() => harness.unmount());
  harness.rerender();
  await flushAsync(40);
  harness.rerender();

  const api = {
    harness,
    env,
    server,
    asked,
    lost,
    async settle() {
      await flushAsync(40);
      harness.rerender();
    },
    robot() {
      const found = harness.findAll((n) => n.props && n.props['data-testid'] === 'assistant-robot');
      assert.equal(found.length, 1, 'expected exactly one element with data-testid="assistant-robot"');
      return found[0];
    },
    badge() {
      return byTestId(harness, 'assistant-badge');
    },
    panel() {
      return byTestId(harness, 'assistant-panel');
    },
    async open() {
      this.robot().props.onClick(clickEvent());
      await this.settle();
      assert.ok(this.panel().length >= 1, 'the panel must open when the robot is pressed');
    },
    text() {
      const panels = this.panel();
      return panels.length ? stripTags(renderToStaticMarkup(React.createElement(React.Fragment, null, ...panels))) : '';
    },
  };
  return api;
}

export { mountAssistant, makeNotification, makeTask, makeFeed, byTestId, clickWithBubbling, clickEvent, stripTags, decodeHtmlEntities, flushAsync };
