import { webhookCron } from '../../src/larder/production-webhooks'
import { larderResponse, runDueReports, runDueWebhooks } from '../../src/larder/api'
import { authResponse } from '../../src/auth.server'
export default {
  async scheduled(controller: ScheduledController, env: any) {
    if (controller.cron === webhookCron) await runDueWebhooks(env)
    else await runDueReports(env)
  },
  async fetch(request: Request, env: any) {
    return (await larderResponse(request, env)) ?? (await authResponse(request, env)) ?? new Response('Not found', { status: 404 })
  },
}
