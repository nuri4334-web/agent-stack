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
const PAGES_DIR = path.join(SRC_DIR, 'pages');
const SECURITY_PAGES_DIR = path.join(PAGES_DIR, 'security');
const THEME_CSS_PATH = path.join(SRC_DIR, 'theme.css');

const PREVIEW_FILENAMES = new Set(['preview.jsx', 'PreviewGallery.jsx', 'preview-fixtures.js']);

const ACTION_ID_1 = '9f2c0000111122223333444455556666';
const ACTION_ID_2 = 'a1b20000111122223333444455557777';
const FUTURE_EXPIRES_AT = '2099-12-31T23:59:59+00:00';
const PAST_EXPIRES_AT = '2020-01-01T00:00:00+00:00';

const REGULAR_USER = {
  username: 'ayse',
  name: 'Ayşe Demir',
  role: 'user',
  slack_linked: true,
  jira_linked: true,
  github_linked: true,
};

const ADMIN_USER = {
  username: 'admin',
  name: 'Admin',
  role: 'admin',
  slack_linked: true,
  jira_linked: true,
  github_linked: true,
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

function makeAskActionResponse(actionOverrides = {}, responseOverrides = {}) {
  return {
    request_id: '4b1c8899aabb',
    status: 'action_proposed',
    answer: 'Please check the action below. Nothing happens until you approve it.',
    action: makeAction(actionOverrides),
    sources: [],
    removed_messages: [],
    security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
    ...responseOverrides,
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

/**
 * Mounts `<Chat />` with mocked target endpoints, submits a question so `POST /api/ask`
 * returns `askResponse`, and delegates `/api/actions/...` calls to `onActionRequest`.
 */
async function mountChatAndProposeAction({
  question = 'add a task for +ali in @DEV: Fix refund limit check',
  askResponse = makeAskActionResponse(),
  onActionRequest,
} = {}) {
  const chatMod = await loadSrcModule('pages/Chat.jsx');
  const Chat = pickComponent(chatMod, ['Chat']);
  assert.equal(typeof Chat, 'function', 'pages/Chat.jsx must export Chat');

  const originalFetch = globalThis.fetch;
  const restoreRaf = withRafPolyfill();
  const requests = [];

  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url), 'http://localhost:8000');
    const method = (options.method || 'GET').toUpperCase();
    const entry = { url: String(url), pathname: parsed.pathname, method, options };
    requests.push(entry);

    if (method === 'GET' && parsed.pathname === '/api/channels') {
      return makeFetchResponse(200, { channels: [{ name: 'dev' }] });
    }
    if (method === 'GET' && parsed.pathname === '/api/jira/projects') {
      return makeFetchResponse(200, { projects: [{ key: 'DEV', name: 'Development' }] });
    }
    if (method === 'GET' && parsed.pathname === '/api/people/handles') {
      return makeFetchResponse(200, { people: [{ username: 'ali' }, { username: 'ayse' }] });
    }
    if (method === 'GET' && parsed.pathname === '/api/github/repos') {
      return makeFetchResponse(200, { repos: [{ name: 'payments' }] });
    }
    if (method === 'POST' && parsed.pathname === '/api/ask') {
      return makeFetchResponse(200, askResponse);
    }
    if (parsed.pathname.startsWith('/api/actions') && typeof onActionRequest === 'function') {
      return onActionRequest(entry);
    }
    throw new Error(`Unexpected fetch request in Chat action test: ${method} ${parsed.pathname}`);
  };

  const harness = createComponentHarness(Chat, { currentUser: REGULAR_USER });

  try {
    harness.rerender();
    await flushAsync();
    harness.rerender();

    harness.typeAndSubmitQuestion(question);
    await flushAsync();
    harness.rerender();
  } catch (err) {
    harness.unmount();
    restoreRaf();
    globalThis.fetch = originalFetch;
    throw err;
  }

  const cleanup = () => {
    harness.unmount();
    restoreRaf();
    globalThis.fetch = originalFetch;
  };

  return { harness, requests, cleanup };
}

describe('S6-25: Action approval card (Jira, Slack, PR) and admin Security "Actions" page', () => {
  describe('K1: action_proposed card rendering, contract title/fields, kind buttons, and plain-text escaping', () => {
    it('test_k1_action_card_and_chat_render_action_proposed_fields_and_escape_html_and_urls_as_plain_text', async () => {
      const cardMod = await loadSrcModule('components/ActionCard.jsx');
      const ActionCard = pickComponent(cardMod, ['ActionCard']);
      assert.equal(
        typeof ActionCard,
        'function',
        'web/src/components/ActionCard.jsx must export ActionCard',
      );

      // 1. Verify contract titles, fields, and kind-specific approve buttons across action kinds
      const kindExpectations = [
        {
          kind: 'jira_task',
          title: 'Add this task to Jira?',
          fields: [
            { label: 'Project', value: 'DEV' },
            { label: 'Assignee', value: 'ali' },
            { label: 'Title', value: 'Fix refund limit check' },
            { label: 'Description', value: 'Check edge case for negative amounts' },
          ],
          approveMatch: /^Yes, add it$/,
        },
        {
          kind: 'slack_dm',
          title: 'Send this Slack message?',
          fields: [
            { label: 'To', value: 'ali' },
            { label: 'Message', value: 'Message from ayse via Agent Stack: deploy is green' },
          ],
          approveMatch: /^Yes, send it$/,
        },
        {
          kind: 'slack_post',
          title: 'Post this to Slack?',
          fields: [
            { label: 'Channel', value: '#dev' },
            { label: 'Message', value: 'Message from ayse via Agent Stack: release tagged' },
          ],
          approveMatch: /^Yes, (?:send|post) it$/,
        },
        {
          kind: 'github_pr',
          title: 'Open this pull request?',
          fields: [
            { label: 'Repository', value: 'acme-test/payments' },
            { label: 'Title', value: 'Cap instant refund limit' },
          ],
          approveMatch: /^Yes, open a PR$/,
        },
      ];

      for (const spec of kindExpectations) {
        const h = createComponentHarness(ActionCard, {
          action: makeAction({
            kind: spec.kind,
            title: spec.title,
            fields: spec.fields,
          }),
          onApprove: () => {},
          onCancel: () => {},
          variant: 'chat',
        });
        try {
          h.rerender();
          const text = h.toText();
          assert.ok(text.includes(spec.title), `${spec.kind}: card must render title "${spec.title}"`);
          for (const field of spec.fields) {
            assert.ok(text.includes(field.label), `${spec.kind}: card must show label "${field.label}"`);
            assert.ok(text.includes(field.value), `${spec.kind}: card must show value "${field.value}"`);
          }
          assert.ok(
            h.findButtonByText(spec.approveMatch),
            `${spec.kind}: card must render approve button matching ${spec.approveMatch}, got [${h
              .getButtons()
              .map((b) => b.text)
              .join(', ')}]`,
          );
          assert.ok(
            h.findButtonByText('Cancel'),
            `${spec.kind}: chat variant must render a "Cancel" button`,
          );
        } finally {
          h.unmount();
        }
      }

      // 2. End-to-end in <Chat /> on status: "action_proposed" with HTML tags and https:// URLs in field values
      const hostileTitleValue =
        'Fix <b>urgent</b> <script>alert("xss")</script> <img src=x onerror=alert(1)> see https://evil.example/exfil';
      const { harness, cleanup } = await mountChatAndProposeAction({
        question: `add a task for +ali in @DEV: ${hostileTitleValue}`,
        askResponse: makeAskActionResponse({
          title: 'Add this task to Jira?',
          fields: [
            { label: 'Project', value: 'DEV' },
            { label: 'Assignee', value: 'ali' },
            { label: 'Title', value: hostileTitleValue },
          ],
        }),
      });

      try {
        const rawHtml = harness.toRawHtml();
        const visibleText = harness.toText();

        assert.ok(visibleText.includes('Add this task to Jira?'), 'Chat must render the proposed ActionCard title');
        assert.ok(visibleText.includes('Project') && visibleText.includes('DEV'));
        assert.ok(visibleText.includes('Assignee') && visibleText.includes('ali'));
        assert.ok(
          visibleText.includes('Fix <b>urgent</b>') &&
            visibleText.includes('https://evil.example/exfil'),
          'HTML tags like <b> and URLs like https://… in field values must be visible as literal plain text',
        );
        assert.ok(harness.findButtonByText('Yes, add it'), 'Chat action card must render "Yes, add it"');
        assert.ok(harness.findButtonByText('Cancel'), 'Chat action card must render "Cancel"');

        // Security: never interpret <b>, <script>, <img>, or auto-link https://… in card values
        assert.equal(/<b>urgent<\/b>/i.test(rawHtml), false, '<b> in field value must be escaped, never rendered as HTML');
        assert.equal(/<script\b/i.test(rawHtml), false, 'Raw <script> tag must never appear in HTML');
        assert.equal(/<img\b/i.test(rawHtml), false, 'Raw <img> tag must never appear in HTML');
        assert.equal(
          /<a\b[^>]*href=["']https:\/\/evil\.example/i.test(rawHtml),
          false,
          'URLs inside action field values must NEVER become clickable <a> links',
        );
      } finally {
        cleanup();
      }
    });
  });

  describe('K2: can_approve: false hides approve button, maps every warning code to a readable sentence, and handles expired cards', () => {
    it('test_k2_cannot_approve_hides_approve_button_and_renders_readable_sentences_for_all_warning_codes', async () => {
      const cardMod = await loadSrcModule('components/ActionCard.jsx');
      const ActionCard = pickComponent(cardMod, ['ActionCard']);

      const renderCardWithWarnings = (warnings, extraAction = {}) => {
        const h = createComponentHarness(ActionCard, {
          action: makeAction({
            id: null,
            can_approve: false,
            warnings,
            ...extraAction,
          }),
          onApprove: () => {},
          onCancel: () => {},
          variant: 'chat',
        });
        try {
          h.rerender();
          return {
            text: h.toText(),
            buttons: h.getButtons().map((b) => b.text),
          };
        } finally {
          h.unmount();
        }
      };

      // 1. Multiple warnings together + explicit card sentences for ASSIGNEE_NO_ACCESS & SECRET_IN_ACTION
      const multi = renderCardWithWarnings(['ASSIGNEE_NO_ACCESS', 'SECRET_IN_ACTION']);
      for (const btnLabel of multi.buttons) {
        assert.equal(
          /^Yes,/i.test(btnLabel),
          false,
          `Approve button must NOT be rendered when can_approve is false, found "${btnLabel}"`,
        );
      }
      assert.match(
        multi.text,
        /cannot see this project/i,
        `ASSIGNEE_NO_ACCESS must show readable sentence (e.g. "This person cannot see this project."), got: "${multi.text}"`,
      );
      assert.match(
        multi.text,
        /contains a secret/i,
        `SECRET_IN_ACTION must show readable sentence (e.g. "This text contains a secret. Remove it and try again."), got: "${multi.text}"`,
      );

      // 2. Every C9 warning code must produce a human-readable English sentence (not just the raw code)
      const baselineText = renderCardWithWarnings([]).text;
      const warningCodeChecks = [
        ['UNKNOWN_PERSON', /person|user|account|unknown|not found|exist/i],
        ['ASSIGNEE_NOT_LINKED', /jira/i],
        ['ASSIGNEE_NO_ACCESS', /cannot see this project|project/i],
        ['RECIPIENT_NOT_LINKED', /slack/i],
        ['SECRET_IN_ACTION', /secret/i],
        ['NO_TITLE', /title|message|text|empty|missing|long/i],
        ['PROJECT_NOT_ALLOWED', /project/i],
        ['NO_JIRA_ACCOUNT', /jira/i],
        ['NO_SLACK_ACCOUNT', /slack/i],
        ['NOT_PROJECT_MEMBER', /project/i],
        ['CHANNEL_NOT_ALLOWED', /channel/i],
        ['NOT_CHANNEL_MEMBER', /channel|member/i],
        ['ISSUE_TYPE_MISSING', /issue type|task|project|jira/i],
      ];

      for (const [code, domainRegex] of warningCodeChecks) {
        const single = renderCardWithWarnings([code]);
        assert.equal(
          single.buttons.some((b) => /^Yes,/i.test(b)),
          false,
          `${code}: approve button must be omitted when can_approve is false`,
        );
        assert.notEqual(
          single.text,
          baselineText,
          `${code}: card must display a warning explanation for ${code}`,
        );
        const addedPart = single.text.replace(baselineText, '').trim();
        const withoutRawCode = addedPart.replaceAll(code, '').trim();
        assert.ok(
          /[a-z]{3,}\s+[a-z]{2,}/i.test(withoutRawCode),
          `${code}: must render a human-readable English sentence, not a bare code, got "${addedPart}"`,
        );
        assert.match(
          withoutRawCode,
          domainRegex,
          `${code}: readable warning sentence "${withoutRawCode}" should mention ${domainRegex}`,
        );
      }
    });

    it('test_k2_past_expires_at_shows_this_request_expired_and_disables_or_hides_action_buttons', async () => {
      const cardMod = await loadSrcModule('components/ActionCard.jsx');
      const ActionCard = pickComponent(cardMod, ['ActionCard']);

      let approveCalled = false;
      const h = createComponentHarness(ActionCard, {
        action: makeAction({
          expires_at: PAST_EXPIRES_AT,
          can_approve: true,
          status: 'pending',
        }),
        onApprove: () => {
          approveCalled = true;
        },
        onCancel: () => {},
        variant: 'chat',
      });

      try {
        h.rerender();
        const text = h.toText();
        assert.ok(
          text.includes('This request expired.'),
          `Expired card must display "This request expired.", got: "${text}"`,
        );

        const activeButtons = h.getButtons().filter((b) => !b.disabled);
        assert.equal(
          activeButtons.length,
          0,
          `All buttons on an expired card must be disabled or closed/hidden, found enabled: [${activeButtons
            .map((b) => b.text)
            .join(', ')}]`,
        );
        assert.equal(approveCalled, false);
      } finally {
        h.unmount();
      }
    });
  });

  describe('K3: Approve sends single empty-body request, shows Working…, and links only result.url in new tab', () => {
    it('test_k3_approve_sends_single_empty_body_post_blocks_double_click_and_links_only_result_url', async () => {
      let resolveApprove;
      const approveCalls = [];

      // 1. Jira task with result.url + deceptive URL in field value
      const { harness, cleanup } = await mountChatAndProposeAction({
        askResponse: makeAskActionResponse({
          id: ACTION_ID_1,
          kind: 'jira_task',
          title: 'Add this task to Jira?',
          fields: [
            { label: 'Project', value: 'DEV' },
            { label: 'Assignee', value: 'ali' },
            { label: 'Title', value: 'Investigate https://untrusted-field.example/phish' },
          ],
        }),
        onActionRequest: (req) => {
          if (req.method === 'POST' && req.pathname === `/api/actions/${ACTION_ID_1}/approve`) {
            approveCalls.push(req);
            return new Promise((resolve) => {
              resolveApprove = resolve;
            });
          }
          throw new Error(`Unexpected action call: ${req.method} ${req.pathname}`);
        },
      });

      try {
        const approveBtn = harness.findButtonByText('Yes, add it');
        assert.ok(approveBtn, 'Expected "Yes, add it" button before approval');
        assert.equal(approveBtn.disabled, false);

        // Rapid double-click before and after state flush -> must send ONLY ONE request
        approveBtn.node.props.onClick?.({ preventDefault() {} });
        approveBtn.node.props.onClick?.({ preventDefault() {} });
        harness.rerender();

        const workingBtn = harness.findButtonByText(/Working(?:…|\.\.\.)/);
        assert.ok(
          workingBtn,
          `In-flight approve button must show "Working…", got buttons: [${harness
            .getButtons()
            .map((b) => b.text)
            .join(', ')}]`,
        );
        assert.equal(workingBtn.disabled, true, 'Working… button must be disabled while in flight');
        workingBtn.node.props.onClick?.({ preventDefault() {} });
        await flushAsync();

        assert.equal(
          approveCalls.length,
          1,
          'Double-clicking approve must send strictly ONE POST /api/actions/{id}/approve request',
        );
        assert.equal(approveCalls[0].options?.credentials, 'include');
        const sentBody = approveCalls[0].options?.body;
        assert.ok(
          sentBody === undefined || sentBody === null || sentBody === '',
          `POST /api/actions/{id}/approve must send an empty body (server rejects even "{}" with 422), got: ${JSON.stringify(sentBody)}`,
        );

        // Resolve 200 done with ref + result.url
        const doneUrl = 'https://jira.example.test/browse/DEV-15';
        resolveApprove(
          makeFetchResponse(200, {
            action: {
              ...makeAction({ id: ACTION_ID_1, fields: [], can_approve: false }),
              status: 'done',
              result: { ref: 'DEV-15', url: doneUrl },
              error_code: null,
            },
          }),
        );
        await flushAsync();
        harness.rerender();

        const doneText = harness.toText();
        assert.ok(doneText.includes('DEV-15'), `Completed card must show result.ref "DEV-15", got: "${doneText}"`);

        const resultLinks = harness
          .getAnchors()
          .filter((a) => typeof a.props?.href === 'string' && a.props.href.startsWith('http'));
        assert.equal(
          resultLinks.length,
          1,
          `Only result.url may be rendered as an external <a> link, found ${resultLinks.length}`,
        );
        assert.equal(resultLinks[0].props.href, doneUrl);
        assert.equal(resultLinks[0].props.target, '_blank', 'Result link must open in a new tab (target="_blank")');
        const relTokens = String(resultLinks[0].props.rel || '')
          .toLowerCase()
          .split(/\s+/);
        assert.ok(
          relTokens.includes('noopener') && relTokens.includes('noreferrer'),
          `Result link must include rel="noopener noreferrer", got "${resultLinks[0].props.rel}"`,
        );
      } finally {
        cleanup();
      }

      // 2. Slack DM with result.url === null and a URL in message text -> ZERO <a> links rendered
      const dmSession = await mountChatAndProposeAction({
        question: 'tell +ali on Slack: check https://untrusted-slack.example/leak',
        askResponse: makeAskActionResponse({
          id: ACTION_ID_2,
          kind: 'slack_dm',
          title: 'Send this Slack message?',
          fields: [
            { label: 'To', value: 'ali' },
            {
              label: 'Message',
              value: 'Message from ayse via Agent Stack: check https://untrusted-slack.example/leak',
            },
          ],
        }),
        onActionRequest: () =>
          makeFetchResponse(200, {
            action: {
              ...makeAction({
                id: ACTION_ID_2,
                kind: 'slack_dm',
                title: 'Send this Slack message?',
                fields: [],
                can_approve: false,
              }),
              status: 'done',
              result: { ref: '1733652000.000100', url: null },
              error_code: null,
            },
          }),
      });

      try {
        const sendBtn = dmSession.harness.findButtonByText('Yes, send it');
        assert.ok(sendBtn);
        sendBtn.node.props.onClick?.({ preventDefault() {} });
        await flushAsync();
        dmSession.harness.rerender();

        assert.ok(
          dmSession.harness.toText().includes('Message sent'),
          'Completed Slack action must say Message sent',
        );
        assert.ok(!dmSession.harness.toText().includes('1733652000.000100'), 'the raw Slack timestamp is not shown');
        const externalLinks = dmSession.harness
          .getAnchors()
          .filter((a) => typeof a.props?.href === 'string' && a.props.href.includes('http'));
        assert.equal(
          externalLinks.length,
          0,
          'When result.url is null, zero external <a> links may be rendered even if field text contained https://…',
        );
      } finally {
        dmSession.cleanup();
      }
    });
  });

  describe('K4: 409 ACTION_STALE, 410, 502, and 404 approval errors show exact sentences and never show success', () => {
    it('test_k4_approve_errors_409_410_502_404_render_exact_messages_without_any_success_indicator', async () => {
      const scenarios = [
        {
          label: '409 ACTION_STALE',
          status: 409,
          body: {
            error: {
              code: 'ACTION_STALE',
              message: 'Something changed since this action was proposed, so it was not done.',
              reason: 'ASSIGNEE_NO_ACCESS',
            },
          },
          assertMessage(text) {
            assert.match(
              text,
              /Something changed since this was prepared\s*\((?!undefined\)|null\)|reason\))[^)]+\)\.\s*Nothing was done\./,
              `409 ACTION_STALE must render "Something changed since this was prepared (reason). Nothing was done.", got: "${text}"`,
            );
          },
        },
        {
          label: '410 ACTION_EXPIRED',
          status: 410,
          body: {
            error: {
              code: 'ACTION_EXPIRED',
              message: 'This action has expired. Ask again to create a new one.',
            },
          },
          assertMessage(text) {
            assert.ok(
              text.includes('This request expired.'),
              `410 must render "This request expired.", got: "${text}"`,
            );
          },
        },
        {
          label: '502 TARGET_ERROR',
          status: 502,
          body: {
            error: {
              code: 'TARGET_ERROR',
              message: 'The service did not accept the action. Nothing was confirmed.',
            },
          },
          assertMessage(text) {
            assert.ok(
              text.includes('The action could not be completed. Nothing was changed.'),
              `502 must render "The action could not be completed. Nothing was changed.", got: "${text}"`,
            );
          },
        },
        {
          label: '404 NOT_FOUND',
          status: 404,
          body: {
            error: {
              code: 'NOT_FOUND',
              message: 'There is no such action.',
            },
          },
          assertMessage(text) {
            assert.ok(
              text.includes('This action is not available.'),
              `404 must render "This action is not available.", got: "${text}"`,
            );
          },
        },
      ];

      for (const scenario of scenarios) {
        const session = await mountChatAndProposeAction({
          onActionRequest: () => makeFetchResponse(scenario.status, scenario.body),
        });

        try {
          const approveBtn = session.harness.findButtonByText('Yes, add it');
          assert.ok(approveBtn, `${scenario.label}: approve button must be present initially`);
          approveBtn.node.props.onClick?.({ preventDefault() {} });
          await flushAsync();
          session.harness.rerender();

          const text = session.harness.toText();
          const rawHtml = session.harness.toRawHtml();
          scenario.assertMessage(text);

          // Must NEVER look like a completed/successful action
          assert.equal(
            /\bDEV-\d+\s+created\b|\bAction completed\b|\bSuccessfully\b/i.test(text),
            false,
            `${scenario.label}: error state must never display a success message`,
          );
          assert.equal(
            rawHtml.includes('verdict-ok'),
            false,
            `${scenario.label}: error state must never render a green success verdict banner`,
          );
          const externalLinks = session.harness
            .getAnchors()
            .filter((a) => typeof a.props?.href === 'string' && a.props.href.startsWith('http'));
          assert.equal(
            externalLinks.length,
            0,
            `${scenario.label}: failed approval must render no result link`,
          );
        } finally {
          session.cleanup();
        }
      }
    });
  });

  describe('K5: variant="assistant" Not now and Dismiss buttons call cancel with exact C6 reasons', () => {
    it('test_k5_assistant_variant_renders_not_now_and_dismiss_and_sends_exact_cancel_reasons', async () => {
      const apiMod = await loadSrcModule('api.js');
      const cardMod = await loadSrcModule('components/ActionCard.jsx');
      const ActionCard = pickComponent(cardMod, ['ActionCard']);

      const cancelApiFn = findExportedFn(
        apiMod,
        ['cancelAction', 'postActionCancel', 'postCancelAction', 'decideActionCancel'],
        /^(?:cancel|postCancel)Action|ActionCancel$/i,
      );
      assert.equal(
        typeof cancelApiFn,
        'function',
        'web/src/api.js must export a POST /api/actions/{id}/cancel helper',
      );

      // 1. Verify api.js cancel helper sends POST /api/actions/{id}/cancel with JSON { reason } and handles 204
      const originalFetch = globalThis.fetch;
      const apiCalls = [];
      try {
        globalThis.fetch = async (url, options = {}) => {
          apiCalls.push({ url: String(url), options });
          return makeFetchResponse(204);
        };

        for (const reason of ['cancel', 'not_now', 'dismiss']) {
          await assert.doesNotReject(() => cancelApiFn(ACTION_ID_1, reason));
          const last = apiCalls.at(-1);
          assert.ok(last.url.endsWith(`/api/actions/${ACTION_ID_1}/cancel`));
          assert.equal((last.options?.method || '').toUpperCase(), 'POST');
          assert.equal(last.options?.credentials, 'include');
          assert.equal(last.options?.headers?.['Content-Type'], 'application/json');
          assert.deepEqual(JSON.parse(last.options?.body || '{}'), { reason });
        }
      } finally {
        globalThis.fetch = originalFetch;
      }

      // 2. Chat variant does NOT show "Not now" or "Dismiss"
      const chatCard = createComponentHarness(ActionCard, {
        action: makeAction({ origin: 'command' }),
        onApprove: () => {},
        onCancel: () => {},
        variant: 'chat',
      });
      try {
        chatCard.rerender();
        assert.ok(chatCard.findButtonByText('Cancel'));
        assert.equal(chatCard.findButtonByText('Not now'), null);
        assert.equal(chatCard.findButtonByText('Dismiss'), null);
      } finally {
        chatCard.unmount();
      }

      // 3. Assistant variant shows "Not now" and "Dismiss" and calls onCancel with 'not_now' and 'dismiss'
      for (const [buttonLabel, expectedReason] of [
        ['Not now', 'not_now'],
        ['Dismiss', 'dismiss'],
      ]) {
        const callbackReasons = [];
        const networkBodies = [];
        globalThis.fetch = async (url, options = {}) => {
          networkBodies.push({
            url: String(url),
            body: options?.body ? JSON.parse(options.body) : null,
          });
          return makeFetchResponse(204);
        };

        const assistantCard = createComponentHarness(ActionCard, {
          action: makeAction({ id: ACTION_ID_2, origin: 'assistant' }),
          variant: 'assistant',
          onApprove: () => {},
          onCancel: (reason) => {
            callbackReasons.push(reason);
            return cancelApiFn(ACTION_ID_2, reason);
          },
        });

        try {
          assistantCard.rerender();
          assert.ok(
            assistantCard.findButtonByText('Not now'),
            'variant="assistant" must render a "Not now" button',
          );
          assert.ok(
            assistantCard.findButtonByText('Dismiss'),
            'variant="assistant" must render a "Dismiss" button',
          );

          const btn = assistantCard.findButtonByText(buttonLabel);
          btn.node.props.onClick?.({ preventDefault() {} });
          await flushAsync();
          assistantCard.rerender();

          assert.deepEqual(
            callbackReasons,
            [expectedReason],
            `Clicking "${buttonLabel}" in variant="assistant" must invoke onCancel("${expectedReason}")`,
          );
          assert.equal(networkBodies.length, 1);
          assert.ok(networkBodies[0].url.endsWith(`/api/actions/${ACTION_ID_2}/cancel`));
          assert.deepEqual(networkBodies[0].body, { reason: expectedReason });
        } finally {
          assistantCard.unmount();
          globalThis.fetch = originalFetch;
        }
      }

      // 4. In <Chat />, clicking "Cancel" sends POST /api/actions/{id}/cancel with {"reason": "cancel"} once
      const cancelRequests = [];
      const chatSession = await mountChatAndProposeAction({
        onActionRequest: (req) => {
          cancelRequests.push(req);
          return makeFetchResponse(204);
        },
      });
      try {
        const cancelBtn = chatSession.harness.findButtonByText('Cancel');
        assert.ok(cancelBtn);
        cancelBtn.node.props.onClick?.({ preventDefault() {} });
        cancelBtn.node.props.onClick?.({ preventDefault() {} });
        await flushAsync();
        chatSession.harness.rerender();

        assert.equal(cancelRequests.length, 1, 'Cancel click in Chat must send one cancel request');
        assert.equal(cancelRequests[0].pathname, `/api/actions/${ACTION_ID_1}/cancel`);
        assert.deepEqual(JSON.parse(cancelRequests[0].options?.body || '{}'), { reason: 'cancel' });
      } finally {
        chatSession.cleanup();
      }
    });
  });

  describe('K6: Card with diff renders old and new side-by-side in plain-text <pre> columns', () => {
    it('test_k6_diff_card_renders_two_column_plain_text_pre_blocks_without_html_or_links', async () => {
      const cardMod = await loadSrcModule('components/ActionCard.jsx');
      const ActionCard = pickComponent(cardMod, ['ActionCard']);

      const prAction = makeAction({
        kind: 'github_pr',
        origin: 'assistant',
        title: 'Open this pull request?',
        fields: [
          { label: 'Repository', value: 'acme-test/payments' },
          { label: 'Title', value: 'Lower instant refund cap' },
        ],
        diff: {
          path: 'src/refunds/limit.py',
          old: 'MAX_REFUND = 5000\n# <script>alert("old")</script> https://old-leak.example',
          new: 'MAX_REFUND = 1000\n# <b>updated</b> https://new-leak.example',
        },
      });

      const h = createComponentHarness(ActionCard, {
        action: prAction,
        onApprove: () => {},
        onCancel: () => {},
        variant: 'assistant',
      });

      try {
        h.rerender();
        const rawHtml = h.toRawHtml();
        const text = h.toText();

        assert.ok(h.findButtonByText('Yes, open a PR'), 'PR card must render "Yes, open a PR" button');
        assert.ok(text.includes('src/refunds/limit.py'), 'Diff card must display diff.path');

        const preNodes = h.findAll((n) => n.type === 'pre');
        assert.ok(
          preNodes.length >= 2,
          `Diff card must render two side-by-side <pre> blocks (old and new), found ${preNodes.length}`,
        );

        const preTexts = preNodes.map((p) => elementVisibleText(p));
        assert.ok(
          preTexts.some((t) => t.includes('MAX_REFUND = 5000') && t.includes('<script>alert("old")</script>')),
          'First <pre> column must display diff.old as literal plain text',
        );
        assert.ok(
          preTexts.some((t) => t.includes('MAX_REFUND = 1000') && t.includes('<b>updated</b>')),
          'Second <pre> column must display diff.new as literal plain text',
        );

        assert.equal(/<script\b/i.test(rawHtml), false, 'Diff must never execute or inject <script>');
        assert.equal(/<b>updated<\/b>/i.test(rawHtml), false, 'Diff must escape <b> tags as plain text');
        assert.equal(
          /<a\b[^>]*href=/i.test(rawHtml),
          false,
          'URLs inside diff.old / diff.new must never become clickable <a> links',
        );
      } finally {
        h.unmount();
      }

      // Action with diff: null must not render diff <pre> columns
      const noDiff = createComponentHarness(ActionCard, {
        action: makeAction({ diff: null }),
        onApprove: () => {},
        onCancel: () => {},
      });
      try {
        noDiff.rerender();
        assert.equal(noDiff.findAll((n) => n.type === 'pre').length, 0);
      } finally {
        noDiff.unmount();
      }

      // Verify stylesheet defines side-by-side two-column layout and horizontal scrolling for diff <pre>
      const allCss = stripCssComments(
        walkFiles(SRC_DIR, (_full, name) => name.endsWith('.css'))
          .map((p) => fs.readFileSync(p, 'utf8'))
          .join('\n'),
      );
      assert.ok(
        /overflow-x\s*:\s*auto/.test(allCss),
        'Stylesheet must define horizontal scrolling (overflow-x: auto) for diff view',
      );
    });
  });

  describe('K7: Admin Security "Actions" page displays only C7 fields and never leaks payload or text', () => {
    it('test_k7_admin_actions_page_in_security_shows_only_c7_columns_and_blocks_non_admins', async () => {
      // 1. SideNav and router.js integration
      const sideNavMod = await loadSrcModule('components/SideNav.jsx');
      const SideNav = pickComponent(sideNavMod, ['SideNav']);
      const routerMod = await loadSrcModule('router.js');
      const apiMod = await loadSrcModule('api.js');

      let clickedSectionId = null;
      const navHarness = createComponentHarness(SideNav, {
        active: 'overview',
        onChange: (id) => {
          clickedSectionId = id;
        },
      });
      try {
        navHarness.rerender();
        const actionsNavBtn = navHarness.findButtonByText('Actions');
        assert.ok(actionsNavBtn, 'Security SideNav must include an "Actions" navigation item');
        actionsNavBtn.node.props.onClick?.({ preventDefault() {} });
        assert.ok(clickedSectionId, 'Clicking "Actions" in SideNav must pass its section id');
      } finally {
        navHarness.unmount();
      }

      const actionsSection = clickedSectionId || 'actions';
      assert.ok(
        routerMod.SECURITY_SECTIONS.includes(actionsSection),
        `router.SECURITY_SECTIONS must include "${actionsSection}"`,
      );
      assert.equal(routerMod.buildSecurityPath(actionsSection), `/security/${actionsSection}`);
      assert.equal(routerMod.parseRoute(`/security/${actionsSection}`).section, actionsSection);

      // 2. api.js GET /api/admin/actions helper
      const getAdminActions = findExportedFn(
        apiMod,
        ['getAdminActions', 'fetchAdminActions', 'listAdminActions'],
        /^(?:get|fetch|list)AdminActions$/i,
      );
      assert.equal(
        typeof getAdminActions,
        'function',
        'web/src/api.js must export a GET /api/admin/actions client helper',
      );

      // 3. Non-admin guard on <Security section="actions" />
      const securityMod = await loadSrcModule('pages/Security.jsx');
      const Security = pickComponent(securityMod, ['Security']);
      const nonAdminHtml = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(Security, {
            currentUser: REGULAR_USER,
            section: actionsSection,
          }),
        ),
      );
      assert.ok(nonAdminHtml.includes('Admins only.'), 'Non-admins must see "Admins only." on Security Actions');

      // 4. Full <Security /> render for admin with C7 rows containing extra adversarial payload/text fields
      const c7RowsWithAdversarialLeaks = [
        {
          id: ACTION_ID_1,
          created_at: '2026-12-08T10:00:00+00:00',
          kind: 'jira_task',
          origin: 'command',
          requested_by: 'ayse',
          approver: 'ayse',
          status: 'done',
          decided_at: '2026-12-08T10:02:00+00:00',
          result_ref: 'DEV-15',
          error_code: null,
          // Non-C7 fields that MUST NEVER appear on the admin Actions screen:
          title: 'LEAK-ACTION-TITLE-EXAMPLE-01',
          text: 'LEAK-ACTION-MESSAGE-EXAMPLE-01',
          payload: {
            title: 'LEAK-PAYLOAD-TITLE-EXAMPLE-01',
            text: 'LEAK-PAYLOAD-BODY-EXAMPLE-01',
          },
          fields: [{ label: 'Title', value: 'LEAK-FIELD-VALUE-EXAMPLE-01' }],
          diff: {
            path: 'LEAK-DIFF-PATH-EXAMPLE.py',
            old: 'LEAK-DIFF-OLD-EXAMPLE',
            new: 'LEAK-DIFF-NEW-EXAMPLE',
          },
          result_url: 'https://leak-result-url.example.test/browse/DEV-15',
        },
        {
          id: ACTION_ID_2,
          created_at: '2026-12-08T11:00:00+00:00',
          kind: 'github_pr',
          origin: 'assistant',
          requested_by: null,
          approver: 'ali',
          status: 'failed',
          decided_at: '2026-12-08T11:03:00+00:00',
          result_ref: null,
          error_code: 'ASSIGNEE_NO_ACCESS',
          title: 'LEAK-ACTION-TITLE-EXAMPLE-02',
          text: 'LEAK-ACTION-MESSAGE-EXAMPLE-02',
        },
      ];

      const forbiddenAdminStrings = [
        'LEAK-ACTION-TITLE-EXAMPLE-01',
        'LEAK-ACTION-MESSAGE-EXAMPLE-01',
        'LEAK-PAYLOAD-TITLE-EXAMPLE-01',
        'LEAK-PAYLOAD-BODY-EXAMPLE-01',
        'LEAK-FIELD-VALUE-EXAMPLE-01',
        'LEAK-DIFF-PATH-EXAMPLE.py',
        'LEAK-DIFF-OLD-EXAMPLE',
        'LEAK-DIFF-NEW-EXAMPLE',
        'https://leak-result-url.example.test/browse/DEV-15',
        'LEAK-ACTION-TITLE-EXAMPLE-02',
        'LEAK-ACTION-MESSAGE-EXAMPLE-02',
      ];

      const originalFetch = globalThis.fetch;
      const restoreRaf = withRafPolyfill();
      let adminActionsCalls = 0;

      globalThis.fetch = async (url) => {
        const parsed = new URL(String(url), 'http://localhost:8000');
        switch (parsed.pathname) {
          case '/api/admin/actions':
            adminActionsCalls += 1;
            return makeFetchResponse(200, { actions: c7RowsWithAdversarialLeaks });
          case '/api/admin/events':
            return makeFetchResponse(200, { events: [] });
          case '/api/admin/masked-texts':
            return makeFetchResponse(200, { items: [] });
          case '/api/admin/summary':
            return makeFetchResponse(200, {
              questions: 0,
              answered: 0,
              refused: 0,
              needs_target: 0,
              masked: 0,
              suspicious: 0,
              alarms: 0,
              errors: 0,
            });
          case '/api/admin/ai-calls':
            return makeFetchResponse(200, {
              totals: { calls: 0, tokens: 0, avg_duration_ms: 0, failed: 0 },
              calls: [],
            });
          case '/api/admin/sources':
            return makeFetchResponse(200, {
              slack: { last_sync: null, blocked_count: 0, channels: [] },
              jira: { configured: false, last_sync: null, blocked_count: 0, projects: [] },
            });
          case '/api/admin/repos':
            return makeFetchResponse(200, {
              configured: true,
              org: 'acme',
              last_sync: null,
              blocked_count: 0,
              repos: [],
            });
          case '/api/admin/people':
            return makeFetchResponse(200, { people: [] });
          case '/api/admin/sessions':
            return makeFetchResponse(200, { sessions: [] });
          case '/api/admin/detector':
            return makeFetchResponse(200, {
              status: 'ready',
              threshold: 0.98,
              last_measurement: null,
              recent: [],
            });
          case '/api/admin/flagged':
            return makeFetchResponse(200, { items: [] });
          default:
            throw new Error(`Unexpected admin fetch path: ${parsed.pathname}`);
        }
      };

      const secHarness = createComponentHarness(Security, {
        currentUser: ADMIN_USER,
        section: actionsSection,
      });

      try {
        secHarness.rerender();
        await flushAsync();
        secHarness.rerender();

        assert.ok(adminActionsCalls >= 1, 'Security Actions tab must fetch GET /api/admin/actions');

        const decodedHtml = secHarness.toDecodedHtml();
        const visibleText = secHarness.toText();

        // Expected C7 metadata fields are visible
        assert.ok(visibleText.includes('ayse'), 'Admin Actions table must display requested_by / approver "ayse"');
        assert.ok(visibleText.includes('ali'), 'Admin Actions table must display approver "ali"');
        assert.ok(visibleText.includes('DEV-15'), 'Admin Actions table must display result_ref "DEV-15"');
        assert.ok(
          /command/i.test(visibleText) && /assistant/i.test(visibleText),
          'Admin Actions table must display origin (command / assistant)',
        );
        assert.ok(
          /jira[_\s-]*task/i.test(visibleText) && /(?:github[_\s-]*pr|pull request)/i.test(visibleText),
          'Admin Actions table must display action kind',
        );
        assert.ok(
          /done/i.test(visibleText) && /failed/i.test(visibleText),
          'Admin Actions table must display action status',
        );
        assert.ok(
          visibleText.includes('ASSIGNEE_NO_ACCESS') || /cannot see this project|assignee/i.test(visibleText),
          'Admin Actions table must display error_code',
        );

        // Forbidden non-C7 text/payload/title/diff/url fields must NEVER appear anywhere in HTML
        for (const forbidden of forbiddenAdminStrings) {
          assert.equal(
            decodedHtml.includes(forbidden),
            false,
            `Admin Actions page must strictly show C7 metadata only and NEVER render "${forbidden}"`,
          );
        }
      } finally {
        secHarness.unmount();
        restoreRaf();
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe('K8: Existing Chat flows unchanged, zero new dependencies, App.jsx < 200 lines, and theme/security invariants', () => {
    it('test_k8_existing_chat_statuses_unchanged_and_architecture_theme_security_invariants_hold', async () => {
      // 1. Existing ok / no_access / needs_target responses in Chat stay intact without ActionCard buttons
      for (const [status, askResponse, expectedCopy] of [
        [
          'ok',
          {
            request_id: 'req-ok-1',
            status: 'ok',
            answer: 'In #dev the refund service is deployed.',
            sources: [
              {
                id: 'C01:1700000001.000100',
                source: 'slack',
                channel: 'dev',
                author: 'Deniz Aydın',
                time: '2026-12-08T10:00:00+00:00',
                text: 'Refund service deployed.',
              },
            ],
            removed_messages: [],
            security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
          },
          'In #dev the refund service is deployed.',
        ],
        [
          'no_access',
          {
            request_id: 'req-no-access-1',
            status: 'no_access',
            answer: 'There is no channel, project or repository you can ask about with this name.',
            sources: [],
            removed_messages: [],
            security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
          },
          'Access Restricted',
        ],
        [
          'needs_target',
          {
            request_id: 'req-needs-target-1',
            status: 'needs_target',
            answer: 'Which channel, project or repository? Pick one with #, @ or repo:.',
            sources: [],
            removed_messages: [],
            security: { blocked: 0, masked: 0, suspicious: 0, alarm: false },
          },
          'Which channel, project or repository?',
        ],
      ]) {
        const session = await mountChatAndProposeAction({
          question: '#dev summary',
          askResponse,
        });
        try {
          const text = session.harness.toText();
          assert.ok(text.includes(expectedCopy), `Chat status "${status}" must render "${expectedCopy}"`);
          assert.equal(
            session.harness.findButtonByText(/^Yes, (?:add|send|post|open)/),
            null,
            `Chat status "${status}" must not render ActionCard approval buttons`,
          );
        } finally {
          session.cleanup();
        }
      }

      // 2. Zero new dependencies in web/package.json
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

      // 3. App.jsx stays under 200 lines
      const appLines = fs.readFileSync(path.join(SRC_DIR, 'App.jsx'), 'utf8').split(/\r?\n/).length;
      assert.ok(appLines < 200, `web/src/App.jsx must remain under 200 lines, got ${appLines}`);

      // 4. Light + dark theme tokens: zero raw hex/rgb/hsl color literals outside theme.css
      const cssFiles = walkFiles(
        SRC_DIR,
        (fullPath, name) =>
          name.endsWith('.css') && path.resolve(fullPath) !== path.resolve(THEME_CSS_PATH),
      );
      const jsFiles = walkFiles(
        SRC_DIR,
        (_fullPath, name) => /\.jsx?$/.test(name) && !PREVIEW_FILENAMES.has(name),
      );

      const hexRe = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-zA-Z_-])/g;
      const funcRe = /\b(?:rgba?|hsla?)\s*\(/gi;
      const colorViolations = [];

      for (const file of [...cssFiles, ...jsFiles]) {
        const raw = fs.readFileSync(file, 'utf8');
        const stripped = file.endsWith('.css') ? stripCssComments(raw) : stripJsComments(raw);
        const rel = path.relative(WEB_DIR, file);
        for (const m of stripped.matchAll(hexRe)) colorViolations.push(`${rel}: ${m[0]}`);
        for (const m of stripped.matchAll(funcRe)) colorViolations.push(`${rel}: ${m[0]}`);
      }
      assert.deepEqual(
        colorViolations,
        [],
        `No raw color literals allowed outside web/src/theme.css:\n${colorViolations.join('\n')}`,
      );

      // 5. No dangerouslySetInnerHTML / raw DOM HTML injection or browser storage in action/admin modules
      for (const file of jsFiles) {
        const stripped = stripJsComments(fs.readFileSync(file, 'utf8'));
        assert.equal(
          /dangerouslySetInnerHTML|\.\s*innerHTML\s*=|\.\s*outerHTML\s*=|document\.write\s*\(|\beval\s*\(/.test(
            stripped,
          ),
          false,
          `Unsafe HTML injection API must never be used in ${path.relative(WEB_DIR, file)}`,
        );
      }

      const storageCheckedFiles = [
        path.join(SRC_DIR, 'api.js'),
        path.join(SRC_DIR, 'components', 'ActionCard.jsx'),
        path.join(PAGES_DIR, 'Chat.jsx'),
        path.join(PAGES_DIR, 'Security.jsx'),
        ...walkFiles(SECURITY_PAGES_DIR, (_full, name) => /\.jsx?$/.test(name)),
      ].filter((p) => fs.existsSync(p));

      for (const file of storageCheckedFiles) {
        const stripped = stripJsComments(fs.readFileSync(file, 'utf8'));
        assert.equal(
          /\blocalStorage\b|\bsessionStorage\b/.test(stripped),
          false,
          `${path.relative(WEB_DIR, file)} must not read or write localStorage or sessionStorage`,
        );
      }
    });
  });
});
