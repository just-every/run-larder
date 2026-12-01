import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { readTraveler, readZebra } from '../print-proof.mjs'

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'
async function command(page: Page, type: string, payload: object) {
  const response = await page.request.post(origin + '/api/larder/commands', {
    headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload },
  })
  const body = await response.json()
  expect(body.ok, JSON.stringify(body.error)).toBe(true)
  return body.result
}
const state = async (page: Page) => (await page.request.get(origin + '/api/larder/state')).json()

test('FLOOR-009 download and reprint the stock label and job traveler, then scan the label at a second station at 1440/390', async ({ page, context }) => {
  if (!process.env.LARDER_OPEN) throw new Error('A private local owner entry is required.')
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(process.env.LARDER_OPEN)
  await page.waitForURL(u => ['/setup', '/app'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(u => u.pathname === '/app')
  }

  const tag = crypto.randomUUID().slice(0, 6), today = new Date().toISOString().slice(0, 10)
  const raw = await command(page, 'item.save', { sku: `BLANK-${tag}`, name: `Alloy blank ${tag}`, kind: 'buy', baseUnit: 'each', tracking: 'batch' })
  const item = await command(page, 'item.save', { sku: `BRACKET-${tag}`, name: `Bracket ${tag}`, kind: 'make', baseUnit: 'each' })
  const rack = await command(page, 'location.save', { name: `Print stock rack ${tag}` })
  const lotCode = `HEAT-${tag}`
  const opening = await command(page, 'opening.record', {
    locationId: rack.id, countedOn: today, countedBy: 'Fixture counter', valuationBasis: 'supplier-invoice',
    evidence: { name: 'count.txt', contentType: 'text/plain', base64: Buffer.from('Counted four blanks').toString('base64') },
    lines: [{ itemId: raw.id, quantity: '4', unitCost: '2', lot: lotCode }],
  })
  await command(page, 'bom.revise', { itemId: item.id, components: [{ itemId: raw.id, quantity: '1' }], routing: [{ name: 'Mill the bracket', workCentre: 'Mill station', minutes: 3 }] })
  const draft = await command(page, 'wo.draft', { itemId: item.id, quantity: '1', requiredBy: today, reason: 'Traveler fixture' })
  const job = await command(page, 'wo.release', { workOrderId: draft.id, version: draft.version })
  const before = await state(page)

  await page.goto(origin + '/app#stock')
  await page.reload()
  const labelCard = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Lot labels', exact: true }) })
  await labelCard.getByLabel('Lot to label').selectOption(opening.lines[0].lotId)
  const download = async (station: Page, name: string, extension: 'zpl' | 'pdf') => {
    const pending = station.waitForEvent('download')
    await station.getByRole('button', { name, exact: true }).click()
    const file = await pending
    expect(file.suggestedFilename()).toMatch(new RegExp(`\\.${extension}$`))
    return readFile((await file.path())!)
  }
  const label = await download(page, 'Download Zebra label', 'zpl')
  const code = readZebra(label.toString())
  await labelCard.getByLabel('Reprint reason').fill('Replace damaged label')
  expect(await download(page, 'Reprint Zebra label', 'zpl')).toEqual(label)

  const station = await context.newPage()
  await station.setViewportSize({ width: 390, height: 844 })
  await station.goto(origin + `/app#make/wo/${job.id}`)
  const operations = station.getByRole('region', { name: 'Pinned operation tasks' })
  await expect(operations.getByRole('heading', { name: 'Job traveler', exact: true })).toBeVisible()
  const pdf = await download(station, 'Download PDF traveler', 'pdf')
  const traveler = await readTraveler(pdf)
  expect(traveler).toContain(job.reference)
  expect(traveler).toContain('Mill the bracket')
  await operations.getByLabel('Reprint reason').fill('Copy for the next station')
  expect(await readTraveler(await download(station, 'Reprint PDF traveler', 'pdf'))).toBe(traveler)
  const scan = station.getByRole('region', { name: 'Scan materials to issue' })
  await scan.getByLabel('Scan code').fill(code)
  await scan.getByLabel('Scan code').press('Enter')
  await expect(scan.getByRole('status')).toContainText(`Scanned ${raw.name} · lot ${lotCode}.`)
  expect(await station.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)

  const after = await state(station)
  expect(after.movements).toEqual(before.movements)
  expect(after.reservations).toEqual(before.reservations)
  for (const [ref, reason] of [[opening.lines[0].lotId, 'Replace damaged label'], [job.id, 'Copy for the next station']]) {
    const response = await station.request.get(origin + '/api/larder/audit?' + new URLSearchParams({ type: 'print.document', ref }))
    expect(response.ok()).toBe(true)
    const audit = await response.json()
    expect(audit.entries.map((e: any) => [e.actorId, e.reason])).toEqual([[after.actor.id, 'Initial print'], [after.actor.id, reason]])
  }
})
