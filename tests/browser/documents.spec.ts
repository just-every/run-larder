import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

const brand: { quoteFooter?: string } = JSON.parse(readFileSync(new URL('../../src/branding.json', import.meta.url), 'utf8'))
const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'

async function command(page: Page, type: string, payload: object) {
  const response = await page.request.post(origin + '/api/larder/commands', {
    headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload },
  })
  const body = await response.json()
  expect(body.ok, JSON.stringify(body.error)).toBe(true)
  return body.result
}

test('COST-007 prints branded quotes and approved purchase orders and refuses restricted prices', async ({ page, browser }) => {
  const entry = process.env.LARDER_OPEN
  if (!entry) throw new Error('A private local entry is required.')
  await page.goto(entry)
  await page.waitForURL(url => ['/setup', '/app'].includes(url.pathname))
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(url => url.pathname === '/app')
  }

  await page.goto(origin + '/app#settings')
  const settings = page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'US business settings' }) })
  await settings.getByLabel('Legal business name').fill('Oak & Iron Manufacturing')
  await settings.getByLabel('Document accent color').fill('#245c51')
  for (const [prefix, street] of [['Billing', '18 Mill Lane'], ['Shipping', '21 Receiving Road']]) {
    await settings.getByLabel(`${prefix} street`, { exact: true }).fill(street)
    await settings.getByLabel(`${prefix} city`, { exact: true }).fill('Dayton')
    await settings.getByLabel(`${prefix} state`, { exact: true }).fill('OH')
    await settings.getByLabel(`${prefix} ZIP code`, { exact: true }).fill('45402')
  }
  await settings.getByRole('button', { name: 'Save business settings' }).click()
  await expect(settings.getByRole('status')).toContainText('Saved for Oak & Iron Manufacturing')

  const tag = crypto.randomUUID().slice(0, 8)
  const customer = await command(page, 'party.save', { kind: 'customer', name: `Board Shop ${tag}` })
  const supplier = await command(page, 'party.save', { kind: 'supplier', name: `Timber Studio ${tag}` })
  const board = await command(page, 'item.save', { sku: `BOARD-${tag}`, name: 'Oak board', kind: 'buy', baseUnit: 'each', standardCost: '91.83917' })
  const finish = await command(page, 'item.save', { sku: `FINISH-${tag}`, name: 'Finish oil', kind: 'buy', baseUnit: 'each' })
  const delivery = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  const quote = await command(page, 'so.quote', {
    customerId: customer.id, promiseDate: delivery, customerReference: 'Q <countertop>',
    billingAddress: '5 Maple Court\nDayton, OH 45402', shippingAddress: '9 Walnut Lane\nDayton, OH 45402',
    lines: [{ itemId: board.id, quantity: '2', unitPrice: '82.45' }, { itemId: finish.id, quantity: '3', unitPrice: '5.05' }],
  })
  const draft = await command(page, 'po.draft', {
    supplierId: supplier.id, expectedDate: delivery, reason: 'Restock supplies',
    lines: [{ itemId: board.id, quantity: '4', unitPrice: '20.48' }, { itemId: finish.id, quantity: '1.5', unitPrice: '8.12' }],
  })
  const purchasePage = origin + `/app#make/po/${draft.id}`
  const purchaseDocument = origin + `/api/larder/documents/purchase-order/${draft.id}`
  await page.goto(purchasePage)
  await page.reload()
  await expect(page.getByRole('heading', { name: `${draft.reference} Draft` })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Preview purchase order' })).toHaveCount(0)
  expect((await page.request.get(purchaseDocument)).status()).toBe(404)
  const po = await command(page, 'po.approve', { poId: draft.id, version: draft.version })
  expect(po.exposure).toBe('94.1')

  await page.addInitScript(() => { window.print = () => { document.body.dataset.printRequested = 'true' } })
  const quotePage = origin + `/app#orders/${quote.id}`
  const documents = [
    { label: 'quote', title: `Quote ${quote.reference}`, source: quotePage, party: customer.name, ref: quote.customerReference, amount: '180.05', quantities: ['2', '3'], prices: ['82.45', '5.05'], extensions: ['164.90', '15.15'] },
    { label: 'purchase order', title: `Purchase order ${po.reference}`, source: purchasePage, party: supplier.name, ref: '21 Receiving Road', amount: '94.10', quantities: ['4', '1.5'], prices: ['20.48', '8.12'], extensions: ['81.92', '12.18'] },
  ]
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    for (const preview of documents) {
      await page.goto(preview.source)
      await page.getByRole('link', { name: `Preview ${preview.label}`, exact: true }).click()
      await expect(page.getByRole('heading', { name: preview.title, exact: true })).toBeVisible()
      await expect(page.getByText('Oak & Iron Manufacturing', { exact: true })).toBeVisible()
      await expect(page.locator('address')).toHaveText(/18 Mill Lane\s+Dayton, OH 45402\s+US/)
      await expect(page.locator('main')).toHaveCSS('border-top-color', 'rgb(36, 92, 81)')
      await expect(page.getByText(preview.party, { exact: true })).toBeVisible()
      await expect(page.getByText(preview.ref, { exact: preview.label === 'quote' })).toBeVisible()
      const footer = page.locator('main footer')
      if (preview.label === 'quote' && brand.quoteFooter) await expect(footer).toHaveText(brand.quoteFooter)
      else await expect(footer).toHaveCount(0)
      if (preview.label === 'quote') {
        await expect(page.getByText('5 Maple Court', { exact: false })).toBeVisible()
        await expect(page.getByText('9 Walnut Lane', { exact: false })).toBeVisible()
      }
      const table = page.getByRole('table', { name: 'Document line items' })
      for (const [index, item] of [board, finish].entries()) {
        const row = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name: new RegExp(item.sku) }) })
        await expect(row.getByRole('cell')).toHaveText([`${preview.quantities[index]} each`, preview.prices[index], preview.extensions[index]])
      }
      await expect(table.locator('tfoot').getByRole('rowheader')).toHaveText('Total (USD)')
      await expect(table.locator('tfoot').getByRole('cell')).toHaveText(preview.amount)
      await expect(page.locator('main')).not.toContainText('91.83917')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await page.getByRole('button', { name: 'Print', exact: true }).click()
      await expect(page.locator('body')).toHaveAttribute('data-print-requested', 'true')
      await page.emulateMedia({ media: 'print' })
      await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeHidden()
      await expect(table).toBeVisible()
      await page.emulateMedia({ media: 'screen' })
      await page.getByRole('link', { name: `Return to ${preview.label}`, exact: true }).click()
      await expect(page).toHaveURL(preview.source)
    }
  }

  const email = `documents-${tag}@example.test`
  const invitation = await page.request.post(origin + '/auth/invite', {
    headers: { Origin: origin }, data: { email, displayName: `Document reviewer ${tag}`, role: 'member' },
  })
  expect(invitation.status()).toBe(202)
  const context = await browser.newContext({ storageState: await page.context().storageState() })
  try {
    const member = await context.newPage()
    await member.goto(origin + '/auth/dev/enter?as=' + encodeURIComponent(email))
    await member.waitForURL(url => url.pathname === '/app')
    const { operator } = await (await member.request.get(origin + '/auth/session')).json()
    await command(page, 'role.set', { operatorId: operator.id, role: 'warehouse' })
    const quoteDocument = origin + `/api/larder/documents/quote/${quote.id}`
    const allowed = await member.goto(quoteDocument)
    expect(allowed?.status()).toBe(200)
    expect(allowed?.headers()['cache-control']).toContain('no-store')
    expect((await member.request.get(purchaseDocument)).status()).toBe(200)

    const localBin = await command(page, 'location.save', { name: `Local bin ${tag}` })
    const otherBin = await command(page, 'location.save', { name: `Other bin ${tag}` })
    await command(page, 'receipt.create', {
      poId: po.id, supplierReference: 'Packing slip',
      lines: [{ lineId: po.lines[0].id, locationId: otherBin.id, quantity: '1' }],
    })
    await command(page, 'member.scope', { operatorId: operator.id, locations: [localBin.id] })
    await member.goto(purchasePage)
    await expect(member.locator('main')).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 })
    await expect(member.getByRole('heading', { name: `${po.reference} Part received` })).toBeVisible()
    await expect(member.getByRole('link', { name: 'Preview purchase order' })).toHaveCount(0)
    const outside = await member.request.get(purchaseDocument)
    const missing = await member.request.get(origin + `/api/larder/documents/purchase-order/${crypto.randomUUID()}`)
    expect(outside.status()).toBe(404)
    expect(missing.status()).toBe(404)
    expect(await outside.json()).toEqual(await missing.json())
    expect((await member.request.get(quoteDocument)).status()).toBe(200)

    await command(page, 'member.scope', { operatorId: operator.id, costsRestricted: true, locations: null })
    for (const url of [quoteDocument, purchaseDocument]) {
      const response = await member.goto(url)
      expect(response?.status()).toBe(403)
      const denied = await response!.json()
      expect(denied).toEqual({ ok: false, error: { code: 'FORBIDDEN', message: 'This document contains prices your account is restricted from.', details: null } })
    }
    for (const document of documents) {
      await member.goto(document.source)
      await expect(member.locator('main')).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 })
      await expect(member.getByRole('link', { name: `Preview ${document.label}`, exact: true })).toHaveCount(0)
    }
  } finally {
    await context.close()
  }
})
