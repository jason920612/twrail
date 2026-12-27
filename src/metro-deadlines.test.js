import test from 'node:test'
import assert from 'node:assert/strict'
import { scoreDeadlines, deadlineStats } from '../scripts/metro-deadlines.mjs'
test('only forecasts available at each exact deadline count, once per target', () => {
  const forecasts = [
    [940.001, 1000],
    [940, 1005],
    [820, 1045],
    [700, 920],
    [undefined, 1000],
  ].map(([issued, adaptive]) => ({ id: 35, issued, adaptive }))
  const rows = scoreDeadlines([{ at: 1000 }, { at: 1001 }], 35, forecasts, (p) => p.issued)
  assert.deepEqual(rows, [
    {
      60: { latest: 5, mixed: 25, revised: true },
      180: { latest: 45, mixed: 17, revised: true },
      300: { latest: 80, mixed: 80, revised: false },
    },
    {},
  ])
  assert.deepEqual(
    scoreDeadlines([{ at: 1000 }], 35, forecasts.reverse(), (p) => p.issued),
    rows.slice(0, 1),
  )
  const stats = deadlineStats(rows)
  assert.equal(stats.total, 2)
  assert.equal(stats.leads[0].n, 1)
  assert.equal(stats.leads[0].latest.hits, 1)
  assert.equal(stats.leads[0].mixed.hits, 0)
  assert.equal(stats.leads[2].revised, 0)
})
test('ineligible and unpaired observations are visible in coverage and never scored as hits', () => {
  const stats = deadlineStats(
    scoreDeadlines([{ at: 1000 }], 0, [{ id: 0, adaptive: 1000, issued: 941 }], (p) => p.issued),
  )
  assert.equal(stats.total, 1)
  for (const lead of stats.leads) {
    assert.equal(lead.n, 0)
    assert.equal(lead.latest, undefined)
  }
})
