// S6-03 screen tests: repo map view, repo row (status text + open button), API helpers, Security wiring.
// Written from S6-03-TEKNIK-ARAYUZ section 5 before the code exists. No network, no DOM library: components are
// rendered with renderToStaticMarkup, and click handlers are found by expanding the element tree. A function
// component that needs hooks cannot be expanded; it stays a leaf (its markup is still checked with the static render).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(TESTS_DIR, '..', 'src');

const moduleCache = new Map();

async function loadSrcModule(relFromSrc) {
  const absPath = path.join(SRC_DIR, relFromSrc);
  assert.ok(fs.existsSync(absPath), `Expected module web/src/${relFromSrc} to exist`);
  if (!moduleCache.has(absPath)) {
    const loaded = await runnerImport(`./src/${relFromSrc}`);
    moduleCache.set(absPath, loaded.module);
  }
  return moduleCache.get(absPath);
}

function decodeHtml(html) {
  return html
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

function render(Component, props) {
  return decodeHtml(renderToStaticMarkup(React.createElement(Component, props)));
}

function textOf(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function buttonsOf(html) {
  const found = [];
  for (const match of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    found.push({ text: textOf(match[2]), disabled: /\bdisabled(=|\s|$)/.test(match[1]), attrs: match[1] });
  }
  return found;
}

function count(text, needle) {
  return text.split(needle).length - 1;
}

/** Runs a component function with minimal stand-ins for hooks (state stays at its initial value, effects never run). */
function callComponent(type, props) {
  const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (!internals) return type(props);
  const previous = internals.H;
  internals.H = {
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useReducer: (_reducer, initial) => [initial, () => {}],
    useRef: (initial) => ({ current: initial }),
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useEffect() {},
    useLayoutEffect() {},
    useId: () => 'id',
    useContext: (context) => context._currentValue,
  };
  try {
    return type(props);
  } finally {
    internals.H = previous;
  }
}

/** Expands function components to host elements; a component that cannot run outside a render stays a leaf. */
function expand(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) {
    node.forEach((child) => expand(child, out));
    return out;
  }
  if (typeof node !== 'object' || !node.type) return out;
  if (typeof node.type === 'function') {
    let inner;
    try {
      inner = callComponent(node.type, node.props || {});
    } catch {
      return out;
    }
    return expand(inner, out);
  }
  if (node.type === React.Fragment) return expand(node.props.children, out);
  out.push(node);
  return expand(node.props && node.props.children, out);
}

function elementText(element) {
  const parts = [];
  (function walk(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return;
    if (typeof node === 'string' || typeof node === 'number') parts.push(String(node));
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node.props) {
      if (typeof node.type === 'function') {
        try {
          walk(callComponent(node.type, node.props));
          return;
        } catch {
          // fall through to the plain children
        }
      }
      walk(node.props.children);
    }
  })(element);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

function clickables(tree, label) {
  return expand(tree).filter((el) => typeof el.props.onClick === 'function' && elementText(el) === label);
}

const PAYMENTS = {
  repo_id: '5001',
  full_name: 'acme-test/payments',
  status: 'allowed',
  map_status: 'ready',
  map_updated_at: '2026-12-11T12:00:00+00:00',
  files: 4,
  skipped: 1,
  collaborators: 4,
};
const INFRA = { ...PAYMENTS, repo_id: '5002', full_name: 'acme-test/infra', status: 'excluded', map_status: 'none', collaborators: 3 };

const T = '2026-12-11T14:05:00+00:00';
const LINES = [
  { path: '', line: 'Small payments service.', edited: false, file_changed: false, updated_at: T },
  { path: 'src/', line: 'Source code.', edited: false, file_changed: false, updated_at: T },
  { path: 'src/refunds/service.py', line: 'Refunds an order.', edited: true, file_changed: true, updated_at: T },
  { path: 'tests/test_charge.py', line: 'Tests charging.', edited: false, file_changed: false, updated_at: T },
];
const UPDATES = [
  { id: 3, created_at: T, trigger: 'auto', files_new: 1, files_changed: 0, files_deleted: 0, result: 'ok', ai_calls: 1 },
  { id: 2, created_at: T, trigger: 'rebuild', files_new: 0, files_changed: 4, files_deleted: 0, result: 'ok', ai_calls: 2 },
  { id: 1, created_at: T, trigger: 'added', files_new: 5, files_changed: 0, files_deleted: 0, result: 'ok', ai_calls: 2 },
];

function mapResource(overrides = {}) {
  return {
    status: 'ok',
    error: null,
    data: { map_status: 'ready', map_updated_at: T, lines: LINES, updates: UPDATES, ...overrides },
  };
}

async function repoMapModule() {
  const mod = await loadSrcModule('pages/security/RepoMap.jsx');
  assert.equal(typeof mod.RepoMapView, 'function', 'RepoMap.jsx must export RepoMapView');
  assert.equal(mod.default, mod.RepoMapView, 'RepoMapView must also be the default export');
  return mod;
}

function view(mod, props = {}) {
  return render(mod.RepoMapView, {
    repo: PAYMENTS,
    map: mapResource(),
    onBack() {},
    onRebuild() {},
    onEdit() {},
    onCancelEdit() {},
    onSave() {},
    ...props,
  });
}

describe('S6-03 mapStatusText and the repo row', () => {
  it('mapStatusText maps the four states and nothing else', async () => {
    const mod = await loadSrcModule('pages/security/Repositories.jsx');
    assert.equal(mod.mapStatusText('building'), 'Writing the repo map…');
    assert.equal(mod.mapStatusText('ready'), 'Repo map ready');
    assert.equal(mod.mapStatusText('error'), 'Repo map failed');
    for (const other of ['none', '', undefined, null, 'weird', 5]) {
      assert.equal(mod.mapStatusText(other), '', String(other));
    }
  });

  it('an allowed repo shows its map status and its name is a button that opens the map', async () => {
    const mod = await loadSrcModule('pages/security/Repositories.jsx');
    const opened = [];
    const resource = {
      status: 'ok',
      error: null,
      data: { configured: true, org: 'acme-test', last_sync: null, blocked_count: 0, repos: [PAYMENTS, INFRA] },
    };
    const props = { repos: resource, onAdd() {}, onRemove() {}, onOpenMap: (id) => opened.push(id) };
    const html = render(mod.ReposTab, props);
    assert.ok(textOf(html).includes('Repo map ready'));
    const openButtons = [...html.matchAll(/<button\b[^>]*data-testid="repo-open-map"[^>]*>([\s\S]*?)<\/button>/g)];
    assert.equal(openButtons.length, 1, 'only the allowed row has the open button');
    assert.equal(textOf(openButtons[0][1]), 'acme-test/payments');
    const tree = callComponent(mod.ReposTab, props);
    const open = expand(tree).filter((el) => el.props['data-testid'] === 'repo-open-map');
    assert.equal(open.length, 1);
    open[0].props.onClick();
    assert.deepEqual(opened, ['5001']);
    // an excluded repo's name is plain text, and its map status is not shown
    const excluded = { ...INFRA, map_status: 'building' };
    const other = render(mod.ReposTab, {
      ...props,
      repos: { ...resource, data: { ...resource.data, repos: [excluded] } },
    });
    assert.ok(textOf(other).includes('acme-test/infra'));
    assert.ok(!other.includes('repo-open-map'));
    assert.ok(!textOf(other).includes('Writing the repo map'));
  });

  it('a map status of none shows no map text, and onOpenMap is optional', async () => {
    const mod = await loadSrcModule('pages/security/Repositories.jsx');
    const resource = {
      status: 'ok',
      error: null,
      data: {
        configured: true,
        org: 'o',
        last_sync: null,
        blocked_count: 0,
        repos: [{ ...PAYMENTS, map_status: 'none' }],
      },
    };
    const html = render(mod.ReposTab, { repos: resource, onAdd() {}, onRemove() {} });
    assert.ok(!/Repo map|Writing the repo map/.test(textOf(html)));
    assert.ok(textOf(html).includes('acme-test/payments'));
  });
});

describe('S6-03 updateText and constants', () => {
  it('MAP_LINE_REFUSED_TEXT is the fixed sentence', async () => {
    const mod = await repoMapModule();
    assert.equal(mod.MAP_LINE_REFUSED_TEXT, 'This line was refused by the security check.');
  });

  it('updateText: label, parts and time', async () => {
    const mod = await repoMapModule();
    const { formatShortTime } = await loadSrcModule('format.js');
    const time = formatShortTime(T);
    const make = (trigger, result, n = 0, c = 0, d = 0) => ({
      id: 1, created_at: T, trigger, result, files_new: n, files_changed: c, files_deleted: d, ai_calls: 1,
    });
    assert.equal(mod.updateText(make('auto', 'ok', 1)), `Updated · 1 new file · ${time}`);
    assert.equal(mod.updateText(make('added', 'ok', 5)), `Built · 5 new files · ${time}`);
    assert.equal(mod.updateText(make('auto', 'ok', 0, 2, 1)), `Updated · 2 changed files, 1 deleted file · ${time}`);
    assert.equal(mod.updateText(make('auto', 'ok', 1, 1, 1)), `Updated · 1 new file, 1 changed file, 1 deleted file · ${time}`);
    assert.equal(mod.updateText(make('rebuild', 'ok', 0, 4, 0)), `Rebuilt · 4 changed files · ${time}`);
    assert.equal(mod.updateText(make('rebuild', 'ok')), `Rebuilt · no file changes · ${time}`);
    assert.equal(mod.updateText(make('auto', 'ok')), `Updated · no file changes · ${time}`);
    assert.equal(mod.updateText(make('auto', 'limit')), `Daily limit reached · ${time}`);
    assert.equal(mod.updateText(make('added', 'limit')), `Daily limit reached · ${time}`);
    assert.equal(mod.updateText(make('auto', 'error')), `Updated failed · ${time}`);
    assert.equal(mod.updateText(make('added', 'error', 5)), `Built failed · ${time}`);
    assert.equal(mod.updateText(make('rebuild', 'error')), `Rebuilt failed · ${time}`);
  });
});

describe('S6-03 RepoMapView', () => {
  it('shows the repo name, Back, Rebuild, the status text, every line and the update history', async () => {
    const mod = await repoMapModule();
    const { formatShortTime } = await loadSrcModule('format.js');
    const html = view(mod);
    const text = textOf(html);
    assert.ok(text.includes('acme-test/payments'));
    assert.ok(text.includes('Repo map ready'));
    const labels = buttonsOf(html).map((b) => b.text);
    assert.ok(labels.includes('Back') && labels.includes('Rebuild'));
    assert.equal(count(html, 'data-testid="map-line"'), 4);
    for (const line of LINES) assert.ok(text.includes(line.line), line.line);
    for (const shown of ['src/', 'src/refunds/service.py', 'tests/test_charge.py']) assert.ok(text.includes(shown), shown);
    assert.ok(text.includes('Repository'), 'the line with an empty path is called Repository');
    assert.equal(count(html, 'data-testid="map-update"'), 3);
    const time = formatShortTime(T);
    for (const expected of [`Updated · 1 new file · ${time}`, `Rebuilt · 4 changed files · ${time}`, `Built · 5 new files · ${time}`]) {
      assert.ok(text.includes(expected), expected);
    }
  });

  it('marks an edited line and a file changed since the edit, only where they apply', async () => {
    const mod = await repoMapModule();
    const text = textOf(view(mod));
    assert.equal(count(text, 'edited by admin'), 1);
    assert.equal(count(text, 'file changed since your edit'), 1);
    const plain = textOf(view(mod, {
      map: mapResource({ lines: LINES.map((l) => ({ ...l, edited: false, file_changed: false })) }),
    }));
    assert.ok(!plain.includes('edited by admin') && !plain.includes('file changed since your edit'));
    const onlyEdited = textOf(view(mod, {
      map: mapResource({ lines: LINES.map((l) => ({ ...l, file_changed: false })) }),
    }));
    assert.equal(count(onlyEdited, 'edited by admin'), 1);
    assert.ok(!onlyEdited.includes('file changed since your edit'));
  });

  it('has an Edit button per line that calls onEdit with the path (the repo line is the empty path)', async () => {
    const mod = await repoMapModule();
    const edited = [];
    const props = {
      repo: PAYMENTS, map: mapResource(), onBack() {}, onRebuild() {}, onCancelEdit() {}, onSave() {},
      onEdit: (p) => edited.push(p),
    };
    assert.equal(buttonsOf(view(mod)).filter((b) => b.text === 'Edit').length, 4);
    const buttons = clickables(callComponent(mod.RepoMapView, props), 'Edit');
    assert.equal(buttons.length, 4);
    buttons.forEach((b) => b.props.onClick());
    assert.deepEqual(edited, ['', 'src/', 'src/refunds/service.py', 'tests/test_charge.py']);
  });

  it('Back and Rebuild call their handlers; Rebuild is disabled while busy', async () => {
    const mod = await repoMapModule();
    const log = [];
    const props = {
      repo: PAYMENTS, map: mapResource(), onEdit() {}, onCancelEdit() {}, onSave() {},
      onBack: () => log.push('back'), onRebuild: () => log.push('rebuild'),
    };
    const tree = callComponent(mod.RepoMapView, props);
    clickables(tree, 'Back')[0].props.onClick();
    clickables(tree, 'Rebuild')[0].props.onClick();
    assert.deepEqual(log, ['back', 'rebuild']);
    const idle = buttonsOf(view(mod)).find((b) => b.text === 'Rebuild');
    const busy = buttonsOf(view(mod, { rebuildBusy: true })).find((b) => b.text === 'Rebuild');
    assert.ok(!idle.disabled && busy.disabled);
  });

  it('editing state: a textarea with the line, Save and Cancel for that line only', async () => {
    const mod = await repoMapModule();
    const html = view(mod, { editingPath: 'src/refunds/service.py' });
    assert.equal(count(html, '<textarea'), 1);
    assert.ok(/<textarea[^>]*>Refunds an order\.<\/textarea>/.test(html), 'the line is the initial value');
    const labels = buttonsOf(html).map((b) => b.text);
    assert.equal(labels.filter((t) => t === 'Save').length, 1);
    assert.equal(labels.filter((t) => t === 'Cancel').length, 1);
    assert.ok(labels.filter((t) => t === 'Edit').length >= 3, 'the other lines keep their Edit button');
    assert.equal(count(view(mod), '<textarea'), 0);
    const empty = view(mod, { editingPath: '' });  // the repo line is editable, the empty path is a real path
    assert.equal(count(empty, '<textarea'), 1);
    assert.ok(/<textarea[^>]*>Small payments service\.<\/textarea>/.test(empty));
  });

  it('Save is disabled only for the line that is being saved; Save and Cancel call the handlers', async () => {
    const mod = await repoMapModule();
    const saveButton = (props) => buttonsOf(view(mod, props)).find((b) => b.text === 'Save');
    assert.ok(!saveButton({ editingPath: 'src/', savingPath: null }).disabled);
    assert.ok(saveButton({ editingPath: 'src/', savingPath: 'src/' }).disabled);
    assert.ok(!saveButton({ editingPath: 'src/', savingPath: 'tests/test_charge.py' }).disabled);
    const log = [];
    const props = {
      repo: PAYMENTS, map: mapResource(), editingPath: 'src/', onBack() {}, onRebuild() {}, onEdit() {},
      onCancelEdit: () => log.push('cancel'), onSave: (p, text) => log.push(['save', p, text]),
    };
    const tree = callComponent(mod.RepoMapView, props);
    const cancels = clickables(tree, 'Cancel');
    assert.equal(cancels.length, 1, 'one Cancel button with an onClick');
    cancels[0].props.onClick();
    assert.deepEqual(log, ['cancel']);
    const saves = clickables(tree, 'Save');
    assert.equal(saves.length, 1, 'one Save button with an onClick');
    saves[0].props.onClick();  // the text was not typed into, so it is still the stored line
    assert.equal(log.length, 2);
    const [, savedPath, savedText] = log[1];
    assert.equal(savedPath, 'src/');
    assert.equal(savedText, 'Source code.');
  });

  it('shows the save error next to the editor: the fixed text for MAP_LINE_REFUSED, the message otherwise', async () => {
    const mod = await repoMapModule();
    const refused = textOf(view(mod, {
      editingPath: 'src/', saveError: { code: 'MAP_LINE_REFUSED', message: 'whatever the server says' },
    }));
    assert.ok(refused.includes(mod.MAP_LINE_REFUSED_TEXT));
    const other = textOf(view(mod, {
      editingPath: 'src/', saveError: { code: 'INVALID_REQUEST', message: 'Could not save this line.' },
    }));
    assert.ok(other.includes('Could not save this line.') && !other.includes(mod.MAP_LINE_REFUSED_TEXT));
    assert.ok(!textOf(view(mod, { editingPath: 'src/' })).includes('refused'));
  });

  it('shows the notice', async () => {
    const mod = await repoMapModule();
    assert.ok(textOf(view(mod, { notice: 'Rebuild started.' })).includes('Rebuild started.'));
    assert.ok(!textOf(view(mod)).includes('Rebuild started.'));
  });

  it('empty lines: the building text while building, else "No repo map yet."', async () => {
    const mod = await repoMapModule();
    const building = textOf(view(mod, { map: mapResource({ map_status: 'building', lines: [], updates: [] }) }));
    assert.ok(building.includes('Writing the repo map…'));
    assert.ok(!building.includes('No repo map yet.'));
    for (const status of ['none', 'ready', 'error']) {
      const text = textOf(view(mod, { map: mapResource({ map_status: status, lines: [], updates: [] }) }));
      assert.ok(text.includes('No repo map yet.'), status);
      assert.equal(count(view(mod, { map: mapResource({ map_status: status, lines: [], updates: [] }) }), 'data-testid="map-line"'), 0);
    }
  });

  it('shows the failed status', async () => {
    const mod = await repoMapModule();
    assert.ok(textOf(view(mod, { map: mapResource({ map_status: 'error' }) })).includes('Repo map failed'));
    assert.ok(textOf(view(mod, { map: mapResource({ map_status: 'building' }) })).includes('Writing the repo map…'));
  });

  it('loading and error resources show no lines and do not crash', async () => {
    const mod = await repoMapModule();
    const loading = view(mod, { map: { status: 'loading', data: null, error: null } });
    assert.equal(count(loading, 'data-testid="map-line"'), 0);
    const failed = view(mod, { map: { status: 'error', data: null, error: { code: 'SERVER_ERROR', message: 'Boom happened' } } });
    assert.equal(count(failed, 'data-testid="map-line"'), 0);
    assert.ok(textOf(failed).includes('Boom happened') || textOf(failed).includes('SERVER_ERROR'));
  });

  it('a line or a path written like markup is shown as text, not as HTML; no GitHub link; no dangerouslySetInnerHTML', async () => {
    const mod = await repoMapModule();
    const evil = [
      { path: 'src/<b>x</b>.py', line: '<img src=x onerror=alert(1)> [click](https://evil.example)', edited: false, file_changed: false, updated_at: T },
    ];
    const raw = renderToStaticMarkup(
      React.createElement(mod.RepoMapView, {
        repo: PAYMENTS, map: mapResource({ lines: evil }), onBack() {}, onRebuild() {}, onEdit() {}, onCancelEdit() {}, onSave() {},
      }),
    );
    assert.ok(!raw.includes('<img') && !raw.includes('<b>x'), 'escaped');
    assert.ok(!/<a\b/.test(raw), 'no anchor at all: a line is never a link');
    const editing = renderToStaticMarkup(
      React.createElement(mod.RepoMapView, {
        repo: PAYMENTS, map: mapResource({ lines: evil }), editingPath: 'src/<b>x</b>.py',
        onBack() {}, onRebuild() {}, onEdit() {}, onCancelEdit() {}, onSave() {},
      }),
    );
    assert.ok(!editing.includes('<img'));
    assert.ok(!/href="[^"]*github\.com/.test(view(mod)), 'no link to GitHub');
    const src = fs.readFileSync(path.join(SRC_DIR, 'pages/security/RepoMap.jsx'), 'utf8');
    assert.ok(!/dangerouslySetInnerHTML/.test(src));
  });
});

describe('S6-03 api helpers', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function fakeFetch(status, body) {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), init });
      return { status, ok: status >= 200 && status < 300, headers: new Headers(), json: async () => body };
    };
    return calls;
  }

  it('getAdminRepoMap is a GET of the map with the cookie; the id is encoded', async () => {
    const api = await loadSrcModule('api.js');
    const body = { map_status: 'ready', map_updated_at: null, lines: [], updates: [] };
    const calls = fakeFetch(200, body);
    assert.deepEqual(await api.getAdminRepoMap('5001'), body);
    assert.equal(calls[0].url, `${api.API_URL}/api/admin/repos/5001/map`);
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.credentials, 'include');
    await api.getAdminRepoMap('a/b?c');
    assert.equal(calls[1].url, `${api.API_URL}/api/admin/repos/a%2Fb%3Fc/map`);
  });

  it('saveAdminRepoMapLine is a PUT with a JSON body {path, line} and returns null on 204', async () => {
    const api = await loadSrcModule('api.js');
    const calls = fakeFetch(204, null);
    assert.equal(await api.saveAdminRepoMapLine('5001', 'src/refunds/service.py', 'Refunds an order.'), null);
    assert.equal(calls[0].url, `${api.API_URL}/api/admin/repos/5001/map`);
    assert.equal(calls[0].init.method, 'PUT');
    assert.equal(calls[0].init.credentials, 'include');
    assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(calls[0].init.body), { path: 'src/refunds/service.py', line: 'Refunds an order.' });
    await api.saveAdminRepoMapLine('a/b', '', 'x');
    assert.equal(calls[1].url, `${api.API_URL}/api/admin/repos/a%2Fb/map`);
    assert.deepEqual(JSON.parse(calls[1].init.body), { path: '', line: 'x' });
  });

  it('saveAdminRepoMapLine rejects with the server code (MAP_LINE_REFUSED)', async () => {
    const api = await loadSrcModule('api.js');
    fakeFetch(422, { error: { code: 'MAP_LINE_REFUSED', message: 'This line was refused by the security check.' } });
    await assert.rejects(api.saveAdminRepoMapLine('5001', 'README.md', 'x'), (error) => {
      assert.equal(error.code, 'MAP_LINE_REFUSED');
      assert.equal(error.status, 422);
      return true;
    });
  });

  it('rebuildAdminRepoMap POSTs an empty JSON body and returns the started flag', async () => {
    const api = await loadSrcModule('api.js');
    const calls = fakeFetch(202, { started: true });
    assert.deepEqual(await api.rebuildAdminRepoMap('5001'), { started: true });
    assert.equal(calls[0].url, `${api.API_URL}/api/admin/repos/5001/rebuild`);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.credentials, 'include');
    assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(calls[0].init.body), {});
    await api.rebuildAdminRepoMap('a/b?c');
    assert.equal(calls[1].url, `${api.API_URL}/api/admin/repos/a%2Fb%3Fc/rebuild`);
  });

  it('a 401 / 403 of the new helpers becomes the usual ApiError', async () => {
    const api = await loadSrcModule('api.js');
    fakeFetch(403, { error: { code: 'FORBIDDEN', message: 'no' } });
    await assert.rejects(api.getAdminRepoMap('5001'), (error) => error.code === 'FORBIDDEN');
    fakeFetch(401, { error: { code: 'UNAUTHENTICATED', message: 'no' } });
    await assert.rejects(api.rebuildAdminRepoMap('5001'), (error) => error.code === 'UNAUTHENTICATED');
  });
});

describe('S6-03 Security page wiring', () => {
  it('opening a repo shows RepoMapView and loads the map; Save and Rebuild are wired with their notices', () => {
    const security = fs.readFileSync(path.join(SRC_DIR, 'pages/Security.jsx'), 'utf8');
    assert.ok(/RepoMapView/.test(security), 'Security.jsx renders RepoMapView');
    assert.ok(/getAdminRepoMap/.test(security), 'it loads the map');
    assert.ok(/saveAdminRepoMapLine/.test(security), 'Save is wired');
    assert.ok(/rebuildAdminRepoMap/.test(security), 'Rebuild is wired');
    assert.ok(/onOpenMap/.test(security), 'the repo list gets onOpenMap');
    assert.ok(security.includes('Rebuild started.'));
    assert.ok(security.includes('A sync is running. Try Rebuild again in a minute.'));
    assert.ok(!/dangerouslySetInnerHTML/.test(security));
  });
});
