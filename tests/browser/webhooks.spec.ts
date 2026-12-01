import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { expect, test, type Page } from '@playwright/test'

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'
async function command(page: Page, type: string, payload: object) {
  const response = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload } })
  const reply = await response.json()
  expect(reply.ok, JSON.stringify(reply.error)).toBe(true)
  return reply.result
}
const state = async (page: Page) => (await (await page.request.get(origin + '/api/larder/state')).json())
const webhookStatus = async (page: Page) => (await state(page)).webhookDeliveries.at(-1)?.status

test('CONN-014 owner subscribes and retries a failed delivery from Today', async ({ page }) => {
  let signingSecret = '', returnStatus = 503
  const attempts: { id: string; valid: boolean }[] = []
  const server = createHttpServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks), event = JSON.parse(body)
    const signature = 'sha256=' + createHmac('sha256', signingSecret).update(body).digest('hex')
    const valid = request.method === 'POST' && request.url === '/output'
      && request.headers['x-larder-event-id'] === event.id && request.headers['x-larder-signature'] === signature
    attempts.push({ id: event.id, valid })
    response.writeHead(valid ? returnStatus : 401).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    if (!process.env.LARDER_OPEN) throw new Error('Private local owner entry required.')
    await page.goto(process.env.LARDER_OPEN)
    await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname))
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByRole('checkbox').check()
      await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
      await page.waitForURL(u => u.pathname === '/app')
    }
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
    await page.goto(origin + '/app#settings')
    await page.getByRole('link', { name: /Production webhooks/ }).click()
    await page.getByLabel('Subscription name').fill('Shop monitor')
    await page.getByLabel('Receiver URL').fill(`http://127.0.0.1:${(server.address() as AddressInfo).port}/output`)
    await page.getByRole('checkbox', { name: /Send signed production output events/ }).check()
    await page.getByRole('button', { name: 'Create subscription' }).click()
    const secretField = page.getByLabel('Webhook signing secret')
    await expect(secretField).toBeVisible()
    signingSecret = await secretField.inputValue()
    expect(signingSecret.length).toBe(43)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Shop monitor' })).toBeVisible()
    await expect(secretField).toHaveCount(0)

    const tag = crypto.randomUUID().slice(0, 6), today = new Date().toISOString().slice(0, 10)
    const loc = await command(page, 'location.save', { name: `Bench ${tag}` })
    const material = await command(page, 'item.save', { sku: `WOOD-${tag}`, name: 'Timber', kind: 'buy', baseUnit: 'each' })
    const item = await command(page, 'item.save', { sku: `BOARD-${tag}`, name: 'Board', kind: 'make', baseUnit: 'each' })
    await command(page, 'bom.revise', { itemId: item.id, components: [{ itemId: material.id, quantity: '1' }] })
    await command(page, 'opening.record', { locationId: loc.id, countedOn: today, countedBy: 'Shop owner', valuationBasis: 'supplier-invoice',
      evidence: { name: 'count.txt', contentType: 'text/plain', base64: 'MQ==' }, lines: [{ itemId: material.id, quantity: '1', unitCost: '5' }] })
    let work = await command(page, 'wo.draft', { itemId: item.id, quantity: '1', requiredBy: today, reason: 'Make a board' })
    work = await command(page, 'wo.release', { workOrderId: work.id, version: work.version })
    work = await command(page, 'wo.issue', { workOrderId: work.id, lines: [{ itemId: material.id, locationId: loc.id, quantity: '1' }] })
    await command(page, 'wo.output', { workOrderId: work.id, version: work.version, locationId: loc.id, quantity: '1', lot: `BOARD-${tag}` })
    await expect.poll(() => webhookStatus(page)).toBe('failed')
    await page.getByRole('button', { name: 'Refresh deliveries' }).click()
    await page.locator('summary').filter({ hasText: /^Failed ·/ }).click()
    await expect(page.getByRole('list', { name: 'Delivery attempts' })).toContainText('HTTP 503')
    await page.getByRole('link', { name: 'Open the follow-up queue' }).click()
    const followUp = page.getByRole('region', { name: 'Follow-up Webhook delivery failed · Shop monitor' })
    await followUp.locator(':scope > details > summary').click()
    await expect(followUp).toContainText('Following up')
    returnStatus = 204
    await followUp.getByRole('button', { name: 'Retry delivery' }).click()
    await expect.poll(() => webhookStatus(page)).toBe('delivered')
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
    const refresh = followUp.getByRole('button', { name: 'Refresh delivery', exact: true })
    if (await refresh.isVisible()) await refresh.click()
    const closed = page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Closed follow-up cases' }) })
    const closedCase = closed.getByRole('region', { name: 'Follow-up Webhook delivery failed · Shop monitor' })
    await closedCase.locator(':scope > details > summary').click()
    await expect(closedCase.getByRole('list', { name: 'Delivery attempts' })).toContainText('HTTP 204')
    await expect(closedCase.getByRole('button', { name: 'Retry delivery' })).toHaveCount(0)
    expect(attempts).toHaveLength(2)
    expect(attempts[0].valid && attempts[1].valid && attempts[0].id === attempts[1].id).toBe(true)
    await page.goto(origin + '/app#settings/webhooks')
    await page.getByRole('button', { name: 'Stop subscription' }).click()
    await expect(page.getByText('Stopped', { exact: true })).toBeVisible()
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
