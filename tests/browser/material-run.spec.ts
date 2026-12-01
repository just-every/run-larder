import { test, expect } from '@playwright/test'

test('OPS-001 Make & Buy shows dated shortages, progress, cancellation and stale results', async ({ page }) => {
  const entry = process.env.LARDER_OPEN
  if (!entry) throw new Error('Set LARDER_OPEN privately to the rer dev owner-entry URL.')
  try { await page.goto(entry); await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname)) } catch { throw new Error('The private owner entry failed.') }
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(u => u.pathname === '/app')
  }
  const origin = new URL(page.url()).origin
  const command = async (type: string, payload: object) => {
    const response = await page.request.post(origin + '/api/larder/commands', {
      headers: { origin }, data: { type, payload, commandId: crypto.randomUUID() },
    })
    const body = await response.json()
    expect(body.ok, JSON.stringify(body.error)).toBe(true)
    return body.result
  }
  const item = await command('item.save', { sku: 'OPS-001-CHUCK', name: 'Chuck jaws', kind: 'buy', baseUnit: 'each' })
  const customer = await command('party.save', { name: 'Dated planning browser customer', kind: 'customer' })
  const requiredBy = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10)
  const quote = await command('so.quote', { customerId: customer.id, promiseDate: requiredBy, lines: [{ itemId: item.id, quantity: '7' }] })
  await command('so.confirm', { orderId: quote.id, version: quote.version, reserve: false })

  await page.goto(origin + '/app#make/plan')
  const card = page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Dated material run', exact: true }) })
  const start = card.getByRole('button', { name: 'Start material run' })
  const cancel = card.getByRole('button', { name: 'Cancel run' })
  await start.click()
  await expect(card.getByRole('status')).toContainText('Netting passes completed: 0')
  await cancel.click()
  await expect(card.getByRole('status')).toContainText('Canceled')
  await page.reload()
  await expect(card.getByRole('status')).toContainText('Canceled')
  await expect(card.getByRole('table')).toHaveCount(0)

  await start.click()
  const advance = card.getByRole('button', { name: 'Run next pass' })
  await expect(advance).toBeVisible()
  for (let pass = 1; pass <= 12; pass++) {
    await advance.click()
    await expect(card.getByRole('status')).toContainText(`Netting passes completed: ${pass}`)
    if (await start.isVisible()) break
  }
  await expect(card.getByRole('status')).toContainText('Completed')
  const row = card.getByRole('row').filter({ hasText: /chuck jaws/i })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(row).toContainText('7 each')
    await expect(row.locator('time')).toHaveAttribute('datetime', requiredBy)
  }
  await command('item.save', { id: item.id, version: item.version, sku: item.sku, name: 'Revised chuck jaws', kind: 'buy', baseUnit: 'each' })
  await expect(card.getByText('Results are stale.', { exact: false })).toBeVisible({ timeout: 10000 })
  await expect(row).toBeVisible()
})
