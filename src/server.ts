import { withDemo } from './modules/demo/index.mjs'
import { withFirstRun } from '@runeditrun/rer/modules/first-run'
import { seedDemo } from './demo'
import start from '@tanstack/react-start/server-entry'
import { Hono } from 'hono'
import { dispatch } from './base/dispatch'
import { staticAssetResponse } from './base/static-assets'
import { deploymentHealth } from './base/deployment-health'
import { lobbyResponse } from './base/lobby'
import { admitted, setupStateResponse } from './base/setup-state'
import { rejectedResponse } from './base/rejected-response'
import { authResponse, operatorAuth, runtimeBindings, type Bindings } from './auth.server'
import { installedIdentity, installationTheme, installationThemeResponse } from './installation-brand'
import { larderAgentDoor, larderBusinessSettings } from './agent-door/index.server'
import { larderResponse, runScheduledLarder } from './larder/api'
import { readCompanyProfile, saveCompanyProfile, withdrawCompanyQuotePage } from './company-profile.server'
import { companyHome } from './company-home'
import firstRun from 'virtual:larder-first-run'

const api = new Hono<{ Bindings: Bindings }>()
api.get('/health', (context) => context.json({ status: 'ok', ...deploymentHealth(context.env) }))

// Start documents keep their own cache policy and add no-transform, so no proxy
// rewrites the HTML React hydrates (Cloudflare's email address obfuscation
// honours it; src/base/hydration/README.md).
function noTransform(response: Response): Response {
  const headers = new Headers(response.headers), policy = headers.get('cache-control')
  headers.set('cache-control', policy ? `${policy}, no-transform` : 'no-transform')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

const worker = {
  async scheduled(_controller, env) {
    await runScheduledLarder(env)
  },
  async fetch(request, env, execution) {
    const asset = await staticAssetResponse(request, env)
    if (asset) return asset
    const bindings = runtimeBindings(env)
    const path = new URL(request.url).pathname
    // Run on startup and when reading the page, even after restoring a profile
    // whose earlier first-content receipt has already been recorded.
    if (firstRun.withdrawQuotePage && bindings.RER_DEMO !== '1' &&
      (path === '/health' || path === '/' || path === '/api/larder/state')) {
      await withdrawCompanyQuotePage(bindings.DB)
    }
    if (path === installationTheme) return installationThemeResponse(request.method)
    if (['/api/rer/business-settings','/rer-business-logo','/rer-business.css'].includes(path)) {
      const business = await larderBusinessSettings(bindings).handle(request)
      if (business) return rejectedResponse(request,business)
    }
    if (path === '/mcp' || path.startsWith('/agents') || path === '/api/rer/agent-policy' || path === '/api/rer/agent-decisions' || path === '/api/rer/agent-access/revoke' || path.startsWith('/.well-known/oauth-protected-resource')) {
      const door = await larderAgentDoor(bindings).handle(request)
      if (door) return rejectedResponse(request,door)
    }
    const larder = await larderResponse(request, env)
    if (larder) return larder
    const auth = await authResponse(request, env)
    if (auth) return auth
    const state = await setupStateResponse(request, bindings)
    if (state) return state
    if (path === '/' && admitted(request, bindings.AUTH_ORIGIN)) {
      const company = await readCompanyProfile(bindings.DB)
      if (company?.publicPage) {
        const signedIn = request.headers.has('cookie') && !!await operatorAuth(bindings).getSession(request)
        return companyHome(request, company, signedIn)
      }
    }
    const lobby = await lobbyResponse(request, bindings, installedIdentity)
    if (lobby) return lobby
    return dispatch(request, () => api.fetch(request, env, execution), async () => noTransform(await start.fetch(request)))
  },
} satisfies ExportedHandler<Bindings>

const profile = firstRun.profile
const installed = profile ? withFirstRun<Bindings, typeof worker>(worker, {
  content: profile,
  apply: ({ DB }) => saveCompanyProfile(DB, profile),
}) : worker
export default withDemo<Bindings, typeof worker>(installed, { seed: seedDemo })
