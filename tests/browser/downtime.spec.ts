import { test, expect, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { overlongClock } from '../api/time-recovery-fixture.mjs'
test.use({ timezoneId: 'UTC' })
const origin = process.env.LARDER_BASE_URL || 'http://127.0.0.1:8787'
async function command(page: Page, type: string, payload: object) {
  const r = await page.request.post(origin + '/api/larder/commands', { headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), type, payload } })
  const b = await r.json(); expect(b.ok, JSON.stringify(b.error)).toBe(true); return b.result
}
async function settled(page: Page) { await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false'); await expect(page.getByRole('alert')).toHaveCount(0) }
async function openTimeClock(page: Page, reference: string) {
  await settled(page)
  await page.getByRole('navigation', { name: 'Larder', exact: true }).getByRole('link', { name: 'Make & buy', exact: true }).click()
  await page.getByRole('navigation', { name: 'Make and buy', exact: true }).getByRole('link', { name: 'Work orders', exact: true }).click()
  await page.getByRole('main').getByRole('link', { name: reference, exact: true }).click()
  const clock = page.getByRole('region', { name: 'Step 1 time clock' })
  await expect(clock).toBeVisible()
  return clock
}
async function shots(page: Page, stage: string, region?: ReturnType<Page['locator']>) {
  await page.setViewportSize({ width: 1440, height: 1000 })
  expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  for (const control of await page.getByRole('button', { name: /^(Previous|Next) (day|week)$/ }).all()) {
    await control.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab')
    await expect(control.getByRole('tooltip')).toBeVisible()
    await page.keyboard.press('Tab'); await control.hover()
    await expect(control.getByRole('tooltip')).toBeVisible()
  }
  if (!process.env.LARDER_SCREENSHOTS) return
  await mkdir(process.env.LARDER_SCREENSHOTS, { recursive: true })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    const path = join(process.env.LARDER_SCREENSHOTS, `${width}-FLOOR-007-${stage}.png`)
    if (region) await region.screenshot({ path }); else await page.screenshot({ path, fullPage: true })
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
}
async function plannedTimes(page: Page, reference: string) {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(origin + '/app#schedule'); await page.reload(); await settled(page)
  await page.getByRole('group', { name: 'Schedule span' }).getByRole('button', { name: 'Week', exact: true }).click()
  await page.locator('.gantt .bar').filter({ hasText: reference }).first().click()
  return page.locator('.job-panel .operations time').evaluateAll(nodes => nodes.map(node => node.getAttribute('datetime')!))
}

test('FLOOR-007 pause for broken tool, notify supervisor in app, revise effort, inspect lost time and changed plan at 1440 with both-width proof', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('Private local entry required.')
  await page.goto(process.env.LARDER_OPEN); await page.waitForURL(u => ['/setup', '/app'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(u => u.pathname === '/app') }
  const clock = new Date(); clock.setUTCHours(13, 45, 0, 0)
  await page.clock.setFixedTime(clock)
  const suffix = crypto.randomUUID().slice(0, 6), today = clock.toISOString().slice(0, 10)
  const raw = await command(page, 'item.save', { sku: `PLATE-${suffix}`, name: `Steel blank ${suffix}`, kind: 'buy', baseUnit: 'each' })
  const product = await command(page, 'item.save', { sku: `DRILLED-${suffix}`, name: `Ohio mounting plate ${suffix}`, kind: 'make', baseUnit: 'each' })
  const location = await command(page, 'location.save', { name: `Plate shelf ${suffix}` })
  await command(page, 'bom.revise', { itemId: product.id, components: [{ itemId: raw.id, quantity: '1' }], routing: [{ name: 'Drill', workCentre: `Drill press ${suffix}`, minutes: 20 }, { name: 'Deburr', workCentre: `Bench ${suffix}`, minutes: 10 }] })
  await command(page, 'opening.record', { locationId: location.id, countedOn: today, countedBy: 'Olive', valuationBasis: 'supplier-invoice', evidence: { name: 'plate-count.txt', contentType: 'text/plain', base64: Buffer.from('Invoice and counted steel blanks').toString('base64') }, lines: [{ itemId: raw.id, quantity: '20', unitCost: '4' }] })
  let work = await command(page, 'wo.draft', { itemId: product.id, quantity: '10', requiredBy: today, reason: 'Customer mounting plates' })
  work = await command(page, 'wo.release', { workOrderId: work.id, version: work.version })
  const dispatchActor = (await (await page.request.get(origin + '/api/larder/state')).json()).actor
  work = await command(page, 'wo.operation.assign', { workOrderId: work.id, version: work.version, sequence: 1, operatorId: dispatchActor.id })
  let following = await command(page, 'wo.draft', { itemId: product.id, quantity: '4', requiredBy: today, reason: 'Following customer batch' })
  following = await command(page, 'wo.release', { workOrderId: following.id, version: following.version })
  const before = await plannedTimes(page, work.reference)
  const followingBefore = await plannedTimes(page, following.reference)
  await page.goto(origin + `/app#make/wo/${work.id}`); await settled(page)
  await page.getByLabel('Step 1 station', { exact: true }).fill('Shared fabrication tablet')
  await page.getByLabel('Step 1 start reason', { exact: true }).fill('Assigned job ready after equipment check')
  await page.getByRole('button', { name: 'Start step 1', exact: true }).click(); await settled(page)
  const task = page.getByRole('region', { name: 'Step 1 progress and downtime', exact: true })
  await shots(page, 'running', task.locator('..'))
  const state = await (await page.request.get(origin + '/api/larder/state')).json()
  // Four calendar days always leave a full working day before the resume
  // estimate, even from Friday evening, so the paused job moves later and the
  // following job can use the gap at any hour.
  const plannedResume = new Date(clock.getTime() + 4 * 86400000)
  const localResume = new Date(plannedResume.getTime() - plannedResume.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  await task.getByLabel('Step 1 downtime reason', { exact: true }).selectOption('breakdown')
  await task.getByLabel('Step 1 downtime note', { exact: true }).fill('Drill bit snapped; supervisor to obtain replacement')
  await task.getByLabel('Step 1 escalation owner', { exact: true }).selectOption(state.actor.id)
  await task.getByLabel('Step 1 estimated resume (local time)', { exact: true }).fill(localResume)
  await shots(page, 'pause-prepared', task.locator('..'))
  await task.getByRole('button', { name: 'Pause step 1', exact: true }).click(); await settled(page)
  await expect(task).toContainText('recorded in app'); await expect(task).toContainText('awaiting acknowledgment')
  await expect(page.getByRole('button', { name: 'Complete step 1', exact: true })).toHaveCount(0)
  await task.getByLabel('Step 1 reported completed quantity', { exact: true }).fill('2.5')
  await task.getByLabel('Step 1 remaining job minutes', { exact: true }).fill('960')
  await task.getByLabel('Step 1 progress reason', { exact: true }).fill('Replacement setup and remaining drilling')
  await task.getByRole('button', { name: 'Record step 1 progress', exact: true }).click(); await settled(page)
  await expect(task).toContainText('2.5 of 10'); await expect(task).toContainText('960 job minutes remaining')
  await shots(page, 'paused-progress', task.locator('..'))
  await page.goto(origin + '/app#today'); await settled(page)
  const notice = page.getByRole('heading', { name: 'Downtime escalations recorded in app', exact: true }).locator('../..')
  await expect(notice).toContainText(work.reference); await expect(notice).toContainText('Drill bit snapped')
  await shots(page, 'supervisor-notice', notice)
  await notice.getByLabel(`${work.reference} supervisor note`, { exact: true }).fill('I own recovery; replacement tool is being sourced')
  await notice.getByRole('button', { name: `Acknowledge ${work.reference} downtime`, exact: true }).click(); await settled(page)
  await expect(notice).toHaveCount(0)
  const after = await plannedTimes(page, work.reference)
  expect(Date.parse(after[0])).toBeGreaterThan(Date.parse(before[0]))
  expect(Date.parse(after.at(-1)!)).toBeGreaterThan(Date.parse(before.at(-1)!))
  expect(Date.parse(after[0])).toBeGreaterThanOrEqual(Date.parse(new Date(localResume).toISOString()))
  await expect(page.locator('.job-panel')).toContainText('paused · 960 job minutes remaining')
  await shots(page, 'affected-plan')
  const followingAfter = await plannedTimes(page, following.reference)
  // The other job can use the gap while the broken tool is being replaced.
  expect(Date.parse(followingAfter.at(-1)!)).toBeLessThan(Date.parse(followingBefore.at(-1)!))
  await shots(page, 'following-plan')
  await page.goto(origin + '/app#make/wo'); await settled(page)
  const report = page.getByRole('heading', { name: 'Lost-time report', exact: true }).locator('../..')
  await report.getByLabel('Lost-time work order', { exact: true }).selectOption(work.id)
  await expect(report).toContainText('Breakdown'); await expect(report).toContainText('Still open'); await expect(report).toContainText('Acknowledged')
  await shots(page, 'open-report', report)
  await page.goto(origin + `/app#make/wo/${work.id}`); await settled(page)
  await task.getByLabel('Step 1 resume reason', { exact: true }).fill('Replacement bit fitted and tested')
  await task.getByRole('button', { name: 'Resume step 1', exact: true }).click(); await settled(page)
  await expect(task).toContainText('stopped'); await expect(page.getByRole('button', { name: 'Complete step 1', exact: true })).toBeVisible()
  await task.getByText('Step 1 progress history', { exact: true }).click(); await expect(task).toContainText('Replacement setup and remaining drilling')
  await shots(page, 'resumed-history', task.locator('..'))
  const end = await (await page.request.get(origin + '/api/larder/state')).json()
  const final = end.workOrders.find((w: any) => w.id === work.id)
  expect(final.output).toBe('0'); expect(final.scrap).toBe('0'); expect(final.status).toBe('released'); expect(final.operationStates[0].status).toBe('running'); expect(final.requiredBy).toBe(today)
  expect(end.lostTimeReport.find((r: any) => r.workOrderId === work.id).status).toBe('closed')
  await page.reload(); await settled(page); await expect(task).toContainText('acknowledged by')
  await page.goto(origin + '/app#make/wo'); await settled(page)
  await report.getByLabel('Lost-time work order', { exact: true }).selectOption(work.id)
  await expect(report).not.toContainText('Still open'); await shots(page, 'closed-report', report)
})

test('FLOOR-002 clock a setup and run, pause for a breakdown, correct a missed stop and have a supervisor approve it at 1440/390', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('Private local entry required.')
  await page.goto(process.env.LARDER_OPEN); await page.waitForURL(u => ['/setup', '/app'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(u => u.pathname === '/app') }
  const suffix = crypto.randomUUID().slice(0, 6), today = new Date().toISOString().slice(0, 10)
  const raw = await command(page, 'item.save', { sku: `CLK-${suffix}`, name: `Clock blank ${suffix}`, kind: 'buy', baseUnit: 'each' })
  const product = await command(page, 'item.save', { sku: `CLK-OUT-${suffix}`, name: `Clocked plate ${suffix}`, kind: 'make', baseUnit: 'each' })
  await command(page, 'bom.revise', { itemId: product.id, components: [{ itemId: raw.id, quantity: '1' }], routing: [{ name: 'Drill', workCentre: `Drill press ${suffix}`, minutes: 20 }] })
  let work = await command(page, 'wo.draft', { itemId: product.id, quantity: '4', requiredBy: today, reason: 'Clocked job' })
  work = await command(page, 'wo.release', { workOrderId: work.id, version: work.version })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.reload()
    const clock = await openTimeClock(page, work.reference)
    await clock.getByRole('button', { name: 'Clock setup on step 1', exact: true }).click(); await settled(page)
    await clock.getByLabel('Step 1 pause reason', { exact: true }).selectOption('breakdown')
    await clock.getByRole('button', { name: 'Pause step 1', exact: true }).click(); await settled(page)
    await expect(clock).toContainText('Setup paused')
    await clock.getByRole('button', { name: 'Resume step 1', exact: true }).click(); await settled(page)
    await clock.getByRole('button', { name: 'Stop step 1', exact: true }).click(); await settled(page)
    await clock.getByRole('button', { name: 'Clock run on step 1', exact: true }).click(); await settled(page)
    // The stop was missed: a correction names the real span and, decided by a supervisor with a reason, closes the entry.
    const entry = (await (await page.request.get(origin + '/api/larder/state')).json()).timeEntries.filter((e: any) => e.workOrderId === work.id && e.phase === 'run').at(-1)
    const local = (offset: number) => { const d = new Date(Date.now() + offset * 3600000 - new Date().getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16) }
    const fix = clock.locator('form').filter({ has: page.getByRole('heading', { name: 'Step 1 correct clocked time', exact: true }) })
    await fix.getByLabel('Step 1 entry to correct', { exact: true }).selectOption(entry.id)
    await fix.getByLabel('Step 1 correct start', { exact: true }).fill(local(-(30 + (width === 390 ? 5 : 0))))
    await fix.getByLabel('Step 1 correct stop', { exact: true }).fill(local(-(28 + (width === 390 ? 5 : 0))))
    await fix.getByLabel('Step 1 correction reason', { exact: true }).fill('Forgot to stop at the end of the shift')
    await fix.getByRole('button', { name: 'Ask for correction on step 1', exact: true }).click(); await settled(page)
    await expect(clock).toContainText('Correction Pending')
    const decide = clock.locator('form').filter({ has: page.getByRole('button', { name: /^Decide correction/ }) })
    await decide.getByLabel(/^Decision reason/).fill('Checked against the shift sheet'); await decide.getByLabel(/^Decision [0-9a-f]{4}$/).selectOption('approve')
    await decide.getByRole('button', { name: /^Decide correction/ }).click(); await settled(page)
    await expect(clock).toContainText('corrected'); await expect(clock).toContainText('2.00 h')
    await shots(page, 'clock', clock)
  }
})

async function recoverClock(page: Page, width: number) {
  let closeClock: (() => Promise<void>) | undefined
  try {
    const { h, operator, manager, accounts, work, original, prior, segments, span } = await overlongClock(fn => { closeClock = fn })
    // The actual app page talks to a real Worker with native sessions and a fixed command clock.
    // Forward only the Larder API so the original clock can be more than sixteen hours old.
    let session = operator.cookie
    // The device still thinks the clock is under sixteen hours old.
    await page.clock.setFixedTime(new Date(span(11, 22, 23).startedAt))
    await page.setViewportSize({ width, height: 1000 })
    await page.route('**/api/larder/**', async route => {
      const req = route.request(), url = new URL(req.url())
      const response = await h.request(url.pathname + url.search, { as: session, method: req.method(), raw: req.postData() ?? undefined })
      await route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() })
    })
    await page.reload()
    const clock = await openTimeClock(page, work.reference)
    await clock.getByRole('button', { name: 'Stop step 1', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('longer than sixteen hours')
    const form = clock.locator('form').filter({ has: page.getByRole('heading', { name: 'Step 1 recover worked time', exact: true }) })
    await expect(form).toBeVisible()
    await expect(clock).toContainText('Correction Pending')
    await expect(clock).toContainText('Pause (Breakdown)')
    await expect(clock).toContainText('Replace drill bit')
    await expect(clock).toContainText('no resume recorded')
    expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    const add = form.getByRole('button', { name: 'Add worked segment', exact: true })
    await add.click(); await add.click()
    const fill = async (i: number, interval: { startedAt: string; stoppedAt: string }) => {
      await form.getByLabel(`Segment ${i + 1} start (UTC)`, { exact: true }).fill(interval.startedAt.slice(0, 16))
      await form.getByLabel(`Segment ${i + 1} stop (UTC)`, { exact: true }).fill(interval.stoppedAt.slice(0, 16))
    }
    for (const [i, segment] of segments.entries()) await fill(i, segment)
    await form.getByLabel('Recovery reason', { exact: true }).fill('Checked the drill station logs')
    const submit = form.getByRole('button', { name: 'Submit worked segments', exact: true })
    await fill(0, span(11, 9, 10))
    await submit.click()
    await expect(page.getByRole('alert')).toContainText('Worked segments cannot overlap')
    await expect(form.getByLabel('Recovery reason', { exact: true })).toHaveValue('Checked the drill station logs')
    await expect(form.getByLabel('Segment 3 stop (UTC)', { exact: true })).toHaveValue(segments[2].stoppedAt.slice(0, 16))
    await fill(0, segments[0])
    const lock = await accounts.run('time.lock', { through: '2026-10-10', reason: 'Close prior day' })
    await submit.click()
    await expect(page.getByRole('alert')).toContainText('accounts must reopen it first')
    await accounts.run('time.reopen', { lockId: lock.id, version: lock.version, reason: 'Review station logs' })
    await submit.click()
    await settled(page)
    await expect(clock).toContainText('Correction Superseded')
    await expect(clock).toContainText('Recovery Pending')
    await expect(clock.getByRole('button', { name: 'Clock run on step 1', exact: true })).toHaveCount(0)
    await expect(clock.getByRole('button', { name: /^Decide recovery/ })).toHaveCount(0)
    const costs = async () => (await h.request('/api/larder/scheduling/labor-costs', { as: manager.cookie })).json()
    expect((await costs()).entries.filter((entry: any) => entry.phase === 'run')).toHaveLength(0)

    session = manager.cookie
    await page.reload()
    await openTimeClock(page, work.reference)
    await expect(clock).toContainText('Checked the drill station logs')
    await expect(clock).toContainText('2026-10-10 13:00:00 UTC')
    for (const segment of segments) {
      await expect(clock.locator(`time[datetime="${segment.startedAt}"]`).last()).toBeVisible()
      await expect(clock.locator(`time[datetime="${segment.stoppedAt}"]`).last()).toBeVisible()
    }
    const decision = clock.locator('form').filter({ has: page.getByRole('button', { name: /^Decide recovery/ }) })
    await decision.getByLabel(/^Decision reason/).fill('Verified the actual intervals')
    await decision.getByLabel(/^Decision [0-9a-f]{4}$/).selectOption('approve')
    const approve = decision.getByRole('button', { name: /^Decide recovery/ })
    const approvalLock = await accounts.run('time.lock', { through: '2026-10-10', reason: 'Close prior day during review' })
    await approve.click()
    await expect(page.getByRole('alert')).toContainText('accounts must reopen it first')
    await accounts.run('time.reopen', { lockId: approvalLock.id, version: approvalLock.version, reason: 'Review station logs' })

    const changePriorStop = async (stoppedAt: string) => {
      const changed = await operator.run('time.correct', { entryId: prior.id, stoppedAt, reason: 'Check earlier setup time' })
      await manager.run('time.decide', { entryId: prior.id, correctionId: changed.corrections.at(-1).id, decision: 'approve', reason: 'Verified earlier setup time' })
    }
    await changePriorStop(span(10, 7, 14).stoppedAt)
    await approve.click()
    await expect(page.getByRole('alert')).toContainText('This person has other recorded time in that span')
    await expect(clock).toContainText('Recovery Pending')
    expect((await costs()).entries.filter((entry: any) => entry.phase === 'run')).toHaveLength(0)
    await changePriorStop(segments[0].startedAt)
    await approve.click()
    await settled(page)
    await expect(clock).toContainText('Recovery Approved')

    session = operator.cookie
    await page.reload()
    await openTimeClock(page, work.reference)
    await expect(clock).toContainText('original clock recovered')
    await expect(clock).toContainText('Pause (Breakdown)')
    await expect(clock.getByText('approved worked segment', { exact: false })).toHaveCount(3)
    await clock.getByRole('button', { name: 'Clock run on step 1', exact: true }).click()
    await settled(page)
    await expect(clock).toContainText('Run running')
    const recorded = (await costs()).entries.filter((entry: any) => entry.phase === 'run').sort((a: any, b: any) => a.startedAt.localeCompare(b.startedAt))
    expect(recorded.map((entry: any) => [entry.recoveredFromEntryId, entry.hours, entry.laborCost])).toEqual([
      [original.id, '4', '160'], [original.id, '4', '160'], [original.id, '10', '600'],
    ])
  } finally {
    await page.unroute('**/api/larder/**')
    await closeClock?.()
  }
}

test('FLOOR-002 recover a refused stop, review exact segments and clock again at 1440/390', async ({ page }) => {
  if (!process.env.LARDER_OPEN) throw new Error('Private local entry required.')
  await page.goto(process.env.LARDER_OPEN); await page.waitForURL(u => ['/setup', '/app'].includes(u.pathname))
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(u => u.pathname === '/app') }
  for (const width of [1440, 390]) await test.step(`Recover on a ${width}px screen`, () => recoverClock(page, width))
})
