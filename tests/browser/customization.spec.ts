import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

const branding: { name: string; primaryColor: string; todayHeading?: string } =
  JSON.parse(readFileSync(new URL('../../src/branding.json', import.meta.url), 'utf8'))
const customization: typeof import('../../src/larder/customization').customization =
  JSON.parse(readFileSync(new URL('../../src/larder/customization.json', import.meta.url), 'utf8'))

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'

async function command(page: Page, type: string, payload: object) {
  const response = await page.request.post(origin + '/api/larder/commands', {
    headers: { Origin: origin },
    data: { commandId: crypto.randomUUID(), type, payload },
  })
  return response.json()
}

async function save(page: Page, type: string, payload: object) {
  const body = await command(page, type, payload)
  expect(body.ok, body.error?.message).toBe(true)
  return body.result
}

test('LARDER-001 LARDER-008 LARDER-013 installed brand, contact category and receiving default', async ({ page }) => {
  const entry = process.env.LARDER_OPEN
  if (!entry) throw new Error('Private local entry required.')
  await page.goto(origin)
  await expect(page.getByRole('heading', { level: 1 })).toContainText(branding.name)
  await expect.poll(() => page.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--rer-accent').trim().toLowerCase())).toBe(branding.primaryColor.toLowerCase())

  try {
    await page.goto(entry)
    await page.waitForURL(url => ['/app', '/setup'].includes(url.pathname))
  } catch {
    throw new Error('The private owner entry failed.')
  }
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(url => url.pathname === '/app')
  }
  await page.goto(origin + '/signin')
  await expect(page.getByRole('heading', { level: 1 })).toContainText(branding.name)
  await expect.poll(() => page.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--rer-accent').trim().toLowerCase())).toBe(branding.primaryColor.toLowerCase())

  await page.goto(origin + '/app#today')
  const today = branding.todayHeading ?? 'What needs attention'
  await expect(page.getByRole('heading', { name: today, exact: true })).toBeVisible()
  await expect(page.locator('.wordmark')).toContainText(branding.name)
  await expect.poll(() => page.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--rer-accent').trim().toLowerCase())).toBe(branding.primaryColor.toLowerCase())

  const name = `Harbour Test Café ${crypto.randomUUID().slice(0, 6)}`
  await page.goto(origin + '/app#settings/setup')
  const contacts = page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Customers and suppliers', exact: true }) })
  await contacts.getByLabel('Name', { exact: true }).fill(name)
  await contacts.getByLabel('Kind', { exact: true }).selectOption('customer')
  const category = customization.contactCategory
  const option = category?.options[0]
  const email = 'dispatch@example.test'
  await contacts.getByLabel('Email', { exact: true }).fill(email)
  if (option && category) await contacts.getByLabel(category.label, { exact: true }).selectOption(option.value)
  await contacts.getByRole('button', { name: 'Add contact', exact: true }).click()
  const contact = contacts.getByRole('row').filter({ hasText: name })
  await expect(contact).toBeVisible()

  const state = await (await page.request.get(origin + '/api/larder/state')).json()
  const saved = state.parties.find((party: { name: string }) => party.name === name)
  expect(saved.contactCategory).toBe(option?.value)
  const bad = await command(page, 'party.save', { ...saved, contactCategory: 'unknown-category-test' })
  expect(bad.error).toMatchObject({ code: 'INPUT', details: { field: 'contactCategory' } })
  if (option && category) {
    await expect(contact.getByText(option.label, { exact: true })).toBeVisible()
    for (const query of [option.label, option.value]) {
      await page.getByRole('searchbox').fill(query)
      await expect(page.getByRole('link', { name: new RegExp(name) })).toContainText(option.label)
    }
    await page.getByRole('searchbox').press('Escape')
    const archive = await (await page.request.get(origin + '/api/larder/archive')).json()
    expect(archive.records.parties.find((party: { id: string }) => party.id === saved.id).contactCategory).toBe(option.value)
    const csv = await (await page.request.get(origin + '/api/larder/archive.csv')).text()
    expect(csv.split(/\r?\n/).find(line => line.includes(saved.id) && line.includes('records.parties'))).toContain(`""contactCategory"":""${option.value}""`)
    const edit = contact.getByRole('button', { name: `Edit ${category.label} for ${name}` })
    const editor = contacts.locator('form').filter({ has: page.getByRole('heading', { name: `Update ${name}`, exact: true }) })
    await edit.click()
    const categoryChoice = editor.getByLabel(category.label, { exact: true })
    await expect(categoryChoice).toBeFocused()
    await expect(categoryChoice).toHaveValue(option.value)
    await categoryChoice.selectOption('')
    await editor.getByRole('button', { name: 'Save category' }).click()
    await expect(editor).toHaveCount(0)
    await expect(contact.getByText(option.label, { exact: true })).toHaveCount(0)
    await expect(contact.getByRole('cell', { name: email, exact: true })).toBeVisible()
    await edit.click()
    await categoryChoice.selectOption(option.value)
    await editor.getByRole('button', { name: 'Save category' }).click()
    await expect(contact.getByText(option.label, { exact: true })).toBeVisible()
  }

  const supplier = await save(page, 'party.save', { name: `${name} Ingredients`, kind: 'supplier' })
  const item = await save(page, 'item.save', { sku: `FLOUR-${saved.id}`, name: 'Bread flour', kind: 'buy', baseUnit: 'kg' })
  const dock = await save(page, 'location.save', { name: `${name} Receiving` })
  const expectedDate = new Date().toISOString().slice(0, 10)
  const draft = await save(page, 'po.draft', { supplierId: supplier.id, expectedDate, reason: 'Ingredient receiving test', lines: [{ itemId: item.id, quantity: '1', unitPrice: '2' }] })
  const order = await save(page, 'po.approve', { poId: draft.id, version: draft.version })
  await page.goto(origin + `/app#make/po/${order.id}`)
  await page.reload()
  const form = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Receive delivery', exact: true }) })
  const inspection = form.getByLabel('Inspection', { exact: true })
  await expect(inspection).toHaveValue(customization.receiptInspectionDefault)
  if (!customization.receiptInspectionDefault) await inspection.selectOption('quarantine')
  const disposition = customization.receiptInspectionDefault || 'quarantine'
  await form.getByLabel('Packing slip').fill('Flour delivery test')
  await form.getByLabel('Into location').selectOption(dock.id)
  await form.getByLabel(/outstanding 1/).fill('1')
  await form.getByLabel('Supplier lot', { exact: true }).fill('FLOUR-TEST-LOT')
  const reply = page.waitForResponse(response => response.url() === origin + '/api/larder/commands' && response.request().method() === 'POST')
  await form.getByRole('button', { name: 'Receive', exact: true }).click()
  expect(await (await reply).json()).toMatchObject({ ok: true, result: { lines: [{ inspection: disposition }] } })
  const received = await (await page.request.get(origin + '/api/larder/state')).json()
  expect(received.lots.find((lot: { code: string }) => lot.code === 'FLOUR-TEST-LOT').status).toBe(disposition === 'quarantine' ? 'quarantined' : 'released')
})
