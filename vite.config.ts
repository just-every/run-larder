import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { demoSockets } from './src/modules/demo/vite.mjs'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { archiveOutputGuard } from '@runeditrun/rer/archive-output'
import branding from './src/branding.json' with { type: 'json' }

// Only `vite dev` loads the local-only entry and the checkout's dev key; a build
// keeps src/server.ts and never sees either (rer build checks its output).
const local = (name: string) => process.env[name] ? { [name]: process.env[name] } : {}
const serve = { main: './src/server.dev.ts', vars: { ...local('RER_DEMO'), ...local('RER_DEMO_EXPIRES'), ...local('RER_DEV_ORIGIN'), ...local('RER_DEV_KEY'), ...local('RER_DEV_IDENTITY'), ...local('RER_MODELS_SERVICE'), ...local('RER_MODELS_KEY') } }

// `vite dev` serves only the folders the app is built from (and what they
// import, plus the public run site declaration its identity reads), never the rest of the checkout: not rer's private folders (the dev
// key, installer state), export archives, settings or local data.
const server = { fs: {
  allow: ['src', 'public', 'node_modules', 'deploy-site.json'],
  deny: ['**/.rer/**', '**/.seed/**', '**/exports/**', '**/*.rer', '**/src/branding.json', '**/src/first-run.json'],
} }

const setupFiles = new Set(['branding.json', 'first-run.json'].map(file =>
  fileURLToPath(new URL(`./src/${file}`, import.meta.url))))
const setupModule = '\0larder-company-setup:'
const privateSetupFiles: Plugin = {
  name: 'larder-private-setup-files',
  apply: 'serve',
  enforce: 'pre',
  // The Worker runner still needs to load these files after HTTP serving is denied.
  resolveId(source, importer) {
    if (this.environment.config.consumer !== 'server' || !importer || !source.startsWith('.')) return
    const path = resolve(dirname(importer), source)
    if (setupFiles.has(path)) return setupModule + path + '.js'
  },
  load(id) {
    if (this.environment.config.consumer !== 'server' || !id.startsWith(setupModule) || !id.endsWith('.js')) return
    const path = id.slice(setupModule.length, -3)
    if (!setupFiles.has(path)) return
    this.addWatchFile(path)
    return `export default ${JSON.stringify(JSON.parse(readFileSync(path, 'utf8')))}`
  },
}

export default defineConfig(({ command, isPreview }) => ({
  server,
  // Give browser modules the display name without making the setup JSON a client import.
  define: { __LARDER_APPLICATION_NAME__: JSON.stringify(branding.name) },
  plugins: [privateSetupFiles, demoSockets(), cloudflare({ inspectorPort: false, viteEnvironment: { name: 'ssr' }, persistState: { path: process.env.RER_STATE_DIR ?? '.wrangler/state' }, ...(command === 'serve' && !isPreview ? { config: serve } : process.env.RER_DEV_ORIGIN ? { config: { vars: local('RER_DEV_ORIGIN') } } : {}) }), tanstackStart(), react(), archiveOutputGuard()],
}))
