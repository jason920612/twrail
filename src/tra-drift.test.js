import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { allowed, record } from './risk.js'
import {
  historyGroup,
  projectedRisk,
  seedBands,
  dailyBands,
  learnDrift,
  driftSummary,
  fleetDecision,
} from './tra-drift.js'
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

test('Short exposure does not dominate the mixed estimate at a distant horizon', () => {
  const f = {}
  learnDrift(
    f,
    Array.from({ length: 18 }, (_, i) => ({ minute: 6, age: 1, miss: Number(i < 2) })),
    core,
  )
  const forecast = (age) => projectedRisk(f.drift, 6, age, core)
  assert.equal(forecast(0).adjusted, 0)
  assert.ok(forecast(20).adjusted < forecast(20).specific)
  for (let i = 1; i <= 90; i++) assert.ok(forecast(i).adjusted >= forecast(i - 1).adjusted)
  const archive = dailyBands(f.drift)
  for (const item of Object.values(archive)) delete item.roots
  const restored = {}
  seedBands(restored, [archive])
  assert.equal(restored.driftPrior.late.roots, 18)
})
test('Risk comparison uses eligible pre-download ages only and has a separate live veto', () => {
  const { filter, decide } = fixture()
  const batch = rows.map((x, i) => ({ ...x, eligible: i !== 0, decisionAge: i === 1 ? 4 : 20 }))
  learnDrift(filter, batch, core)
  assert.equal(filter.drift.check.n, 38)
  assert.equal(filter.drift.check.batches, 1)
  const good = {
    n: 120,
    batches: 3,
    miss: 65,
    original: { loss: 30, flags: 55, detected: 42 },
    adjusted: { loss: 28, flags: 56, detected: 44 },
  }
  filter.drift.check = good
  assert.equal(decide().fleet.useAdjusted, true)
  assert.equal(decide().fleet.perTrain.T0.risk, decide().fleet.perTrain.T0.adjusted)
  for (const worse of [{ loss: 31 }, { detected: 41 }, { flags: 58 }]) {
    const bad = { ...good, adjusted: { ...good.adjusted, ...worse } }
    assert.equal(decide({ liveComparison: bad }).fleet.useAdjusted, false)
    assert.equal(decide({ liveComparison: { ...bad, batches: 2 } }).fleet.useAdjusted, true)
  }
  const snapshot = { at: now, rows: [{ id: 'T0', delay: 3 }] }
  const votes = decide()
  const updated = record({}, snapshot, votes, { at: now, n: 1, miss: 1 }, [
    { id: 'T0', miss: 1 },
    { id: 'missing', miss: 1 },
  ])
  assert.equal(updated.liveComparison.n, 1)
  assert.equal(updated.liveComparison.selected.loss, (votes.fleet.perTrain.T0.risk - 1) ** 2)
  assert.equal(record(updated, snapshot, votes).liveComparison.n, 1)
})
test('A high-risk group can veto extra downloads only after independent batches, without blocking network checks', () => {
  const { filter, decide } = fixture()
  const live = { n: 30, batches: 2, baseline: 900, updated: 500, avoided: 3, created: 4 }
  filter.losses.cohort = { live, replay: { ...live, batches: 9 } }
  assert.equal(decide().reason, 'cohort')
  live.batches = 3
  live.n = 29
  assert.equal(decide().reason, 'cohort')
  live.n = 30
  assert.equal(decide().due, false)
  assert.equal(decide({ due: true }).reason, 'network')
  live.created = 2
  assert.equal(decide().reason, 'cohort')
  live.updated = 900
  assert.equal(decide().due, false)
})

test('TRA residuals use only available reports and start learning after the whole batch', () => {
  const state = { at: now, minute: 3 }
  assert.equal(historyGroup(state), 'single')
  assert.equal(historyGroup(state, state), 'single')
  assert.equal(historyGroup(state, { at: now - 5400000, minute: 3 }), 'single')
  assert.equal(historyGroup(state, { at: now - 60000, minute: 3 }), 'steady')
  assert.equal(historyGroup(state, { at: now - 60000, minute: 2 }), 'changed')
  assert.equal(core.driftResidual(10000, 20), 250)
  assert.equal(core.driftResidual(-1000000, 100), -2500)
  assert.equal(core.driftResidual(1000000, 100), 2500)
  const { filter } = fixture()
  const samples = rows.map((x, i) => ({ ...x, group: 'steady', eligible: i > 0 }))
  learnDrift(filter, samples, core)
  const trial = filter.drift.historyCheck
  assert.equal(filter.drift.history.steady.n, 39)
  assert.equal(trial.batches, 1)
  assert.deepEqual(trial.original, trial.adjusted)
  assert.deepEqual(Object.keys(dailyBands(filter.drift)), ['all', 'onTime', 'minor', 'late'])
})
test('TRA history correction needs both comparisons and backs off when live detections fall', () => {
  const { filter, decide } = fixture()
  filter.drift.history = { single: { n: 80, residual: -20 } }
  const history = {
    n: 120,
    batches: 3,
    miss: 50,
    original: { loss: 30, flags: 55, detected: 42 },
    adjusted: { loss: 28, flags: 56, detected: 44 },
  }
  filter.drift.historyCheck = structuredClone(history)
  const before = decide()
  const vote = before.fleet.perTrain.T0
  assert.ok(vote.corrected < vote.base)
  assert.equal(vote.risk, vote.base)
  const next = record({}, { at: now, rows: [{ id: 'T0', delay: 2 }] }, before, undefined, [
    { id: 'T0', miss: 1 },
  ])
  assert.equal(next.liveComparison.history.adjusted.loss, (vote.corrected - 1) ** 2)
  const live = () => decide({ liveComparison: { history } }).fleet
  assert.equal(live().perTrain.T0.risk, vote.corrected)
  history.adjusted.detected = 41
  assert.equal(live().perTrain.T0.risk, vote.base)
  history.adjusted.detected = 44
  filter.drift.historyCheck.batches = 2
  assert.equal(live().useHistory, false)
})
