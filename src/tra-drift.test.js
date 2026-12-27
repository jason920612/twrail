import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { allowed, record } from './risk.js'
import { seedBands, dailyBands, learnDrift, driftSummary, fleetDecision } from './tra-drift.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const now = Date.parse('2026-12-27T16:00:00+08:00')
const rows = Array.from({ length: 40 }, (_, i) => ({
  minute: i < 20 ? 10 : 0,
  age: 20,
  miss: Number(i < 20),
}))
function fixture() {
  const at = now - 20 * 60000
  const filter = {
    at,
    trains: {},
    losses: { sync: { n: 50, updated: 150, baseline: 300, updatedMiss: 5, baselineMiss: 10 } },
  }
  for (let i = 0; i < 3; i++) learnDrift(filter, rows, core)
  const trips = rows.slice(0, 25).map((_, i) => {
    const id = 'T' + i
    filter.trains[id] = { at, minute: i < 5 ? 10 : 0, center: i < 5 ? 600 : 0 }
    return {
      id,
      calls: [
        ['A', 54000, 54000],
        ['B', 59000, 59000],
      ],
    }
  })
  const decide = (opts = {}) =>
    fleetDecision(
      { age: 20, used: 8, due: false, risk: 0.45, key: 'interval15-40-normal', ...opts },
      filter,
      trips,
      now,
      core,
    )
  return { filter, trips, decide }
}
test('TRA delay groups are scored before training the batch and cannot influence decisions on sparse data', () => {
  const f = {}
  learnDrift(f, rows, core)
  assert.equal(f.drift.specific, f.drift.pooled)
  const { filter, decide } = fixture()
  assert.ok(driftSummary(filter.drift).validated)
  filter.drift.batches = 2
  assert.equal(decide().due, false)
  filter.drift.batches = 3
  filter.drift.specific = filter.drift.pooled
  assert.equal(decide().due, false)
})
test('early sync needs material risk, fresh evidence, demonstrated benefit, cooldown and spare quota', () => {
  const { filter, decide } = fixture()
  const risk = decide()
  assert.equal(risk.reason, 'cohort')
  assert.equal(risk.fleet.high, 5)
  assert.equal(risk.fleet.required, 5)
  assert.ok(allowed(risk, {}, now))
  assert.ok(!allowed(risk, { next: now + 1 }, now))
  assert.equal(decide({ age: 4 }).due, false)
  assert.equal(decide({ used: 32 }).due, false)
  assert.equal(decide({ used: 32, due: true }).reason, 'network')
  filter.trains.T0.at -= 60000
  assert.equal(decide().due, false)
  filter.trains.T0.at = filter.at
  filter.losses.sync.updatedMiss = 11
  assert.equal(decide().due, false)
})
test('completed delayed services remain eligible and unmatched trips never count as misses', () => {
  const { trips, decide } = fixture()
  trips[0].calls[1][2] = 57500
  trips[1].calls[1][2] = 56999
  const risk = decide()
  assert.equal(risk.active, 24)
  assert.equal(risk.fleet.high, 4)
  assert.ok(risk.fleet.perTrain.T0)
  assert.ok(!risk.fleet.perTrain.T1)
  const snap = { at: now, rows: [{ id: 'T0', delay: 5 }] }
  const result = record({}, snap, risk, { at: now, n: 2, miss: 1 }, [
    { id: 'T0', miss: 1 },
    { id: 'T10', miss: 0 },
  ])
  assert.equal(result.last.cohortN, 1)
  assert.equal(result.last.cohortMiss, 1)
})
test('cross-day priors retain only aggregated bands and do not compound yesterday’s history', () => {
  const first = fixture().filter
  const previous = dailyBands(first.drift)
  const today = { trains: {} }
  seedBands(today, [previous, undefined, { all: { n: -1 } }])
  learnDrift(today, rows, core)
  assert.deepEqual(today.trains, {})
  assert.equal(today.drift.all.n, 40)
  assert.equal(today.drift.prior.all.n, 120)
  assert.ok(today.drift.specific < today.drift.pooled)
  assert.equal(driftSummary(today.drift).validated, false)
  const next = {}
  seedBands(next, [previous, dailyBands(today.drift)])
  assert.equal(next.driftPrior.all.n, 160)
})
