import { activeAt } from '../src/tra-drift.js'
import { claimDownload, dailyLimit } from '../src/tdx-budget.js'

// An offline capacity stress test. Force demand at a fixed interval during
// service and charge one HSR schedule fetch at midnight to both policies.
export function compareBudget(trips, day) {
  const start = Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6)) - 8 * 3600000
  const minutes = []
  for (let m = 0; m < 1440; m++) {
    if (trips.some((t) => activeAt(t, start + m * 60000, 0))) minutes.push(m)
  }
  function run(interval, paced) {
    let budget = { day, used: 1, next: start + 300000 }
    const calls = []
    for (const m of minutes) {
      const now = start + m * 60000
      if (m < (calls.at(-1) ?? -interval) + interval || budget.used >= dailyLimit || now < budget.next)
        continue
      const next = paced
        ? claimDownload(budget, day, now, {})
        : { ...budget, used: budget.used + 1, next: now + 300000 }
      if (!next) continue
      calls.push(m)
      budget = next
    }
    return {
      tra: calls.length,
      after18: calls.filter((m) => m >= 1080).length,
      lastMinute: calls.at(-1) ?? null,
    }
  }
  return {
    day,
    scenarios: [5, 19, 30].map((interval) => ({
      interval,
      original: run(interval, false),
      paced: run(interval, true),
    })),
  }
}
