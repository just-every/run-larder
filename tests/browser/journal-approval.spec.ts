import { test, expect, type Page } from '@playwright/test'

const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'
const command = async (page: Page, type: string, payload: object) => {
  const response = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload } })
  const body = await response.json()
  expect(body.ok, JSON.stringify(body.error)).toBe(true)
  return body.result
}

test('GOV-010 Accounts prepares and revises a journal and reviewers release the revised CSV at 1440/390', async ({ page, browser }) => {
  const entry = process.env.LARDER_OPEN
  if (!entry) throw new Error('A private local entry is required.')
  await page.goto(entry); await page.waitForURL(u => ['/setup', '/app'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL(u => u.pathname === '/app')
  }
  const runId = crypto.randomUUID().slice(0, 8)
  async function member(role: string, name: string) {
    const email = `journal-${role}-${runId}@example.test`
    expect((await page.request.post(origin + '/auth/invite', { headers: { Origin: origin }, data: { email, displayName: name, role: 'member' } })).status()).toBe(202)
    const context = await browser.newContext({ storageState: await page.context().storageState() })
    const memberPage = await context.newPage()
    await memberPage.goto(origin + '/auth/dev/enter?as=' + encodeURIComponent(email))
    await memberPage.waitForURL(u => u.pathname === '/app')
    const native = await (await memberPage.request.get(origin + '/auth/session')).json()
    await command(page, 'role.set', { operatorId: native.operator.id, role })
    return memberPage
  }
  const accounts = await member('accounts', 'Alex Accounts'), manager = await member('manager', 'Margot Manager')
  const date = new Date().toISOString().slice(0, 10)
  const location = await command(page, 'location.save', { name: `Ledger bench ${runId}` })
  const item = await command(page, 'item.save', { sku: `LEDGER-${runId}`, name: 'Ledger test timber', kind: 'buy', baseUnit: 'each' })
  await command(page, 'opening.record', { locationId: location.id, countedOn: date, valuationBasis: 'supplier-invoice', countedBy: 'Olive', evidence: { name: 'count.txt', contentType: 'text/plain', base64: Buffer.from('Opening count sheet').toString('base64') }, lines: [{ itemId: item.id, quantity: '1', unitCost: '125' }] })
  const batch = await command(accounts, 'handoff.prepare', {})
  try {
    await page.goto(origin + '/app#more/approvals')
    const policies = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Approval policies', exact: true }) })
    await policies.getByLabel('Approval', { exact: true }).selectOption('ledger')
    await policies.getByLabel('Threshold', { exact: true }).fill('100')
    await policies.getByLabel('Signatures needed', { exact: true }).selectOption('2')
    await policies.getByLabel('Reason', { exact: true }).fill('Two reviewers above $100')
    await policies.getByRole('button', { name: 'Save policy' }).click()
    await expect(policies.getByRole('cell', { name: 'Journal adjustments (total debits in USD)' })).toBeVisible()

    await accounts.setViewportSize({ width: 1440, height: 1000 })
    await accounts.goto(`${origin}/app#handoff/${batch.id}`)
    await accounts.reload()
    const sourceIndex = batch.lines.findIndex((line: any) => line.itemSku === item.sku)
    expect(sourceIndex).toBeGreaterThanOrEqual(0)
    await accounts.getByLabel('Source line', { exact: true }).selectOption(batch.lines[sourceIndex].id)
    await accounts.getByLabel('Journal date').fill(date)
    await accounts.getByLabel('Reason', { exact: true }).fill('Reclassify material into variance')
    await accounts.getByLabel('Account 1').fill('5100 Materials expense')
    await accounts.getByLabel('Account 2').fill('1200 Inventory')
    await accounts.getByLabel('Amount 1 (USD)').fill('125')
    await accounts.getByLabel('Amount 2 (USD)').fill('125')
    await accounts.getByRole('button', { name: 'Prepare journal draft' }).click()
    await expect(accounts.getByRole('heading', { name: /^JA-/ })).toBeVisible()
    await expect(accounts.getByRole('link', { name: batch.reference })).toBeVisible()
    await expect(accounts.getByRole('link', { name: 'Download journal CSV' })).toHaveCount(0)
    const journalUrl = accounts.url(), journalId = journalUrl.split('/').at(-1)
    await manager.goto(journalUrl)
    await manager.reload()
    const source = manager.getByRole('link', { name: batch.reference }).locator('..')
    await expect(source).toContainText(`Line ${sourceIndex + 1} ·`)
    await expect(source).toContainText(item.sku)
    await manager.getByRole('button', { name: 'Approve journal revision' }).click()
    await expect(manager.getByText('1 of 2 approvals for revision 1', { exact: false })).toBeVisible()
    await accounts.reload()
    await accounts.getByLabel('Account 1').fill('5101 Materials variance')
    await accounts.getByRole('button', { name: 'Save journal revision' }).click()
    await expect(accounts.getByText('Invalidated', { exact: true })).toBeVisible()
    await expect(accounts.getByText('0 of 2 approvals for revision 2', { exact: false })).toBeVisible()

    await page.setViewportSize({ width: 390, height: 1000 })
    await page.goto(journalUrl)
    await page.reload()
    await expect(page.getByText('5101 Materials variance', { exact: true })).toBeVisible()
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.getByRole('button', { name: 'Approve journal revision' }).click()
    await expect(page.getByText('1 of 2 approvals for revision 2', { exact: false })).toBeVisible()
    expect((await page.request.get(`${origin}/api/larder/handoffs/journals/${journalId}.csv`)).status()).toBe(409)
    await manager.reload()
    await manager.getByRole('button', { name: 'Approve journal revision' }).click()
    await expect(manager.getByRole('link', { name: 'Download journal CSV' })).toBeVisible()
    await accounts.reload()
    const download = accounts.waitForEvent('download')
    await accounts.getByRole('link', { name: 'Download journal CSV' }).click()
    expect((await download).suggestedFilename()).toMatch(/^larder-JA-\d+\.csv$/)
  } finally {
    await command(page, 'approval.policy', { category: 'ledger', thresholdUsd: '100', signatures: 2, enabled: false, reason: 'Journal approval journey finished' })
    await accounts.context().close()
    await manager.context().close()
  }
})
