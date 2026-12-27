import react from '@vitejs/plugin-react'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const { readCommit } = createRequire(import.meta.url)('../desktop/lib/commit.js')

// Records which commit was built, so the desktop app can tell that the screen is older than the project (S7-06).
function buildCommit() {
  return {
    name: 'build-commit',
    apply: 'build',
    generateBundle() {
      const commit = readCommit(fileURLToPath(new URL('..', import.meta.url)))
      if (commit) this.emitFile({ type: 'asset', fileName: 'build-commit.txt', source: `${commit}\n` })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), buildCommit()],
})
