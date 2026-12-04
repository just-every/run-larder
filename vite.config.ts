import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { demoSockets } from './src/modules/demo/vite.mjs'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { archiveOutputGuard } from '@runeditrun/rer/archive-output'
import { projectCompanySetup } from './src/company-setup'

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

const brandingPath = fileURLToPath(new URL('./src/branding.json', import.meta.url))
const firstRunPath = fileURLToPath(new URL('./src/first-run.json', import.meta.url))
const brandingModule = 'virtual:larder-branding'
const firstRunModule = 'virtual:larder-first-run'
const privateSetupFiles: Plugin = {
  name: 'larder-private-setup-files',
  enforce: 'pre',
  // The app imports the public brand projection and the Worker imports the
  // first-run answers. Neither raw JSON file is served by Vite.
  resolveId(source) {
    if (source === brandingModule || (source === firstRunModule && this.environment.config.consumer === 'server')) {
      return '\0' + source
    }
  },
  load(id) {
    if (id === '\0' + brandingModule) {
      this.addWatchFile(brandingPath)
      const { name, primaryColor, todayHeading, stockIntro, categoryLabel, quoteFooter } =
        JSON.parse(readFileSync(brandingPath, 'utf8'))
      return `export default ${JSON.stringify({ name, primaryColor, todayHeading, stockIntro, categoryLabel, quoteFooter })}`
    }
    if (id === '\0' + firstRunModule && this.environment.config.consumer === 'server') {
      this.addWatchFile(firstRunPath)
      this.addWatchFile(brandingPath)
      const { content } = JSON.parse(readFileSync(firstRunPath, 'utf8'))
      const { name } = JSON.parse(readFileSync(brandingPath, 'utf8'))
      return `export default ${JSON.stringify(projectCompanySetup(content, name))}`
    }
  },
}

export default defineConfig(({ command, isPreview }) => ({
  server,
  plugins: [
    privateSetupFiles,
    demoSockets(),
    cloudflare({ inspectorPort: false, viteEnvironment: { name: 'ssr' }, persistState: { path: process.env.RER_STATE_DIR ?? '.wrangler/state' }, ...(command === 'serve' && !isPreview ? { config: serve } : process.env.RER_DEV_ORIGIN ? { config: { vars: local('RER_DEV_ORIGIN') } } : {}) }),
    tanstackStart(),
    react(),
    archiveOutputGuard(),
  ],
}))
