import { test, expect, type Page } from '@playwright/test'

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)

async function command(page: Page, type: string, payload: object) {
  const response = await page.request.post(origin + '/api/larder/commands', {
    headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload },
  })
  const body = await response.json()
  expect(body.ok, JSON.stringify(body.error)).toBe(true)
  return body.result
}

test('AGENT-002 shows the cited reply and customer promise impact on the purchase order before approval', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('Private local entry required.')
  await page.goto(process.env.LARDER_OPEN)
  await page.waitForURL(u => ['/setup', '/app'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(u => u.pathname === '/app')
  }

  const tag = crypto.randomUUID().slice(0, 6)
  const item = await command(page, 'item.save', { sku: `synthetic-larder-${tag}-reply`, name: `Reply brass ${tag}`, kind: 'buy', baseUnit: 'each' })
  const supplier = await command(page, 'party.save', { name: `Reply supplier ${tag}`, kind: 'supplier' })
  const customer = await command(page, 'party.save', { name: `Reply customer ${tag}`, kind: 'customer' })
  const quote = await command(page, 'so.quote', { customerId: customer.id, promiseDate: day(8), lines: [{ itemId: item.id, quantity: '4', unitPrice: '12' }] })
  const order = await command(page, 'so.confirm', { orderId: quote.id, version: quote.version, reserve: false })
  const draft = await command(page, 'po.draft', { supplierId: supplier.id, reason: 'Cover promised brass', expectedDate: day(3), lines: [{ itemId: item.id, quantity: '4', unitPrice: '3' }] })
  const po = await command(page, 'po.approve', { poId: draft.id, version: draft.version })

  await page.goto(`${origin}/app#make/po/${po.id}`)
  await page.reload()
  await page.getByLabel('Purchase order line', { exact: true }).selectOption(po.lines[0].id)
  await page.getByLabel('Delivery date in the reply').fill(day(13))
  await page.getByLabel('Reply source').selectOption('email')
  await page.getByLabel('Reply reference').fill('Brass dispatch update')
  const message = `Carrier delay. Brass will arrive on ${day(13)}.`
  await page.getByLabel('Quoted supplier reply').fill(message)
  await page.getByLabel('Original reply file (optional)').setInputFiles({ name: 'dispatch.txt', mimeType: 'text/plain', buffer: Buffer.from(message) })
  await page.getByRole('button', { name: 'Preview delivery change' }).click()

  const review = page.getByRole('region', { name: 'Supplier reply review' })
  await expect(review.getByText(message)).toBeVisible()
  await expect(review.getByRole('link', { name: 'dispatch.txt' })).toBeVisible()
  await expect(review.getByRole('heading', { name: 'Customer promise impact' })).toBeVisible()
  await expect(review.getByRole('link', { name: order.reference })).toHaveAttribute('href', `#orders/${order.id}`)
  const effect = review.getByRole('row').filter({ hasText: order.reference })
  const before = effect.locator('[data-label="Shortage before"]'), after = effect.locator('[data-label="Shortage after"]')
  await expect(before.locator('span')).toHaveText('0 each')
  await expect(before.locator('small')).toContainText('Last allocated supply')
  await expect(after.locator('span')).toHaveText('4 each')
  await expect(after.locator('small')).toHaveCount(0)

  const alternate = await command(page, 'po.draft', { supplierId: supplier.id, reason: 'Cover the delayed brass', expectedDate: day(5), lines: [{ itemId: item.id, quantity: '4', unitPrice: '3' }] })
  await command(page, 'po.approve', { poId: alternate.id, version: alternate.version })
  await review.getByRole('button', { name: 'Approve delivery date' }).click()
  await expect(page.getByRole('alert')).toContainText('Planning inputs changed')
  await expect(review.getByRole('button', { name: 'Approve delivery date' })).toHaveCount(0)
  await review.getByRole('button', { name: 'Refresh reply preview' }).click()
  await expect(review.getByRole('button', { name: 'Approve delivery date' })).toBeEnabled()
  await expect(after.locator('span')).toHaveText('0 each')
  await expect(after.locator('small')).toContainText('Last allocated supply')
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await expect(after).toBeVisible()
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await review.getByRole('button', { name: 'Approve delivery date' }).click()
  await expect(review.getByRole('heading', { name: /Approved supplier reply/ })).toBeVisible()
  await expect(review.getByRole('button', { name: 'Approve delivery date' })).toHaveCount(0)
  await page.reload()
  await expect(review.getByRole('heading', { name: /Approved supplier reply/ })).toBeVisible()
  await expect(review.getByText(message)).toBeVisible()
})
