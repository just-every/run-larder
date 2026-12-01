import { larderResponse, runDueReports } from '../../src/larder/api'
import { authResponse } from '../../src/auth.server'
import { larderAgentDoor, larderBusinessSettings } from '../../src/agent-door/index.server'
export default {
  async scheduled(_controller: ScheduledController, env: any) {
    await runDueReports(env)
  },
  async fetch(request: Request, env: any) {
    const path = new URL(request.url).pathname
    if (path === '/api/rer/business-settings') return (await larderBusinessSettings(env).handle(request))!
    if (path === '/mcp' || path.startsWith('/agents') || path === '/api/rer/agent-policy') return (await larderAgentDoor(env).handle(request))!
    return (await larderResponse(request, env)) ?? (await authResponse(request, env)) ?? new Response('Not found', { status: 404 })
  },
}
