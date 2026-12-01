import { larderResponse, runScheduledLarder } from '../../src/larder/api'
import { authResponse } from '../../src/auth.server'
export default {
  async scheduled(_controller: ScheduledController, env: any) {
    await runScheduledLarder(env)
  },
  async fetch(request: Request, env: any) {
    if (new URL(request.url).pathname === '/__test/migrate' && request.method === 'POST' && request.headers.get('authorization') === `Bearer ${env.SETUP_TOKEN}`) {
      const migrations = await request.json<string[][]>()
      for (const statements of migrations) await env.DB.batch(statements.map(sql => env.DB.prepare(sql)))
      return new Response(null, { status: 204 })
    }
    return (await larderResponse(request, env)) ?? (await authResponse(request, env)) ?? new Response('Not found', { status: 404 })
  },
}
