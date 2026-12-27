import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildTrips, plans } from './engine.js'
import { startMedian, updateStarts } from './tra-start.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const t = {
  id: '1',
  kind: '區間',
  calls: [
    ['A', 29400, 29400],
    ['B', 29600, 29630],
    ['C', 29900, 29900],
    ['D', 32600, 32600],
  ],
}
const path = () => ({ len: 1000 })
test('Minute mixture keeps on-time mass and limits unsourced shifts to one bin', () => {
  assert.equal(startMedian([0, 0, 0], core), 0)
  assert.equal(startMedian([30, 60], core), 60)
  assert.ok(startMedian([0, 1, 1], core) > 0 && startMedian([0, 1, 1], core) < 60)
})
test('One frozen forecast per train survives supersession for scoring, never for motion', () => {
  const f = { trains: {}, losses: {}, starts: { seen: {}, minutes: Array(30).fill(1), pending: {} } }
  updateStarts(f, [t], [], { at: 1000, received: 3000 }, core)
  const p = f.starts.pending['1']
  assert.equal(p.seconds, 60)
  assert.equal(p.active, false)
  f.trains['1'] = { station: 'A' }
  updateStarts(f, [t], [{ id: '1', station: 'A', delay: 5 }], { at: 600000 }, core)
  assert.equal(p.superseded, true)
  const row = { id: '1', station: 'B', delay: 2 }
  for (const at of [920000, 930000]) updateStarts(f, [t], [row], { at }, core)
  assert.equal(f.losses.starts.n, 1)
  assert.equal(f.losses.starts.samples, 31)
  assert.equal(f.losses.starts.trial.gap, 30)
  assert.equal(f.losses.starts.applied.gap, 90)
  assert.equal(f.starts.pending['1'], undefined)
})
test('A fleet estimate changes motion but never grants later boarding, never overrides individual delay', () => {
  const p = { active: true, available: 3000, n: 42, seconds: 60 }
  const run = (when, extra = {}, rows = []) =>
    buildTrips(
      { trains: [t], when, startForecasts: { 1: { ...p, ...extra } }, snap: { rows } },
      false,
      {},
      path,
      core,
    )[0]
  for (const a of [
    run(2999),
    run(3000, { active: false }),
    run(3000, { superseded: true }),
    run(3000, {}, [{ id: '1', station: 'B', delay: 0 }]),
  ])
    assert.deepEqual(a.calls, t.calls)
  const a = run(3000)
  assert.deepEqual(
    a.calls.map((c) => c[1]),
    [29400, 29660, 29960, 32614],
  )
  assert.equal(plans([a], 'B', 'C', 29631, path, core, 120, false).length, 0)
  assert.equal(plans([a], 'B', 'C', 29630, path, core, 120, false)[0].arrival, 29960)
  assert.equal(run(3000, {}, [{ id: '1', station: 'A', delay: 4 }]).calls[1][1], 29840)
})

test('Start forecasts activate only after later batches and turn off when on-time services dominate', () => {
  const f = { trains: {}, losses: {}, starts: { seen: {}, minutes: Array(30).fill(1), pending: {} } }
  const trains = Array.from({ length: 95 }, (_, i) => ({ ...t, id: String(i) }))
  const batch = (at, from, to, delay) =>
    updateStarts(
      f,
      trains,
      trains.slice(from, to).map(({ id }) => ({ id, station: 'B', delay })),
      { at },
      core,
    )
  batch(1000, 0, 0, 0)
  batch(760000, 0, 15, 1)
  batch(800000, 15, 30, 1)
  assert.equal(f.losses.starts.active, false)
  batch(860000, 30, 31, 1)
  assert.equal(f.losses.starts.active, true)
  assert.equal(f.starts.pending['31'].active, false)
  batch(900000, 31, 95, 0)
  assert.equal(f.losses.starts.active, false)
  assert.equal(f.losses.starts.used, 0)
})
