import test from 'node:test'
import assert from 'node:assert/strict'
import { allowed } from './risk.js'
import { claimDownload, tdxBudget } from './tdx-budget.js'
const start = Date.parse('2026-12-27T00:00:00+08:00')
const d = '20261227'
const due = { active: 100, due: true }
test('Under continuous risk the final Taiwan half-hour still has an available network request', () => {
  let budget = {},
    times = []
  for (let minute = 0; minute < 1440; minute++) {
    const now = start + minute * 60000
    const risk = { ...due, used: budget.used || 0 }
    const claim = claimDownload(budget, d, now, {})
    assert.equal(allowed(risk, budget, now), !!claim)
    if (!claim) continue
    budget = claim
    times.push(minute)
  }
  assert.deepEqual(
    times,
    Array.from({ length: 48 }, (_, i) => i * 30),
  )
  assert.equal(tdxBudget(start + 86399999, 48).release, start + 86400000)
})
test('Unused quota permits bursts only when risk is high and cooldown has passed', () => {
  const noon = start + 43200000
  assert.equal(tdxBudget(noon, 1).available, 24)
  assert.equal(allowed({ ...due, used: 1, due: false }, {}, noon), false)
  assert.equal(allowed({ ...due, used: 1, active: 0 }, {}, noon), false)
  assert.equal(allowed({ ...due, used: 1, next: noon + 1 }, {}, noon), false)
  const hsr = claimDownload({}, d, noon, {})
  assert.equal(claimDownload(hsr, d, noon + 299999, {}), undefined)
  assert.equal(claimDownload(hsr, d, noon + 300000, {}).used, 2)
  assert.equal(claimDownload(hsr, d, noon + 300000, { next: noon + 600000 }), undefined)
  assert.equal(claimDownload({ day: d, used: 25 }, d, noon, {}), undefined)
})
test('A previous day cooldown and shared rate limit survive the Taiwan date rollover', () => {
  const past = { day: '20261226', used: 48, next: start + 60000 }
  assert.equal(claimDownload(past, d, start, {}), undefined)
  assert.equal(claimDownload(past, d, start + 60000, { next: start + 120000 }), undefined)
  const first = claimDownload(past, d, start + 120000, {})
  assert.equal(first.used, 1)
  assert.equal(tdxBudget(start + 120000, first.used).release, start + 1800000)
})
