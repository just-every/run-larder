import { test, expect, type Page } from '@playwright/test'

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'

async function command(page: Page, type: string, payload: object) {
  const response = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload } })
  const body = await response.json()
  expect(body.ok, JSON.stringify(body.error)).toBe(true)
  return body.result
}

test('US-002 attach a resale certificate on the quote and read the evidence on the confirmed order', async ({ page }) => {
  const entry = process.env.LARDER_OPEN
  if (!entry) throw new Error('A private local entry is required.')
  try { await page.goto(entry); await page.waitForURL(u => ['/app', '/setup'].includes(u.pathname)) } catch { throw new Error('Local owner entry failed.') }
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(u => u.pathname === '/app')
  }

  const suffix = crypto.randomUUID().slice(0, 6)
  const customer = await command(page, 'party.save', { name: `Tabletop Retail ${suffix}`, kind: 'customer' })
  const item = await command(page, 'item.save', { sku: `RESALE-${suffix}`, name: 'Retail tray', kind: 'buy', baseUnit: 'each', salePrice: '40' })
  const expiresOn = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)
  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto(origin + '/app#orders')
  await page.reload()
  await page.getByRole('button', { name: 'New quote', exact: true }).click()
  const saveQuote = page.getByRole('button', { name: 'Save quote', exact: true })
  const quote = page.locator('form').filter({ has: saveQuote })
  await quote.getByLabel('Customer', { exact: true }).selectOption(customer.id)
  await quote.getByLabel('Promise date', { exact: true }).fill(expiresOn)
  await quote.getByLabel('Item 1', { exact: true }).selectOption(item.id)
  await quote.getByLabel('Quantity', { exact: true }).fill('2')
  await saveQuote.click()
  await expect(page.getByText('Tax unresolved', { exact: true })).toBeVisible()
  await expect(page.getByText('No resale certificate attached.', { exact: true })).toBeVisible()

  await page.getByLabel('Ship-to jurisdiction', { exact: true }).fill('OH')
  await page.getByRole('button', { name: 'Save ship-to jurisdiction' }).click()
  await expect(page.getByText('Ship-to jurisdiction OH', { exact: true })).toBeVisible()

  const filename = 'ohio-resale.txt'
  const bytes = 'Ohio resale certificate — Tabletop Retail'
  await page.getByLabel('Certificate jurisdiction', { exact: true }).fill('OH')
  await page.getByLabel('Certificate expiry (UTC date)', { exact: true }).fill(expiresOn)
  await page.getByLabel('Resale certificate file', { exact: true }).setInputFiles({ name: filename, mimeType: 'text/plain', buffer: Buffer.from(bytes) })
  await page.getByRole('button', { name: 'Attach resale certificate' }).click()
  await expect(page.getByText('Matching resale certificate on file.', { exact: true })).toBeVisible()
  await expect(page.getByText('Tax unresolved', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Confirm order and reserve stock' }).click()
  await expect(page.getByText('Confirmed', { exact: true }).first()).toBeVisible()
  await page.reload()
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(page.getByText('Matching resale certificate on file.', { exact: true })).toBeVisible()
    await expect(page.getByText('Tax unresolved', { exact: true })).toBeVisible()
    const evidence = page.getByRole('link', { name: filename, exact: true })
    await expect(evidence).toBeVisible()
    await expect(evidence.locator('..')).toContainText(/OH · Expires .+ \(UTC\)/)
    await expect(page.getByLabel('Resale certificate file', { exact: true })).toHaveCount(0)
  }
  const url = await page.getByRole('link', { name: filename, exact: true }).getAttribute('href')
  const response = await page.request.get(origin + url)
  expect(response.status()).toBe(200)
  expect(await response.text()).toBe(bytes)

  await page.getByLabel('Revised shipping address', { exact: true }).fill('Pittsburgh, PA')
  await page.getByLabel('Revised ship-to jurisdiction', { exact: true }).fill('PA')
  await page.getByLabel('Customer approver', { exact: true }).fill('Tabletop Retail buyer')
  await page.getByLabel('Customer approval reference', { exact: true }).fill('Updated purchase order')
  await page.getByLabel('Reason for revision', { exact: true }).fill('Customer changed delivery destination.')
  await page.getByRole('button', { name: 'Preview order revision', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Order revision preview' })).toContainText('Ship-to jurisdiction changes from OH to PA.')
  await expect(page.getByText('Matching resale certificate on file.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Apply customer-approved revision', exact: true }).click()
  await expect(page.getByText('The certificate jurisdiction differs from the ship-to jurisdiction.', { exact: true })).toBeVisible()
  await expect(page.getByText('Tax unresolved', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: filename, exact: true })).toHaveAttribute('href', url!)
})
