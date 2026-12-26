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

function textOf(node) {
  return stripTags(renderToStaticMarkup(node));
}

// ---------------------------------------------------------------------------------------------------------------------
// The tests
// ---------------------------------------------------------------------------------------------------------------------

describe('S6-05: assistant robot, notifications panel and suggestions (screen)', () => {
  describe('assistant.js helpers', () => {
    it('test_helpers_refresh_every_60_seconds', async () => {
      const mod = await loadSrcModule('assistant.js');
      assert.equal(mod.FEED_REFRESH_MS, 60000);
    });

    it('test_helpers_feed_count_adds_notifications_and_suggestions', async () => {
      const { feedCount } = await loadSrcModule('assistant.js');
      assert.equal(typeof feedCount, 'function');
      assert.equal(feedCount(makeFeed()), 0);
      assert.equal(feedCount(makeFeed([makeNotification()])), 1);
      assert.equal(feedCount(makeFeed([], [makeSuggestion()])), 1);
      assert.equal(feedCount(makeFeed([makeNotification(), makeTask()], [makeSuggestion()])), 3);
      assert.equal(feedCount(makeFeed(Array.from({ length: 30 }, (_, i) => makeNotification({ id: i + 1 })), [makeSuggestion()])), 31);
    });

    it('test_helpers_feed_count_is_zero_for_a_missing_or_broken_feed', async () => {
      const { feedCount } = await loadSrcModule('assistant.js');
      for (const broken of [null, undefined, {}, { notifications: null }, { suggestions: 'x' }, 'text', 5]) {
        assert.equal(feedCount(broken), 0, `feedCount(${JSON.stringify(broken)})`);
      }
      assert.equal(feedCount({ notifications: [makeNotification()] }), 1);
      assert.equal(feedCount({ suggestions: [makeSuggestion(), makeSuggestion({ id: ACTION_ID_1 })] }), 2);
    });

    it('test_helpers_badge_text', async () => {
      const { badgeText } = await loadSrcModule('assistant.js');
      assert.equal(badgeText(0), '');
      assert.equal(badgeText(1), '1');
      assert.equal(badgeText(5), '5');
      assert.equal(badgeText(9), '9');
      assert.equal(badgeText(10), '9+');
      assert.equal(badgeText(11), '9+');
      assert.equal(badgeText(250), '9+');
    });
  });

  describe('api.js', () => {
    it('test_api_exports_the_two_calls_with_the_right_paths', async () => {
      const api = await loadSrcModule('api.js');
      assert.equal(typeof api.getAssistantFeed, 'function', 'api.js must export getAssistantFeed');
      assert.equal(typeof api.dismissAssistantNotification, 'function', 'api.js must export dismissAssistantNotification');
      const feed = makeFeed([makeNotification()], [makeSuggestion()]);
      const server = installFakeServer({ feeds: [feed] });

      const got = await api.getAssistantFeed();
      assert.deepEqual(got.notifications, feed.notifications);
      assert.deepEqual(got.suggestions, feed.suggestions);
      const get = server.requests[0];
      assert.equal(get.pathname, '/api/assistant/feed');
      assert.equal(get.method, 'GET');
      assert.equal(get.options.credentials, 'include');

      await api.dismissAssistantNotification(7);
      const post = server.requests[1];
      assert.equal(post.pathname, '/api/assistant/notifications/7/dismiss');
      assert.equal(post.method, 'POST');
      assert.equal(post.options.credentials, 'include');
      assert.equal(post.options.body, undefined, 'dismiss has no body');
    });

    it('test_api_errors_carry_the_status_and_a_401_is_recognizable', async () => {
      const api = await loadSrcModule('api.js');
      installFakeServer({
        feeds: [{ response: { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } } } }],
        dismissStatus: 404,
      });
      await assert.rejects(() => api.getAssistantFeed(), (err) => err.status === 401);
      await assert.rejects(() => api.dismissAssistantNotification(99), (err) => err.status === 404);
    });

    it('test_api_a_network_failure_is_an_error_not_an_empty_feed', async () => {
      const api = await loadSrcModule('api.js');
      installFakeServer({ feeds: [new TypeError('SECRET-NETWORK-DETAIL')] });
      await assert.rejects(() => api.getAssistantFeed(), (err) => !String(err.message).includes('SECRET-NETWORK-DETAIL'));
    });
  });

  describe('K6: the robot and its badge', () => {
    it('test_k6_robot_button_has_the_label_and_test_id', async () => {
      const mod = await loadSrcModule('components/Assistant.jsx');
      const Assistant = pickComponent(mod, ['Assistant']);
      const html = renderToStaticMarkup(
        React.createElement(Assistant, { currentUser: USER, onAskQuestion() {}, onSessionLost() {} }),
      );
      assert.match(html, /data-testid="assistant-robot"/);
      assert.match(html, /aria-label="Assistant"/);
      const robot = /<button[^>]*data-testid="assistant-robot"[^>]*>/.exec(html);
      assert.ok(robot, 'the robot must be a <button>');
      assert.match(robot[0], /aria-label="Assistant"/);
      assert.doesNotMatch(html, /data-testid="assistant-badge"/, 'no badge before anything is loaded');
    });

    it('test_k6_badge_is_hidden_at_zero', async () => {
      const a = await mountAssistant({ feeds: [makeFeed()] });
      assert.equal(a.robot().type, 'button');
      assert.equal(a.robot().props['aria-label'], 'Assistant');
      assert.equal(a.badge().length, 0);
    });

    it('test_k6_badge_counts_notifications_and_suggestions', async () => {
      const a = await mountAssistant({ feeds: [makeFeed([makeNotification(), makeTask()], [makeSuggestion()])] });
      assert.equal(a.badge().length, 1);
      assert.equal(textOf(a.badge()[0]), '3');
    });

    it('test_k6_badge_shows_9_plus_above_nine', async () => {
      const many = Array.from({ length: 12 }, (_, i) => makeNotification({ id: i + 1, ref: `C1:${i}` }));
      const a = await mountAssistant({ feeds: [makeFeed(many)] });
      assert.equal(textOf(a.badge()[0]), '9+');
      const nine = Array.from({ length: 9 }, (_, i) => makeNotification({ id: i + 1, ref: `C1:${i}` }));
      const b = await mountAssistant({ feeds: [makeFeed(nine)] });
      assert.equal(textOf(b.badge()[0]), '9');
    });

    it('test_k6_the_badge_follows_a_new_feed', async () => {
      const a = await mountAssistant({ feeds: [makeFeed([makeNotification()]), makeFeed([])] });
      assert.equal(textOf(a.badge()[0]), '1');
      await a.env.fireRefresh();
      a.harness.rerender();
      assert.equal(a.badge().length, 0);
    });
  });

  describe('K6: the panel', () => {
    it('test_k6_pressing_the_robot_opens_the_panel_with_the_notifications', async () => {
      const a = await mountAssistant({ feeds: [makeFeed([makeNotification(), makeTask()])] });
      await a.open();
      assert.equal(byTestId(a.harness, 'assistant-notification-7').length, 1);
      assert.equal(byTestId(a.harness, 'assistant-notification-8').length, 1);
      const text = a.text();
      assert.ok(text.includes('Deniz Test mentioned you in #dev'), text);
      assert.ok(text.includes('You have a new task: DEV-11'), text);
    });

    it('test_k6_pressing_the_robot_again_closes_the_panel', async () => {
      const a = await mountAssistant({ feeds: [makeFeed([makeNotification()])] });
      await a.open();
      a.robot().props.onClick(clickEvent());
      await a.settle();
      assert.equal(a.panel().length, 0);
    });

    it('test_k6_an_empty_feed_says_nothing_new', async () => {
      const a = await mountAssistant({ feeds: [makeFeed()] });
      await a.open();
      assert.ok(a.text().includes('Nothing new.'), a.text());
      assert.equal(byTestId(a.harness, 'action-card').length, 0);
    });

    it('test_k6_the_empty_state_is_not_shown_when_there_is_something', async () => {
      const a = await mountAssistant({ feeds: [makeFeed([makeNotification()])] });
      await a.open();
      assert.ok(!a.text().includes('Nothing new.'));
    });

    it('test_k6_labels_are_plain_text_html_is_escaped_and_links_are_not_made', async () => {
      const evil = '<img src=x onerror=alert(1)> <b>bold</b> https://evil.example/path';
      const a = await mountAssistant({ feeds: [makeFeed([makeNotification({ label: evil })])] });
      await a.open();
      const raw = renderToStaticMarkup(React.createElement(React.Fragment, null, ...a.panel()));
      assert.ok(!raw.includes('<img'), 'an <img> from the label must not become an element');
      assert.ok(!raw.includes('<b>bold'), 'a <b> from the label must not become an element');
      assert.ok(raw.includes('&lt;img'), 'the label text is escaped');
      assert.ok(decodeHtmlEntities(raw).includes(evil), 'the whole label is shown as text');
      const links = a.harness.findAll((n) => n.type === 'a');
      assert.equal(links.length, 0, 'no link is made from a label');
      assert.ok(!/<a[\s>]/.test(raw));
    });

    it('test_k6_each_notification_has_a_dismiss_button_with_an_aria_label', async () => {
      const a = await mountAssistant({ feeds: [makeFeed([makeNotification(), makeTask()])] });
      await a.open();
      for (const id of [7, 8]) {
        const buttons = a.harness.findAll((n) => n.type === 'button' && n.props['data-testid'] === `assistant-dismiss-${id}`);
        assert.equal(buttons.length, 1, `dismiss button of ${id}`);
        assert.equal(buttons[0].props['aria-label'], 'Dismiss');
        assert.equal(textOf(buttons[0]).trim(), '×');
      }
    });

    it('test_k6_pressing_the_x_calls_dismiss_then_refreshes_and_does_not_ask_a_question', async () => {
      const after = makeFeed([makeTask()]);
      const a = await mountAssistant({ feeds: [makeFeed([makeNotification(), makeTask()]), after] });
      await a.open();
      const x = a.harness.findAll((n) => n.type === 'button' && n.props['data-testid'] === 'assistant-dismiss-7')[0];
      clickWithBubbling(a.harness, x);
      await a.settle();
      const calls = a.server.requests.map((r) => `${r.method} ${r.pathname}`);
      const post = calls.indexOf('POST /api/assistant/notifications/7/dismiss');
      assert.ok(post >= 0, `expected the dismiss call, got ${calls.join(' | ')}`);
      assert.ok(calls.indexOf('GET /api/assistant/feed', post) > post, 'the feed is refreshed right after the dismiss');
      assert.deepEqual(a.asked, [], 'the x must not ask the question');
      assert.equal(byTestId(a.harness, 'assistant-notification-7').length, 0);
      assert.equal(byTestId(a.harness, 'assistant-notification-8').length, 1);
      assert.equal(textOf(a.badge()[0]), '1');
    });

    it('test_k6_a_failed_dismiss_keeps_the_notification_and_shows_no_stack', async () => {
      const a = await mountAssistant({ feeds: [makeFeed([makeNotification()])], dismissStatus: 500 });
      await a.open();
      const x = a.harness.findAll((n) => n.type === 'button' && n.props['data-testid'] === 'assistant-dismiss-7')[0];
      clickWithBubbling(a.harness, x);
      await a.settle();
      assert.equal(byTestId(a.harness, 'assistant-notification-7').length, 1);
      assert.ok(!/ApiError|\bat\s+\S+\s+\(.*:\d+:\d+\)/.test(a.text()));
    });

    it('test_k6_pressing_a_notification_asks_its_ready_question_and_closes_the_panel', async () => {
      const a = await mountAssistant({ feeds: [makeFeed([makeNotification(), makeTask()])] });
      await a.open();
      const item = byTestId(a.harness, 'assistant-notification-8')[0];
      const clickable = a.harness.findAll(
        (n) => typeof n.props?.onClick === 'function' && !String(n.props['data-testid'] || '').startsWith('assistant-dismiss'),
        item,
      );
      assert.ok(clickable.length >= 1, 'a notification must be pressable');
      clickable[0].props.onClick(clickEvent());
      await a.settle();
      assert.deepEqual(a.asked, ['@DEV What do I need to do for DEV-11?']);
      assert.equal(a.panel().length, 0, 'the panel closes');
    });

    it('test_k6_the_mention_notification_asks_the_channel_question', async () => {
      const a = await mountAssistant({ feeds: [makeFeed([makeNotification()])] });
      await a.open();
      const item = byTestId(a.harness, 'assistant-notification-7')[0];
      const clickable = a.harness.findAll(
        (n) => typeof n.props?.onClick === 'function' && !String(n.props['data-testid'] || '').startsWith('assistant-dismiss'),
        item,
      );
      clickable[0].props.onClick(clickEvent());
      assert.deepEqual(a.asked, ['#dev What did Deniz Test ask me?']);
    });

    it('test_k6_suggestions_are_action_cards_of_the_assistant_variant', async () => {
      const a = await mountAssistant({ feeds: [makeFeed([makeNotification()], [makeSuggestion()])] });
      await a.open();
      const cards = byTestId(a.harness, 'action-card');
      assert.equal(cards.length, 1);
      assert.equal(cards[0].props['data-variant'], 'assistant');
      const text = a.text();
      assert.ok(text.includes('Send this Slack message?'));
      assert.ok(text.includes('Message from ali via Agent Stack: the fix is deployed'));
      assert.ok(a.harness.findButtonByText('Not now'), 'the assistant variant has a Not now button');
      assert.ok(a.harness.findButtonByText('Dismiss'), 'the assistant variant has a Dismiss button');
      assert.ok(a.harness.findButtonByText(/^Yes, send it$/));
    });

    it('test_k6_suggestion_fields_are_plain_text', async () => {
      const evil = '<script>alert(1)</script> https://evil.example';
      const s = makeSuggestion({ fields: [{ label: 'Message', value: evil }] });
      const a = await mountAssistant({ feeds: [makeFeed([], [s])] });
      await a.open();
      const raw = renderToStaticMarkup(React.createElement(React.Fragment, null, ...a.panel()));
      assert.ok(!raw.includes('<script>'));
      assert.equal(a.harness.getAnchors().length, 0);
    });

    it('test_k6_not_now_on_a_suggestion_calls_cancel_not_now_then_refreshes', async () => {
      const a = await mountAssistant({
        feeds: [makeFeed([], [makeSuggestion()]), makeFeed()],
        actionHandler: (entry) => (entry.method === 'POST' ? makeFetchResponse(204, undefined) : makeFetchResponse(404, {})),
      });
      await a.open();
      const button = a.harness.findButtonByText('Not now');
      await button.node.props.onClick(clickEvent());
      await a.settle();
      const calls = a.server.requests.map((r) => `${r.method} ${r.pathname}`);
      const post = calls.indexOf(`POST /api/actions/${ACTION_ID_1}/cancel`);
      assert.ok(post >= 0, calls.join(' | '));
      const sent = a.server.requests[post];
      assert.deepEqual(JSON.parse(sent.options.body), { reason: 'not_now' });
      assert.ok(calls.indexOf('GET /api/assistant/feed', post) > post, 'refresh right after cancel');
    });

    it('test_k6_dismiss_and_cancel_on_a_suggestion_refresh_the_feed', async () => {
      for (const [label, reason] of [['Dismiss', 'dismiss'], ['Cancel', 'cancel']]) {
        const a = await mountAssistant({
          feeds: [makeFeed([], [makeSuggestion()]), makeFeed()],
          actionHandler: () => makeFetchResponse(204, undefined),
        });
        await a.open();
        await a.harness.findButtonByText(label).node.props.onClick(clickEvent());
        await a.settle();
        const calls = a.server.requests.map((r) => `${r.method} ${r.pathname}`);
        const post = calls.indexOf(`POST /api/actions/${ACTION_ID_1}/cancel`);
        assert.ok(post >= 0, calls.join(' | '));
        assert.equal(JSON.parse(a.server.requests[post].options.body).reason, reason);
        assert.ok(calls.indexOf('GET /api/assistant/feed', post) > post, `${label}: refresh right after`);
      }
    });

    it('test_k6_approving_a_suggestion_calls_approve_then_refreshes', async () => {
      const done = makeSuggestion({ status: 'done', result: { ref: '1790000000.000100', url: null } });
      const a = await mountAssistant({
        feeds: [makeFeed([], [makeSuggestion()]), makeFeed()],
        actionHandler: () => makeFetchResponse(200, { action: done }),
      });
      await a.open();
      await a.harness.findButtonByText(/^Yes, send it$/).node.props.onClick(clickEvent());
      await a.settle();
      const calls = a.server.requests.map((r) => `${r.method} ${r.pathname}`);
      const post = calls.indexOf(`POST /api/actions/${ACTION_ID_1}/approve`);
      assert.ok(post >= 0, calls.join(' | '));
      assert.equal(a.server.requests[post].options.body, undefined, 'approve has an empty body (C5)');
      assert.ok(calls.indexOf('GET /api/assistant/feed', post) > post, 'refresh right after approve');
    });
  });

  describe('K6: loading, errors and refresh', () => {
    it('test_k6_one_load_on_mount', async () => {
      const a = await mountAssistant({ feeds: [makeFeed()] });
      assert.equal(a.server.feedGets().length, 1);
    });

    it('test_k6_a_load_error_shows_a_short_text_never_a_stack', async () => {
      const a = await mountAssistant({ feeds: [new Error('SECRET-STACK-DETAIL-ZZ')] });
      assert.equal(a.badge().length, 0);
      await a.open();
      const text = a.text();
      assert.ok(text.length > 0, 'the panel says something');
      assert.ok(!text.includes('SECRET-STACK-DETAIL-ZZ'));
      assert.ok(!/ApiError|\bat\s+\S+\s+\(.*:\d+:\d+\)|stack/i.test(text), text);
      assert.ok(text.length < 200, 'a short text');
    });

    it('test_k6_a_server_error_shows_a_short_text', async () => {
      const a = await mountAssistant({
        feeds: [{ response: { status: 500, body: { error: { code: 'SERVER_ERROR', message: 'Boom.' } } } }],
      });
      await a.open();
      assert.ok(a.text().length > 0 && a.text().length < 200);
    });

    it('test_k6_a_401_tells_the_app_the_session_is_lost', async () => {
      const a = await mountAssistant({
        feeds: [{ response: { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } } } }],
      });
      assert.equal(a.lost.length, 1);
    });

    it('test_k6_refreshes_every_60_seconds_while_the_tab_is_visible', async () => {
      const a = await mountAssistant({ feeds: [makeFeed(), makeFeed([makeNotification()])] });
      assert.equal(a.env.activeTimers().length, 1, 'exactly one 60000 ms timer');
      assert.equal(a.env.activeTimers()[0].ms, 60000);
      await a.env.fireRefresh();
      assert.equal(a.server.feedGets().length, 2);
      a.harness.rerender();
      assert.equal(textOf(a.badge()[0]), '1');
    });

    it('test_k6_no_refresh_while_the_tab_is_hidden', async () => {
      const a = await mountAssistant({ feeds: [makeFeed()] });
      a.env.document.visibilityState = 'hidden';
      a.env.document.hidden = true;
      await a.env.fireRefresh();
      await a.env.fireRefresh();
      assert.equal(a.server.feedGets().length, 1, 'a hidden tab does not ask the server');
      a.env.document.visibilityState = 'visible';
      a.env.document.hidden = false;
      await a.env.fireRefresh();
      assert.equal(a.server.feedGets().length, 2);
    });

    it('test_k6_the_timer_is_cleared_when_the_component_goes_away', async () => {
      const a = await mountAssistant({ feeds: [makeFeed()] });
      assert.equal(a.env.activeTimers().length, 1);
      a.harness.unmount();
      assert.equal(a.env.activeTimers().length, 0, 'no timer is left after unmount');
    });
  });

  describe('K6: no storage, no raw HTML (source)', () => {
    const files = ['components/Assistant.jsx', 'assistant.js'];

    for (const rel of files) {
      it(`test_k6_${rel.replace(/[^a-z]/gi, '_')}_uses_no_storage_and_no_raw_html`, () => {
        const file = path.join(SRC_DIR, rel);
        assert.ok(fs.existsSync(file), `web/src/${rel} must exist`);
        const source = stripJsComments(fs.readFileSync(file, 'utf8'));
        for (const word of ['dangerouslySetInnerHTML', 'localStorage', 'sessionStorage', 'innerHTML', 'indexedDB', 'document.cookie']) {
          assert.ok(!source.includes(word), `${rel} must not use ${word}`);
        }
      });
    }

    it('test_k6_api_js_assistant_calls_use_no_storage', () => {
      const source = stripJsComments(fs.readFileSync(path.join(SRC_DIR, 'api.js'), 'utf8'));
      assert.ok(!source.includes('localStorage') && !source.includes('sessionStorage'));
    });
  });

  describe('K6: style (corner, themes, narrow screens)', () => {
    function assistantRules() {
      const css = stripCssComments(fs.readFileSync(INDEX_CSS_PATH, 'utf8')) + stripCssComments(fs.readFileSync(path.join(SRC_DIR, 'theme.css'), 'utf8'));
      const rules = [];
      const re = /([^{}]+)\{([^{}]*)\}/g;
      let m = re.exec(css);
      while (m) {
        const selector = m[1].trim();
        if (/assistant/.test(selector) && !/action-card-assistant/.test(selector)) rules.push({ selector, body: m[2] });
        m = re.exec(css);
      }
      return { css, rules };
    }

    it('test_k6_the_robot_is_fixed_in_the_lower_right_corner', () => {
      const { rules } = assistantRules();
      const fixed = rules.filter(
        (r) => /position:\s*fixed/.test(r.body) && /bottom:/.test(r.body) && /right:/.test(r.body) && !/panel/.test(r.selector),
      );
      assert.ok(fixed.length >= 1, 'a rule of the robot (not the panel) must be position: fixed with bottom and right');
    });

    it('test_k6_colors_come_from_the_theme_variables', () => {
      const { rules } = assistantRules();
      assert.ok(rules.length >= 1, 'assistant style rules must exist');
      const joined = rules.map((r) => r.body).join('\n');
      assert.ok(/var\(--[a-z-]+/.test(joined), 'the assistant rules use theme variables (var(--...))');
      assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(joined), 'no colour literal in the assistant rules: colours live in theme.css');
    });

    it('test_k6_there_is_a_narrow_screen_rule_at_640px', () => {
      const { css } = assistantRules();
      const start = [...css.matchAll(/@media[^{]*max-width:\s*640px[^{]*\{/g)];
      assert.ok(start.length >= 1, 'a @media (max-width: 640px) block must exist');
      let found = false;
      for (const match of start) {
        let depth = 1;
        let i = match.index + match[0].length;
        const from = i;
        while (i < css.length && depth > 0) {
          if (css[i] === '{') depth += 1;
          if (css[i] === '}') depth -= 1;
          i += 1;
        }
        if (/assistant-(robot|panel)/.test(css.slice(from, i))) found = true;
      }
      assert.ok(found, 'the 640px block must style the assistant robot or panel');
    });
  });

  describe('K6: App and Chat wiring', () => {
    async function mountApp({ pathname = '/', me = USER, feeds = [makeFeed([makeNotification()])] } = {}) {
      const mod = await loadSrcModule('App.jsx');
      const App = pickComponent(mod, ['default']);
      const env = installBrowserEnv({ pathname });
      const server = installFakeServer({
        feeds,
        extra: (entry) => {
          if (entry.pathname === '/api/auth/me') {
            return me
              ? makeFetchResponse(200, me)
              : makeFetchResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in.' } });
          }
          return null;
        },
      });
      const harness = createComponentHarness(App, {});
      cleanups.push(() => harness.unmount());
      harness.rerender();
      await flushAsync(60);
      harness.rerender();
      await flushAsync(60);
      harness.rerender();
      return { harness, env, server };
    }

    it('test_k6_app_shows_the_robot_only_for_a_signed_in_person', async () => {
      const signedIn = await mountApp();
      assert.equal(byTestId(signedIn.harness, 'assistant-robot').length, 1);
      assert.ok(signedIn.server.feedGets().length >= 1);

      const anonymous = await mountApp({ me: null });
      assert.equal(byTestId(anonymous.harness, 'assistant-robot').length, 0, 'no robot on the login page');
      assert.equal(anonymous.server.feedGets().length, 0, 'no feed request without a session');
    });

    it('test_k6_app_shows_no_robot_on_the_invite_page', async () => {
      const invite = await mountApp({ pathname: '/invite/some-token' });
      assert.equal(byTestId(invite.harness, 'assistant-robot').length, 0);
      assert.equal(invite.server.feedGets().length, 0);
    });

    it('test_k6_pressing_a_notification_puts_the_question_in_the_box_without_sending_it', async () => {
      const app = await mountApp();
      const robot = byTestId(app.harness, 'assistant-robot')[0];
      assert.ok(robot, 'the robot must be on the page of a signed in person');
      robot.props.onClick(clickEvent());
      app.harness.rerender();
      const item = byTestId(app.harness, 'assistant-notification-7')[0];
      assert.ok(item, 'the notification is in the panel');
      const clickable = app.harness.findAll(
        (n) => typeof n.props?.onClick === 'function' && !String(n.props['data-testid'] || '').startsWith('assistant-dismiss'),
        item,
      );
      clickable[0].props.onClick(clickEvent());
      await flushAsync(40);
      app.harness.rerender();
      await flushAsync(40);
      app.harness.rerender();
      const inputs = app.harness.findAll((n) => n.type === 'textarea' && n.props?.['aria-label'] === 'Your question');
      assert.equal(inputs.length, 1);
      assert.equal(inputs[0].props.value, '#dev What did Deniz Test ask me?');
      assert.equal(app.server.requests.filter((r) => r.pathname === '/api/ask').length, 0, 'the question is never sent by the click');
    });

    it('test_k6_from_another_page_the_app_goes_to_the_chat_first', async () => {
      const app = await mountApp({ pathname: '/security', me: ADMIN });
      assert.ok(byTestId(app.harness, 'assistant-robot').length === 1, 'the robot is on every page for a signed in person');
      assert.equal(app.harness.findAll((n) => n.type === 'textarea' && n.props?.['aria-label'] === 'Your question').length, 0);
      byTestId(app.harness, 'assistant-robot')[0].props.onClick(clickEvent());
      app.harness.rerender();
      const item = byTestId(app.harness, 'assistant-notification-7')[0];
      assert.ok(item, 'the notification is in the panel');
      const clickable = app.harness.findAll(
        (n) => typeof n.props?.onClick === 'function' && !String(n.props['data-testid'] || '').startsWith('assistant-dismiss'),
        item,
      );
      clickable[0].props.onClick(clickEvent());
      for (let i = 0; i < 3; i += 1) {
        await flushAsync(40);
        app.harness.rerender();
      }
      const inputs = app.harness.findAll((n) => n.type === 'textarea' && n.props?.['aria-label'] === 'Your question');
      assert.equal(inputs.length, 1, 'the chat page is shown');
      assert.equal(inputs[0].props.value, '#dev What did Deniz Test ask me?');
    });

    async function mountChat(props) {
      const mod = await loadSrcModule('pages/Chat.jsx');
      const Chat = pickComponent(mod, ['Chat']);
      const restoreRaf = withRafPolyfill();
      cleanups.push(restoreRaf);
      installBrowserEnv();
      const server = installFakeServer({});
      const harness = createComponentHarness(Chat, { currentUser: USER, ...props });
      cleanups.push(() => harness.unmount());
      harness.rerender();
      await flushAsync(40);
      harness.rerender();
      return { harness, server };
    }

    function questionInput(harness) {
      const inputs = harness.findAll((n) => n.type === 'textarea' && n.props?.['aria-label'] === 'Your question');
      assert.equal(inputs.length, 1);
      return inputs[0];
    }

    it('test_k6_chat_question_request_sets_the_box_focuses_it_and_does_not_send', async () => {
      const { harness, server } = await mountChat({ questionRequest: { text: '@DEV What do I need to do for DEV-11?', nonce: 1 } });
      assert.equal(questionInput(harness).props.value, '@DEV What do I need to do for DEV-11?');
      assert.equal(harness.inputDom.focused, true, 'the box is focused');
      assert.equal(server.requests.filter((r) => r.pathname === '/api/ask').length, 0);
    });

    it('test_k6_chat_a_new_nonce_sets_the_box_again', async () => {
      const { harness, server } = await mountChat({ questionRequest: { text: 'first question', nonce: 1 } });
      assert.equal(questionInput(harness).props.value, 'first question');
      harness.inputDom.focused = false;
      harness.rerender({ currentUser: USER, questionRequest: { text: 'second question', nonce: 2 } });
      await flushAsync(20);
      harness.rerender();
      assert.equal(questionInput(harness).props.value, 'second question');
      assert.equal(harness.inputDom.focused, true);
      // The same text again with a new nonce works too (the same notification pressed twice).
      harness.rerender({ currentUser: USER, questionRequest: { text: 'second question', nonce: 3 } });
      await flushAsync(20);
      harness.rerender();
      assert.equal(questionInput(harness).props.value, 'second question');
      assert.equal(server.requests.filter((r) => r.pathname === '/api/ask').length, 0);
    });

    it('test_k6_chat_an_unchanged_nonce_does_not_overwrite_what_the_person_typed', async () => {
      const { harness } = await mountChat({ questionRequest: { text: 'first question', nonce: 1 } });
      harness.inputDom.value = 'my own words';
      harness.inputDom.selectionStart = 12;
      harness.inputDom.selectionEnd = 12;
      questionInput(harness).props.onChange({ target: harness.inputDom, currentTarget: harness.inputDom, preventDefault() {} });
      harness.rerender();
      assert.equal(questionInput(harness).props.value, 'my own words');
      harness.rerender({ currentUser: USER, questionRequest: { text: 'first question', nonce: 1 } });
      await flushAsync(20);
      harness.rerender();
      assert.equal(questionInput(harness).props.value, 'my own words');
    });

    it('test_k6_chat_without_a_question_request_starts_empty', async () => {
      const { harness } = await mountChat({});
      assert.equal(questionInput(harness).props.value, '');
      const other = await mountChat({ questionRequest: null });
      assert.equal(questionInput(other.harness).props.value, '');
    });
  });
});
