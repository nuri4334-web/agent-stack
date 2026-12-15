import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const WEB_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(WEB_DIR, '..');
const START_SERVER_SCRIPT = path.join(WEB_DIR, 'e2e', 'start_server.py');

function resolvePythonExecutable() {
  const fromEnv = (process.env.E2E_PYTHON || '').trim();
  if (fromEnv) return fromEnv;

  const venvCandidates = [
    path.join(REPO_ROOT, 'server', '.venv', 'Scripts', 'python.exe'),
    path.join(REPO_ROOT, 'server', '.venv', 'bin', 'python'),
  ];
  for (const candidate of venvCandidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  for (const cmd of ['python3', 'python']) {
    const probe = spawnSync(cmd, ['-c', 'import fastapi, uvicorn'], { stdio: 'ignore' });
    if (probe && probe.status === 0) {
      return cmd;
    }
  }

  return process.platform === 'win32' ? 'python' : 'python3';
}

const isPrimaryRunner = !process.env.E2E_TEMP_DIR;
if (isPrimaryRunner) {
  const allocatedTempDir = path.join(
    os.tmpdir(),
    `agentstack-e2e-${process.pid}-${crypto.randomBytes(6).toString('hex')}`,
  );
  process.env.E2E_TEMP_DIR = allocatedTempDir;

  const cleanupTempDir = () => {
    try {
      fs.rmSync(allocatedTempDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup after child webServer processes exit.
    }
  };
  process.on('exit', cleanupTempDir);
}

if (!process.env.E2E_TEST_LOGIN_CODE) {
  process.env.E2E_TEST_LOGIN_CODE = `e2e-${crypto.randomBytes(12).toString('hex')}-EXAMPLE`;
}

const tempDir = process.env.E2E_TEMP_DIR;
const dbPath = path.join(tempDir, 'e2e-agentstack.db');
const loginCode = process.env.E2E_TEST_LOGIN_CODE;

const apiPort = Number(process.env.E2E_API_PORT) || 18000;
const webPort = Number(process.env.E2E_WEB_PORT) || 15173;
const apiOrigin = `http://localhost:${apiPort}`;
const webOrigin = `http://localhost:${webPort}`;

process.env.E2E_API_ORIGIN = apiOrigin;
process.env.E2E_WEB_ORIGIN = webOrigin;

const pythonExecutable = resolvePythonExecutable();

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.js',
  outputDir: './e2e-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list']],
  use: {
    baseURL: webOrigin,
    headless: true,
    viewport: { width: 1280, height: 800 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: `"${pythonExecutable}" "${START_SERVER_SCRIPT}"`,
      url: `${apiOrigin}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        ...process.env,
        AI_PROVIDER: 'fake',
        DATABASE_PATH: dbPath,
        E2E_TEMP_DIR: tempDir,
        E2E_API_HOST: '127.0.0.1',
        E2E_API_PORT: String(apiPort),
        E2E_WEB_PORT: String(webPort),
        E2E_WEB_ORIGIN: webOrigin,
        E2E_TEST_LOGIN_CODE: loginCode,
        SESSION_COOKIE_SECURE: 'false',
        FRONTEND_ORIGINS: `${webOrigin},http://127.0.0.1:${webPort}`,
        PUBLIC_BASE_URL: webOrigin,
      },
    },
    {
      command: `npm run dev -- --host localhost --port ${webPort} --strictPort`,
      cwd: WEB_DIR,
      url: webOrigin,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        ...process.env,
        VITE_API_URL: apiOrigin,
      },
    },
  ],
});
