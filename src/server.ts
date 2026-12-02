import { withDemo } from './modules/demo/index.mjs'
import { withFirstRun, type FirstRunContent } from '@runeditrun/rer/modules/first-run'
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
import { identity } from './identity'
import { larderAgentDoor, larderBusinessSettings } from './agent-door/index.server'
import { larderResponse, runDueReports } from './larder/api'
import { applyCompanyProfile, readCompanyProfile } from './company-profile.server'
import { companyHome } from './company-home'
import firstRun from './first-run.json'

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
    await runDueReports(env)
  },
  async fetch(request, env, execution) {
    const asset = await staticAssetResponse(request, env)
    if (asset) return asset
    const bindings = runtimeBindings(env)
    const path = new URL(request.url).pathname
    if (['/api/rer/business-settings','/rer-business-logo','/rer-business.css'].includes(path)) {
      const business = await larderBusinessSettings(bindings).handle(request)
      if (business) return rejectedResponse(request,business)
    }
    if (path === '/mcp' || path.startsWith('/agents') || path === '/api/rer/agent-policy' || path === '/api/rer/agent-decisions' || path.startsWith('/.well-known/oauth-protected-resource')) {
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
      if (company) {
        const signedIn = request.headers.has('cookie') && !!await operatorAuth(bindings).getSession(request)
        return companyHome(request, company, signedIn)
      }
    }
    const lobby = await lobbyResponse(request, bindings, identity)
    if (lobby) return lobby
    return dispatch(request, () => api.fetch(request, env, execution), async () => noTransform(await start.fetch(request)))
  },
} satisfies ExportedHandler<Bindings>

export default withDemo<Bindings, typeof worker>(withFirstRun<Bindings, typeof worker>(worker, {
  content: (firstRun as { content?: FirstRunContent }).content,
  apply: applyCompanyProfile,
}), { seed: seedDemo })
