import { readFileSync } from 'node:fs'

const fleetCap = 200
const { cap, count, suites } = JSON.parse(readFileSync(new URL('../test-budget.json', import.meta.url), 'utf8'))
const counts = [suites.api, suites.browser, suites.runtime]
if (cap > fleetCap) throw new Error(`Test budget cap ${cap} exceeds the fleet limit of ${fleetCap}.`)
if (![cap, count, ...counts].every(value => Number.isSafeInteger(value) && value > 0)
  || suites.runtime !== 1 || counts.reduce((sum, value) => sum + value, 0) !== count || count > cap) {
  throw new Error('Invalid test-budget.json. The suite counts must add up to the recorded total within the cap.')
}

const suite = process.argv[2]
if (suite === undefined) {
  console.log(`Test budget: ${count}/${cap} (${suites.api} API, ${suites.browser} browser, ${suites.runtime} runtime)`)
} else {
  if (suite !== 'api' && suite !== 'browser') throw new Error(`Unknown test suite: ${suite}`)
  const report = readFileSync(0, 'utf8')
  // Node's TAP summary includes skipped tests. Playwright's list report marks
  // every discovered case as skipped, including cases that require live inputs.
  const actual = suite === 'api'
    ? Number([...report.matchAll(/^# tests (\d+)$/gm)].at(-1)?.[1])
    : JSON.parse(report).stats?.skipped
  if (actual !== suites[suite]) {
    throw new Error(`${suite} test budget records ${suites[suite]}, runner reported ${actual ?? 'no count'}.`)
  }
  console.log(`${suite} test budget verified: ${actual}`)
}
