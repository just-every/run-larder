import test from 'node:test'

// Each scenario owns its installation and cleanup. A failure in one scenario
// must leave the remaining verification steps runnable and visible in TAP.
export function journey(title, steps) {
  test(title, async t => {
    const failures = []
    for (const [name, run] of steps) {
      const cleanup = []
      try {
        await run({ after: close => cleanup.push(close) })
        t.diagnostic(name)
      } catch (error) {
        failures.push(new Error(name, { cause: error }))
      } finally {
        for (const close of cleanup) {
          try {
            await close()
          } catch (error) {
            failures.push(new Error(`Cleanup after ${name}`, { cause: error }))
          }
        }
      }
    }
    if (failures.length) {
      for (const error of failures) t.diagnostic(`${error.message}\n${error.cause?.stack ?? error.cause}`)
      throw new AggregateError(failures, `${failures.length} scenario failure(s)`)
    }
  })
}
