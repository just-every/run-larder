import { test, expect, type Locator, type Page } from '@playwright/test'

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'

async function command(page: Page, type: string, payload: object) {
  const response = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload } })
  const body = await response.json()
  expect(body.ok, JSON.stringify(body.error)).toBe(true)
  return body.result
}

async function clickCommand(page: Page, button: Locator, type: string) {
  const [response, refreshed] = await Promise.all([
    page.waitForResponse(r => r.url() === origin + '/api/larder/commands' && r.request().method() === 'POST' && r.request().postDataJSON()?.type === type),
    page.waitForResponse(r => r.url() === origin + '/api/larder/state' && r.request().method() === 'GET'),
    button.click(),
  ])
  const body = await response.json()
  expect(body.ok, JSON.stringify(body.error)).toBe(true)
  expect(refreshed.ok()).toBe(true)
  expect(await refreshed.finished()).toBeNull()
}

test('BUY-007 review and send a customer quote and an approved PO from their order pages', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('Private local entry required.')
  await page.goto(process.env.LARDER_OPEN)
  await page.waitForURL(url => ['/setup', '/app'].includes(url.pathname))
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(url => url.pathname === '/app')
  }

  const tag = crypto.randomUUID().slice(0, 6)
  const item = await command(page, 'item.save', { name: 'Mail test board', sku: `MAIL-${tag}`, kind: 'buy', baseUnit: 'each' })
  const customer = await command(page, 'party.save', { name: `Email customer ${tag}`, kind: 'customer' })
  const supplier = await command(page, 'party.save', { name: `Email supplier ${tag}`, kind: 'supplier', email: 'supplier@example.test' })
  const lines = [{ itemId: item.id, quantity: '2', unitPrice: '19.25' }]
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
  const quote = await command(page, 'so.quote', { customerId: customer.id, promiseDate: date, lines })
  const po = await command(page, 'po.draft', { supplierId: supplier.id, expectedDate: date, reason: 'Restock', lines })

  for (const { name, heading, url, email } of [
    { name: 'quote', heading: 'Quote email', url: `#orders/${quote.id}`, email: 'customer@example.test' },
    { name: 'purchase order', heading: 'Purchase order email', url: `#make/po/${po.id}`, email: supplier.email },
  ]) {
    await page.setViewportSize({ width: name === 'quote' ? 1440 : 390, height: 1000 })
    const openOrder = async () => {
      await page.reload()
      await expect(page.getByRole('navigation', { name: 'Larder' })).toBeVisible()
      await page.evaluate(route => { window.location.hash = route }, url)
    }
    await openOrder()
    const review = page.getByRole('button', { name: `Review ${name} email`, exact: true })
    const send = page.getByRole('button', { name: `Send ${name}`, exact: true })
    if (name === 'purchase order') {
      const approve = page.getByRole('button', { name: 'Approve purchase order', exact: true })
      await expect(approve).toBeVisible()
      await expect(review).toHaveCount(0)
      await clickCommand(page, approve, 'po.approve')
    }
    await expect(page.getByRole('heading', { name: heading })).toBeVisible()
    await expect(send).toHaveCount(0)
    if (name === 'quote') {
      await review.click()
      await page.getByRole('link', { name: 'Update contact email' }).click()
      await page.getByLabel('Contact to update').selectOption(customer.id)
      await page.getByLabel('Contact email', { exact: true }).fill(email)
      await clickCommand(page, page.getByRole('button', { name: 'Save contact email' }), 'party.email')
      await expect(page.getByRole('cell', { name: email, exact: true })).toBeVisible()
      await openOrder()
    }
    await review.click()
    await expect(page.getByText(`To ${email}`, { exact: true })).toBeVisible()
    await expect(page.locator('pre').filter({ hasText: 'Mail test board' })).toContainText('USD 38.5')
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.getByRole('button', { name: 'Close review', exact: true }).click()
    await expect(page.getByText('Captured in local outbox')).toHaveCount(0)
    await review.click()
    await clickCommand(page, send, 'orderMail.send')
    await expect(page.getByText('Captured in local outbox')).toBeVisible()
    await expect(page.getByRole('link', { name: `Download reviewed ${name}` })).toBeVisible()
    await openOrder()
    await expect(page.getByText('Captured in local outbox')).toBeVisible()
    await review.click()
    await expect(page.getByText('Check the email history for this document and recipient.')).toBeVisible()
    await expect(send).toHaveCount(0)
  }
})
