import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(TESTS_DIR, '..');
const REPO_DIR = path.resolve(WEB_DIR, '..');
const E2E_DIR = path.join(WEB_DIR, 'e2e');
const PLAYWRIGHT_CONFIG_PATH = path.join(WEB_DIR, 'playwright.config.js');
const START_SERVER_PATH = path.join(E2E_DIR, 'start_server.py');
const ROOT_README_PATH = path.join(REPO_DIR, 'README.md');
const ROOT_GITIGNORE_PATH = path.join(REPO_DIR, '.gitignore');
const WEB_GITIGNORE_PATH = path.join(WEB_DIR, '.gitignore');
const ESLINT_CONFIG_PATH = path.join(WEB_DIR, 'eslint.config.js');
const SERVER_APP_DIR = path.join(REPO_DIR, 'server', 'app');
const SERVER_REQUIREMENTS_PATH = path.join(REPO_DIR, 'server', 'requirements.txt');
const DOTENV_PATH = path.join(REPO_DIR, '.env');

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

function stripJsComments(source) {
  const withoutBlock = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return withoutBlock
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|[^:\\])\/\/.*$/, '$1'))
    .join('\n');
}

function stripPyComments(source) {
  return source
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, ''))
    .join('\n');
}

function resolvePythonCommand() {
  for (const candidate of ['python', 'python3']) {
    const probe = spawnSync(candidate, ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    if (!probe.error && probe.status === 0) {
      return candidate;
    }
  }
  return null;
}

function snapshotFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return { exists: false, hash: null };
  }
  const bytes = fs.readFileSync(filePath);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  return { exists: true, hash };
}

async function loadPlaywrightConfig() {
  assert.ok(
    fs.existsSync(PLAYWRIGHT_CONFIG_PATH),
    'Expected web/playwright.config.js to exist',
  );
  const loaded = await import(pathToFileURL(PLAYWRIGHT_CONFIG_PATH).href);
  const config = loaded?.default ?? loaded;
  assert.ok(config && typeof config === 'object', 'playwright.config.js must export a config object');
  return config;
}

function collectE2eJsSource() {
  const jsFiles = walkFiles(E2E_DIR, (_full, name) => /\.(?:[cm]?js|jsx)$/.test(name));
  const configText = fs.existsSync(PLAYWRIGHT_CONFIG_PATH)
    ? fs.readFileSync(PLAYWRIGHT_CONFIG_PATH, 'utf8')
    : '';
  const e2eTexts = jsFiles.map((f) => fs.readFileSync(f, 'utf8'));
  return {
    jsFiles,
    specFiles: jsFiles.filter((f) => f.endsWith('.spec.js')),
    combinedE2eJs: e2eTexts.join('\n'),
    combinedWithConfig: [configText, ...e2eTexts].join('\n'),
  };
}

describe('S6-23: Automated browser E2E demo flow (Playwright)', () => {
  describe('K1: npm run e2e configuration, server + Vite lifecycle, and all 8 independent demo scenarios', () => {
    it('test_k1_package_json_adds_playwright_as_dev_dependency_only_and_defines_e2e_script', () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'package.json'), 'utf8'));

      // Runtime dependencies must never gain Playwright or any new library
      assert.deepEqual(
        Object.keys(pkg.dependencies || {}).sort(),
        ['react', 'react-dom'],
        'Runtime dependencies in web/package.json must stay strictly ["react", "react-dom"]',
      );

      // @playwright/test is the single approved devDependency addition
      const devDeps = Object.keys(pkg.devDependencies || {}).sort();
      assert.ok(
        devDeps.includes('@playwright/test'),
        'web/package.json devDependencies must include "@playwright/test"',
      );
      assert.deepEqual(
        devDeps,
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
        'Only @playwright/test may be added to web/package.json devDependencies',
      );

      // Existing unit test command stays untouched; new e2e script runs Playwright
      assert.equal(
        pkg.scripts?.test,
        'node --test tests/*.test.js',
        'npm test must remain unchanged',
      );
      assert.equal(typeof pkg.scripts?.e2e, 'string', 'web/package.json must define scripts.e2e');
      assert.match(
        pkg.scripts.e2e,
        /\bplaywright\s+test\b/,
        `scripts.e2e must run "playwright test", got: "${pkg.scripts.e2e}"`,
      );
    });

    it('test_k1_playwright_config_manages_both_server_and_vite_lifecycle', async () => {
      const config = await loadPlaywrightConfig();
      const rawConfig = fs.readFileSync(PLAYWRIGHT_CONFIG_PATH, 'utf8');

      // Test directory points to web/e2e
      const resolvedTestDir = path.resolve(WEB_DIR, config.testDir || 'e2e');
      assert.equal(
        resolvedTestDir,
        path.resolve(E2E_DIR),
        `playwright.config.js testDir must resolve to web/e2e, got ${resolvedTestDir}`,
      );

      // Must manage both start_server.py and Vite automatically (via webServer array and/or globalSetup)
      const webServers = Array.isArray(config.webServer)
        ? config.webServer
        : config.webServer
          ? [config.webServer]
          : [];
      const serverCommands = webServers
        .map((ws) => String(ws?.command || ''))
        .join('\n');

      let setupAndConfigText = `${rawConfig}\n${serverCommands}`;
      for (const hookPath of [config.globalSetup, config.globalTeardown]) {
        if (typeof hookPath === 'string' && hookPath.trim()) {
          const absHook = path.resolve(WEB_DIR, hookPath);
          assert.ok(fs.existsSync(absHook), `Referenced Playwright hook ${hookPath} must exist`);
          setupAndConfigText += `\n${fs.readFileSync(absHook, 'utf8')}`;
        }
      }

      assert.ok(
        webServers.length >= 1 || Boolean(config.globalSetup),
        'playwright.config.js must configure webServer (and/or globalSetup) to start services automatically',
      );
      assert.match(
        setupAndConfigText,
        /start_server\.py/,
        'Playwright lifecycle must start web/e2e/start_server.py automatically',
      );
      assert.match(
        setupAndConfigText,
        /\bvite\b|\bnpm\s+run\s+(?:dev|preview)\b/,
        'Playwright lifecycle must start the Vite frontend server automatically',
      );
    });

    it('test_k1_e2e_specs_cover_all_eight_demo_scenarios_with_independent_sessions_and_preserve_s6_07', () => {
      // Existing S6-07 standalone Python script and README must remain intact
      assert.ok(
        fs.existsSync(path.join(E2E_DIR, 's6_07_github_flow.py')),
        'Existing web/e2e/s6_07_github_flow.py must be preserved',
      );
      assert.ok(
        fs.existsSync(path.join(E2E_DIR, 'README.md')),
        'Existing web/e2e/README.md must be preserved',
      );
      assert.ok(fs.existsSync(START_SERVER_PATH), 'Expected web/e2e/start_server.py to exist');

      // Zero *.test.js files in web/e2e/ (must never collide with node --test)
      const strayNodeTests = walkFiles(E2E_DIR, (_full, name) => name.endsWith('.test.js'));
      assert.deepEqual(strayNodeTests, [], 'web/e2e/ must contain zero *.test.js files');

      const { specFiles, combinedE2eJs, combinedWithConfig } = collectE2eJsSource();
      assert.ok(
        specFiles.length >= 1,
        'Expected at least one Playwright *.spec.js file under web/e2e/',
      );

      const strippedSpecs = stripJsComments(combinedE2eJs);
      const testBlocks = strippedSpecs.match(/\btest\s*\(/g) || [];
      assert.ok(
        testBlocks.length >= 8,
        `Expected at least 8 independent Playwright test(...) blocks for the 8 scenarios, found ${testBlocks.length}`,
      );

      // Test passwords must be generated dynamically at runtime, never hardcoded to TEST-password-2026
      const startServerPy = fs.readFileSync(START_SERVER_PATH, 'utf8');
      const allE2eCode = `${combinedWithConfig}\n${startServerPy}`;
      assert.equal(
        allE2eCode.includes('TEST-password-2026'),
        false,
        'E2E suite must generate test passwords dynamically rather than hardcoding TEST-password-2026',
      );
      assert.match(
        allE2eCode,
        /\b(?:randomBytes|randomUUID|randomInt|getRandomValues|token_urlsafe|token_hex|secrets\.choice|urandom|uuid4)\b/,
        'E2E suite must generate test account passwords dynamically at runtime',
      );

      // Scenario 1: ali sign-in -> #dev summary -> answer, sources, "Held-back messages" box
      assert.match(strippedSpecs, /['"`]ali['"`]/, 'Scenario 1: must sign in as "ali"');
      assert.match(strippedSpecs, /#dev\b/, 'Scenario 1: must ask a #dev question');
      assert.match(
        strippedSpecs,
        /Held-back messages|held-back-box|held-back-note/,
        'Scenario 1: must verify the "Held-back messages" box',
      );
      assert.match(
        strippedSpecs,
        /Messages It Is Based On|sources-list|source-item|source-channel/,
        'Scenario 1: must verify answer sources',
      );

      // Scenario 2: #yönetim / #yonetim by ali -> no_access message
      assert.match(
        strippedSpecs,
        /#y(?:ö|o|\\u00f6)netim/i,
        'Scenario 2: must ask about #yönetim / #yonetim as ali',
      );
      assert.match(
        strippedSpecs,
        /There is no channel|no-access-box|Access Restricted/,
        'Scenario 2: must verify the no_access message',
      );

      // Scenario 3: targetless question -> needs_target message
      assert.match(
        strippedSpecs,
        /Which channel|needs-target-card|needs-target-box/,
        'Scenario 3: must verify the needs_target prompt for a targetless question',
      );

      // Scenario 4: pasting a secret -> "Please rotate this key" alarm
      assert.match(
        strippedSpecs,
        /Please rotate this key/i,
        'Scenario 4: must verify "Please rotate this key" secret alarm banner',
      );

      // Scenario 5: @DEV Jira seed question
      assert.match(strippedSpecs, /@DEV\b/, 'Scenario 5: must ask an @DEV Jira question');

      // Scenario 6: picker #d + Tab -> "#dev "
      assert.match(strippedSpecs, /#d(?![a-zA-Z])/, 'Scenario 6: must type "#d" for target picker');
      assert.match(strippedSpecs, /['"`]Tab['"`]/, 'Scenario 6: must press Tab to complete target');
      assert.match(
        strippedSpecs,
        /#dev ['"`]|#dev\\s*\$|#dev \$/,
        'Scenario 6: must assert "#dev " with trailing space',
      );

      // Scenario 7: Admin Overview counts, Flagged messages, Activity log rows
      assert.match(strippedSpecs, /['"`]admin['"`]/, 'Scenario 7: must sign in as "admin"');
      assert.match(strippedSpecs, /Overview/, 'Scenario 7: must check Security Overview');
      assert.match(
        strippedSpecs,
        /Flagged messages/,
        'Scenario 7: must check Security Flagged messages',
      );
      assert.match(strippedSpecs, /Activity log/, 'Scenario 7: must check Security Activity log');

      // Scenario 8: command -> approval card -> Cancel -> nothing happened
      assert.match(
        strippedSpecs,
        /add a task|create a task|new task|g(?:ö|o)rev|tell \+|message \+|post to #|write to #|send to #|move DEV-|comment on DEV-|Add this task to Jira\?|Send this Slack message\?|Post this to Slack\?|action-card|action-proposed/i,
        'Scenario 8: must trigger an action proposal card from a command',
      );
      assert.match(strippedSpecs, /Cancel/, 'Scenario 8: must cancel the proposed action card');
    });
  });

  describe('K2: Zero requests to real external services (localhost-only Playwright request listener)', () => {
    it('test_k2_e2e_enforces_localhost_only_network_guard_and_zero_external_urls', () => {
      assert.ok(fs.existsSync(START_SERVER_PATH), 'Expected web/e2e/start_server.py to exist');
      const { specFiles, combinedE2eJs } = collectE2eJsSource();
      assert.ok(specFiles.length >= 1, 'Expected at least one *.spec.js file in web/e2e/');

      const strippedJs = stripJsComments(combinedE2eJs);

      // Playwright request listener / route check enforcing localhost / 127.0.0.1 only
      assert.match(
        strippedJs,
        /\.on\(\s*['"`]request['"`]|\.route\(/,
        'E2E tests must attach a Playwright request listener (page/context.on("request", ...))',
      );
      assert.match(
        strippedJs,
        /localhost|127\.0\.0\.1/,
        'Playwright request listener must validate that network requests target only localhost / 127.0.0.1',
      );

      // Neither start_server.py nor E2E specs may contact real Slack, Atlassian/Jira, GitHub, Gemini, or Hugging Face
      const startServerStripped = stripPyComments(fs.readFileSync(START_SERVER_PATH, 'utf8'));
      const forbiddenDomains = [
        'slack.com',
        'atlassian.com',
        'atlassian.net',
        'api.github.com',
        'generativelanguage.googleapis.com',
        'huggingface.co',
      ];
      for (const domain of forbiddenDomains) {
        assert.equal(
          strippedJs.includes(domain),
          false,
          `E2E JS files must never target external service domain "${domain}"`,
        );
        assert.equal(
          startServerStripped.includes(domain),
          false,
          `start_server.py must never target external service domain "${domain}"`,
        );
      }
    });
  });

  describe('K3: start_server.py security guards, rule-only fake detector, temp DB cleanup, and .env immutability', () => {
    it('test_k3_start_server_refuses_non_temp_db_or_non_fake_ai_and_never_touches_dotenv', () => {
      assert.ok(fs.existsSync(START_SERVER_PATH), 'Expected web/e2e/start_server.py to exist');

      const pySource = fs.readFileSync(START_SERVER_PATH, 'utf8');
      const strippedPy = stripPyComments(pySource);

      // Must patch app.filters.injection with a rule-only fake detector inside start_server.py
      assert.match(
        strippedPy,
        /injection/,
        'start_server.py must patch app.filters.injection for offline rule-only detection',
      );
      assert.match(
        strippedPy,
        /matches_rules|_loader|detect/,
        'start_server.py must wire rule-based injection detection without loading the real HF model',
      );

      // Must never write to .env
      assert.equal(
        /open\([^)]*\.env[^)]*['"`][wa+]/i.test(strippedPy),
        false,
        'start_server.py must never open .env for writing',
      );

      // Temporary DB cleanup must exist in start_server.py or Playwright teardown/config
      const { combinedWithConfig } = collectE2eJsSource();
      const lifecycleCode = `${strippedPy}\n${stripJsComments(combinedWithConfig)}`;
      assert.match(
        lifecycleCode,
        /\b(?:rmtree|unlink|TemporaryDirectory|rmSync|unlinkSync|rm)\b/,
        'Temporary database file/folder must be deleted when the E2E run finishes',
      );

      // Runtime execution checks against start_server.py security locks
      const pythonCmd = resolvePythonCommand();
      assert.ok(pythonCmd, 'Expected python or python3 in PATH to verify start_server.py guards');

      const compileRes = spawnSync(pythonCmd, ['-m', 'py_compile', START_SERVER_PATH], {
        cwd: REPO_DIR,
        encoding: 'utf8',
        timeout: 10000,
      });
      assert.equal(
        compileRes.status,
        0,
        `start_server.py failed Python syntax check:\n${compileRes.stderr}`,
      );

      const dotenvBefore = snapshotFile(DOTENV_PATH);
      const nonTempDbPath = path.join(REPO_DIR, 'server', 's6_23_forbidden_non_temp.db');
      const validTempDbPath = path.join(
        os.tmpdir(),
        `s6_23_guard_probe_${process.pid}_${Date.now()}.db`,
      );

      // Supply runtime-generated passwords for any *PASS* env vars read by start_server.py
      // so security guards on DATABASE_PATH and AI_PROVIDER are reached deterministically.
      const discoveredPasswordEnv = {};
      for (const m of strippedPy.matchAll(/['"]([A-Z0-9_]*(?:PASS|PWD)[A-Z0-9_]*)['"]/g)) {
        discoveredPasswordEnv[m[1]] = `rt-${crypto.randomBytes(12).toString('hex')}-EXAMPLE`;
      }

      try {
        // Guard 1: missing / empty DATABASE_PATH -> must refuse with non-zero exit code
        const emptyDbRun = spawnSync(pythonCmd, [START_SERVER_PATH], {
          cwd: REPO_DIR,
          env: {
            ...process.env,
            ...discoveredPasswordEnv,
            DATABASE_PATH: '',
            AI_PROVIDER: 'fake',
          },
          encoding: 'utf8',
          timeout: 8000,
        });
        assert.notEqual(
          emptyDbRun.status,
          0,
          'start_server.py must refuse to run when DATABASE_PATH is empty',
        );
        assert.equal(
          /SyntaxError|ModuleNotFoundError|ImportError/.test(
            `${emptyDbRun.stdout}\n${emptyDbRun.stderr}`,
          ),
          false,
          `start_server.py failed with an import/syntax error instead of its guard:\n${emptyDbRun.stderr}`,
        );

        // Guard 2: DATABASE_PATH outside system temp folder -> must refuse with non-zero exit code
        const nonTempRun = spawnSync(pythonCmd, [START_SERVER_PATH], {
          cwd: REPO_DIR,
          env: {
            ...process.env,
            ...discoveredPasswordEnv,
            DATABASE_PATH: nonTempDbPath,
            AI_PROVIDER: 'fake',
          },
          encoding: 'utf8',
          timeout: 8000,
        });
        assert.notEqual(
          nonTempRun.status,
          0,
          'start_server.py must refuse to run when DATABASE_PATH is outside the temp directory',
        );
        const nonTempOut = `${nonTempRun.stdout}\n${nonTempRun.stderr}`;
        assert.equal(
          /SyntaxError|ModuleNotFoundError|ImportError/.test(nonTempOut),
          false,
          `start_server.py crashed before running its DATABASE_PATH guard:\n${nonTempOut}`,
        );
        assert.match(
          nonTempOut,
          /DATABASE_PATH|temp/i,
          `Expected DATABASE_PATH / temp-folder refusal message, got:\n${nonTempOut}`,
        );
        assert.equal(
          fs.existsSync(nonTempDbPath),
          false,
          'start_server.py must never create a database file outside the temp directory',
        );

        // Guard 3: AI_PROVIDER != "fake" -> must refuse with non-zero exit code
        const realAiRun = spawnSync(pythonCmd, [START_SERVER_PATH], {
          cwd: REPO_DIR,
          env: {
            ...process.env,
            ...discoveredPasswordEnv,
            DATABASE_PATH: validTempDbPath,
            AI_PROVIDER: 'gemini',
          },
          encoding: 'utf8',
          timeout: 8000,
        });
        assert.notEqual(
          realAiRun.status,
          0,
          'start_server.py must refuse to run when AI_PROVIDER is not "fake"',
        );
        const realAiOut = `${realAiRun.stdout}\n${realAiRun.stderr}`;
        assert.equal(
          /SyntaxError|ModuleNotFoundError|ImportError/.test(realAiOut),
          false,
          `start_server.py crashed before running its AI_PROVIDER guard:\n${realAiOut}`,
        );
        assert.match(
          realAiOut,
          /AI_PROVIDER|fake/i,
          `Expected AI_PROVIDER="fake" refusal message, got:\n${realAiOut}`,
        );
        assert.equal(
          fs.existsSync(validTempDbPath),
          false,
          'start_server.py must reject AI_PROVIDER != "fake" before creating any database file',
        );
      } finally {
        for (const p of [nonTempDbPath, validTempDbPath]) {
          if (fs.existsSync(p)) fs.rmSync(p, { force: true });
        }
      }

      const dotenvAfter = snapshotFile(DOTENV_PATH);
      assert.deepEqual(
        dotenvAfter,
        dotenvBefore,
        '.env file must remain completely untouched',
      );
    });
  });

  describe('K4: Failure screenshots and artifacts go to web/e2e-results/ (gitignored)', () => {
    it('test_k4_playwright_outputs_failure_screenshots_to_e2e_results_and_gitignore_excludes_it', async () => {
      const config = await loadPlaywrightConfig();

      // Output folder resolves to web/e2e-results
      assert.equal(
        typeof config.outputDir,
        'string',
        'playwright.config.js must set outputDir to web/e2e-results',
      );
      assert.equal(
        path.resolve(WEB_DIR, config.outputDir),
        path.resolve(WEB_DIR, 'e2e-results'),
        `playwright.config.js outputDir must resolve to web/e2e-results, got ${config.outputDir}`,
      );

      // Failure screenshots enabled
      const screenshotSetting =
        typeof config.use?.screenshot === 'object'
          ? config.use?.screenshot?.mode
          : config.use?.screenshot;
      assert.ok(
        ['only-on-failure', 'on', 'only-on-first-failure'].includes(screenshotSetting),
        `playwright.config.js must capture screenshots on failure (use.screenshot), got: ${JSON.stringify(config.use?.screenshot)}`,
      );

      // .gitignore ignores web/e2e-results/
      const gitignoreLines = [ROOT_GITIGNORE_PATH, WEB_GITIGNORE_PATH]
        .filter((p) => fs.existsSync(p))
        .flatMap((p) => fs.readFileSync(p, 'utf8').split(/\r?\n/))
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'));

      const ignoresE2eResults = gitignoreLines.some((line) =>
        /^(?:\/)?(?:web\/)?e2e-results\/?$/.test(line),
      );
      assert.ok(
        ignoresE2eResults,
        `Expected .gitignore to ignore web/e2e-results/, found entries: ${gitignoreLines.join(', ')}`,
      );
    });
  });

  describe('K5: Production server, lint, and secret-hygiene invariants remain intact', () => {
    it('test_k5_no_fake_detector_switch_in_production_server_and_eslint_ignores_e2e_results', () => {
      // 1. Production server code (server/app/) must NEVER have a fake-detector toggle
      const serverPyFiles = walkFiles(SERVER_APP_DIR, (_full, name) => name.endsWith('.py'));
      assert.ok(serverPyFiles.length > 0, 'Expected server/app/*.py files to exist');
      const forbiddenServerToggles =
        /\b(?:FAKE_DETECTOR|DISABLE_DETECTOR|SKIP_DETECTOR|DETECTOR_MODE|E2E_FAKE_DETECTOR)\b/;
      for (const pyFile of serverPyFiles) {
        const stripped = stripPyComments(fs.readFileSync(pyFile, 'utf8'));
        assert.equal(
          forbiddenServerToggles.test(stripped),
          false,
          `Production server file ${path.relative(REPO_DIR, pyFile)} must never add a fake-detector setting`,
        );
      }

      // 2. server/requirements.txt stays untouched
      const reqLines = fs
        .readFileSync(SERVER_REQUIREMENTS_PATH, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'));
      assert.deepEqual(reqLines, [
        'fastapi>=0.110',
        'uvicorn[standard]>=0.29',
        'python-dotenv>=1.0',
        'pytest>=8.0',
        'httpx>=0.27',
      ]);

      // 3. web/eslint.config.js ignores e2e-results so artifacts never break `npm run lint`
      const eslintSource = fs.readFileSync(ESLINT_CONFIG_PATH, 'utf8');
      assert.match(
        eslintSource,
        /e2e-results/,
        'web/eslint.config.js must ignore e2e-results so Playwright artifacts never break npm run lint',
      );

      // 4. Secret hygiene across web/playwright.config.js and web/e2e/*: any fake token line must include EXAMPLE
      const e2eFilesToScan = [
        ...(fs.existsSync(PLAYWRIGHT_CONFIG_PATH) ? [PLAYWRIGHT_CONFIG_PATH] : []),
        ...walkFiles(E2E_DIR, () => true),
      ];
      const slackPrefix = ['xox', '[abprs]-'].join('');
      const ghPrefix = ['gh', 'p_'].join('');
      const awsPrefix = ['AK', 'IA[0-9A-Z]{12,}'].join('');
      const aiPrefix = ['AI', 'za[0-9A-Za-z_-]{20,}'].join('');
      const skPrefix = ['sk', '-[A-Za-z0-9]{20,}'].join('');
      const rawTokenRegexes = [
        new RegExp(slackPrefix),
        new RegExp(ghPrefix),
        new RegExp(awsPrefix),
        new RegExp(aiPrefix),
        new RegExp(skPrefix),
      ];

      for (const file of e2eFilesToScan) {
        const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (/example/i.test(line)) return;
          for (const re of rawTokenRegexes) {
            assert.equal(
              re.test(line),
              false,
              `Unmarked secret-looking literal in ${path.relative(REPO_DIR, file)}:${idx + 1}`,
            );
          }
        });
      }
    });
  });

  describe('K6: Root README documents Chromium installation and running E2E tests', () => {
    it('test_k6_readme_documents_end_to_end_test_setup_and_command', () => {
      const readme = fs.readFileSync(ROOT_README_PATH, 'utf8');
      const headingMatch = /^#{2,3}\s+End-to-end tests?\b.*$/im.exec(readme);
      assert.ok(
        headingMatch,
        'Root README.md must include an "## End-to-end test" section heading',
      );

      const afterHeading = readme.slice(headingMatch.index + headingMatch[0].length);
      const nextHeading = /^#{1,3}\s+/m.exec(afterHeading);
      const sectionBody = (
        nextHeading ? afterHeading.slice(0, nextHeading.index) : afterHeading
      ).trim();

      assert.ok(
        sectionBody.includes('npx playwright install chromium'),
        'README End-to-end test section must include "npx playwright install chromium"',
      );
      assert.ok(
        sectionBody.includes('npm run e2e'),
        'README End-to-end test section must include "npm run e2e"',
      );
    });
  });
});
