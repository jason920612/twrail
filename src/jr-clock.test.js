import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { newWindows, updateWindows, windowStats } from './jr-window.js'
import { buildTrips, geometry, localTime } from './engine.js'
import { fresh } from './model.js'
import { boardingDeadline } from './planner.js'
import { corridors } from './japan.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const net = JSON.parse(readFileSync('public/network.json'))
const route = geometry(net)
const start = Date.parse('2026-12-27T10:00:00+09:00')
const train = { id: 'R', kind: '普通', dir: 1, dest: '大阪', line: corridors.kyoto, a: '0415', b: '0416' }
const trip = {
  id: 'R',
  calls: [
    ['0415', 35940, 35970],
    ['0416', 36180, 36210],
  ],
}
function begin(state, i = 0, more = {}) {
  const at = start + i * 240000
  const row = { ...train, at, stateSince: at - 60000, ...more }
  const trips = [{ ...trip, calls: trip.calls.map(([s, a, d]) => [s, a + i * 240, d + i * 240]) }]
  updateWindows(state, { at, rows: [row] }, trips, route, core, at + 1000)
  return row
}
function finish(state, row, more = {}) {
  const at = row.at + 90000
  updateWindows(
    state,
    { at, rows: [{ ...row, a: '0416', b: '####', station: '0416', at, stateSince: at - 10000, ...more }] },
    [],
    route,
    core,
    at + 1000,
  )
}
test('JR section median respects physical floors, paired validation and the original boarding cutoff', () => {
  assert.equal(core.sectionMedian(60, -120, -120, 20), 20)
  assert.equal(core.sectionMedian(194, -60, -49, 1), 140)
  const state = newWindows()
  finish(state, begin(state))
  const id = Object.keys(state.clock.segments)[0]
  state.clock.segments[id] = [-70, -50, -60, -35]
  const evidence = (n) => ({
    n,
    baseline: 20000 * n,
    candidate: 0,
    miss: n,
    trialMiss: 0,
    errors: Array.from({ length: n }, () => [20000, 0]),
  })
  state.clock.direct = { repeated: evidence(19) }
  const held = begin(state, 1)
  assert.equal(held.window.directSamples, undefined)
  finish(state, held)
  assert.equal(state.clock.direct.repeated.n, 20)
  const good = structuredClone(state)
  const row = begin(good, 2)
  assert.equal(row.window.directSamples, 5)
  const shown = buildTrips({ snap: { at: row.at, rows: [row] }, model: fresh() }, true, net, route, core)[0]
  assert.equal(shown.calls[1][1], localTime(row.window.expected, true))
  const saved = JSON.parse(JSON.stringify(good))
  finish(saved, row)
  assert.equal(windowStats(saved).clock.direct.n, 1)
  const late = structuredClone(state)
  late.clock.segments[id] = [66, 66, 66]
  const delayed = begin(late, 2)
  const t = buildTrips(
    { snap: { at: delayed.at, rows: [delayed] }, model: fresh() },
    true,
    net,
    route,
    core,
  )[0]
  assert.equal(t.directShift, 20)
  assert.equal(boardingDeadline(t, 1), t.calls[1][2] - 20)
  for (const reset of [{ trialMiss: 21 }, { candidate: 500000 }]) {
    const branch = structuredClone(state)
    Object.assign(branch.clock.direct.repeated, reset)
    assert.equal(begin(branch, 2).window.directSamples, undefined)
  }
  state.clock.direct.repeated = evidence(200)
  finish(state, begin(state, 2))
  assert.equal(state.clock.direct.repeated.n, 200)
  assert.equal(state.clock.direct.repeated.baseline, 199 * 20000 + 100000)
})
test('JR state timing never scores a future, stale, cross-feed, missing or revised clock', () => {
  for (const changes of [
    { stateSince: start + 90001 },
    { stateSince: start + 1000 },
    { stateSince: undefined },
    { line: 'other' },
  ]) {
    const state = newWindows()
    const row = begin(state)
    finish(state, row, changes)
    assert.equal(windowStats(state).clock, null)
  }
  const state = newWindows()
  const row = begin(state)
  const at = start + 30000
  updateWindows(state, { at, rows: [{ ...row, at, stateSince: start + 1 }] }, [trip], route, core, at)
  finish(state, row)
  assert.equal(windowStats(state).clock, null)
  assert.equal(windowStats(state).n, 1)
})
test('JR candidate is learned after forecast, survives serialization and drives the displayed arrival', () => {
  let state = newWindows()
  for (let i = 0; i < 12; i++) {
    const row = begin(state, i)
    assert.equal(row.window.clockStart, undefined)
    finish(state, row)
    state = JSON.parse(JSON.stringify(state))
  }
  const row = begin(state, 12)
  assert.equal(row.window.clockStart, row.stateSince)
  const [shown] = buildTrips({ snap: { at: row.at, rows: [row] }, model: fresh() }, true, net, route, core)
  assert.equal(shown.calls[1][1], localTime(row.window.expected, true))
  assert.equal(shown.calls[0][2], localTime(row.stateSince, true))
  finish(state, row)
  const stats = windowStats(state).clock
  assert.equal(stats.n, 13)
  assert.equal(stats.applied, 1)
  assert.ok(stats.selected.mae < stats.baseline.mae)
  assert.equal(stats.lead, 79)
  assert.equal(stats.ahead.n, 13)
  assert.equal(stats.checks.changed, 13)
  assert.equal(stats.checks.inside, 13)
})
test('a consistently worse timestamp candidate cannot replace the interval model', () => {
  const state = newWindows()
  for (let i = 0; i < 18; i++) {
    const row = begin(state, i, { stateSince: start + i * 240000 - 590000 })
    finish(state, row, { stateSince: row.at + 89999 })
  }
  assert.equal(windowStats(state).clock.applied, 0)
})
test('JR section weighting requires twelve prior disagreements, lower error and no extra misses', () => {
  const state = newWindows()
  for (let i = 0; i < 12; i++) finish(state, begin(state, i))
  const g = Object.values(state.clock.families)[0]
  g.errors = Array(12).fill(100)
  Object.values(state.clock.segments)[0].fill(-20)
  for (const [n, candidate, trialMiss, use] of [
    [11, 100, 0, false],
    [12, 1000, 0, false],
    [12, 100, 1, false],
    [12, 100, 0, true],
  ]) {
    g.pair = { n, baseline: 1000, candidate, miss: 0, trialMiss }
    const branch = structuredClone(state)
    const row = begin(branch, 12)
    const c = branch.pending.R.clock
    assert.notEqual(c.focused, c.original)
    assert.equal(row.window.expected, use ? c.focused : c.original)
    const saved = JSON.parse(JSON.stringify(branch))
    finish(saved, row)
    assert.equal(saved.clock.families[c.family].pair.n, n + 1)
    assert.equal(saved.history.at(-1).clock.switched, use)
    assert.equal(windowStats(saved).clock.switched?.n ?? 0, Number(use))
  }
})
