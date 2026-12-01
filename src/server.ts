import { withDemo } from './modules/demo/index.mjs'
import { seedDemo } from './demo'
import start from '@tanstack/react-start/server-entry'
import { Hono } from 'hono'
import { dispatch } from './base/dispatch'
import { staticAssetResponse } from './base/static-assets'
import { deploymentHealth } from './base/deployment-health'
import { lobbyResponse } from './base/lobby'
import { setupStateResponse } from './base/setup-state'
import { rejectedResponse } from './base/rejected-response'
import { authResponse, runtimeBindings, type Bindings } from './auth.server'
import { identity } from './identity'
import { installationTheme, installationThemePath } from './branding'
import { larderAgentDoor, larderBusinessSettings } from './agent-door/index.server'
import { larderResponse, runDueReports } from './larder/api'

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

export default withDemo({
  async scheduled(_controller, env) {
    await runDueReports(env)
  },
  async fetch(request, env, execution) {
    const asset = await staticAssetResponse(request, env)
    if (asset) return asset
    const bindings = runtimeBindings(env)
    const path = new URL(request.url).pathname
    if (path === installationThemePath) {
      const theme = installationTheme(request)
      if (theme) return theme
    }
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
    // The installed variant: the Lobby at / and the public claim state it reads.
    // Local dev serves the saved origin's data at its own port (RER_DEV_ORIGIN).
    const state = await setupStateResponse(request, runtimeBindings(env))
    if (state) return state
    const lobby = await lobbyResponse(request, bindings, { ...identity, theme: installationThemePath })
    if (lobby) return lobby
    return dispatch(request, () => api.fetch(request, env, execution), async () => noTransform(await start.fetch(request)))
  },
} satisfies ExportedHandler<Bindings>, { seed: seedDemo })
