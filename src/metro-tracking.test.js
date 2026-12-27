import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  batchLeadStudy,
  batchInputs,
  receiptForecasts,
  forwardBatch,
  forwardStats,
} from './receipt-study.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const route = () => ({ len: 1056 })

test('Codelang prior weight increases with batch width and decreases with prior variance', () => {
  for (let width = 1; width <= 60; width++) {
    let last = 1000000
    for (const prior of [1, 5200, 10000, 35200, 100000]) {
      const gain = core.batchGain(width, prior)
      assert.equal(gain, Math.floor((width ** 2 * 1e8) / (width ** 2 * 100 + 12 * prior)))
      assert.ok(gain <= last)
      if (width > 1) assert.ok(gain >= core.batchGain(width - 1, prior))
      last = gain
    }
  }
})

const batch = (station, next, minute, received) =>
  Array.from({ length: 12 }, (_, i) => ({
    dest: 'D' + i,
    station,
    next,
    received,
    at: minute * 60 + (i < (station === 'B' ? 7 : 4) ? 55 : 64),
  }))
const a = batch('A', 'B', 10, 670),
  b = batch('B', 'C', 12, 792),
  c = batch('C', 'D', 14, 910)

test('Continuous minute tracking is blind to both clocks and constrained by each inferred batch', () => {
  const rows = [...a, ...b, ...c]
  const run = (xs) => receiptForecasts(batchInputs(xs, core), route, core, {}, true)
  const p = run(rows)
  assert.equal(p.size, 24)
  assert.ok([...p.values()].some((x) => x.tracked !== x.adaptive))
  assert.deepEqual(
    p,
    run(rows.map((r) => ({ ...r, at: Math.floor(r.at / 60) * 60 + 30, received: r.received * 3 }))),
  )
  for (const r of batchInputs(rows, core).slice(12)) {
    const x = p.get(r.id)
    assert.ok(Number.isFinite(x.tracked))
    assert.ok(x.refined >= r.minute * 60 + r.start && x.refined < r.minute * 60 + r.stop)
  }
})

test('Continuous tracking scores only pre-issued estimates and skips old archives without a paired prediction', () => {
  const state = {}
  forwardBatch(state, a, 670, route, core)
  const saved = JSON.parse(JSON.stringify(state))
  const frozen = saved.batch.pending.map(([key, [p]]) => [
    key.split('/')[1],
    p.adaptive,
    Math.round(p.track.center),
  ])
  for (const p of state.batch.pending.flatMap(([, ps]) => ps)) delete p.track
  forwardBatch(state, b, 792, route, core)
  assert.equal(forwardStats(state).batch.tracking, undefined)
  forwardBatch(saved, b, 792, route, core)
  forwardBatch(saved, b, 792, route, core)
  assert.equal(forwardStats(saved).batch.tracking.n, 12)
  const expected = frozen.map(([dest, old, tracked]) => {
    const at = b.find((r) => r.dest === dest).at
    return [Math.abs(at - old), Math.abs(at - tracked)]
  })
  assert.deepEqual(saved.batch.tracking, expected)
})

test('Codelang bounds the influence of a run around an integer or half-second median', () => {
  for (let offset = -90; offset <= 90; offset++) {
    for (let median2 = -180; median2 <= 180; median2++)
      assert.equal(core.boundedResidual(offset, median2), Math.max(-30, Math.min(30, offset * 2 - median2)))
  }
})

test('bounded tracking keeps the original trajectory, freezes both estimates and scores uncapped misses', () => {
  const timed = Object.assign(() => ({ len: 1056 }), {
    metroTimes: { travel: { 'A-B': 90 }, dwell: { 'A-B': 30 } },
  })
  const state = {
    batch: { clock: {}, issued: {}, history: [], shifts: { through: [0, 0, 0, 90], 'A-B': [0, 0, 0, 90] } },
  }
  forwardBatch(state, a, 670, timed, core)
  const saved = JSON.parse(JSON.stringify(state))
  const expected = state.batch.pending.map(([k, [p]]) => {
    const actual = b.find((x) => x.dest === k.split('/')[1]).at
    assert.equal(p.bounded.center - p.track.center, 4)
    return [Math.abs(actual - Math.round(p.track.center)), Math.abs(actual - Math.round(p.bounded.center))]
  })
  for (const [, items] of state.batch.pending) for (const p of items) delete p.bounded
  forwardBatch(state, b, 792, timed, core)
  assert.equal(forwardStats(state).batch.bounded, undefined)
  forwardBatch(saved, b, 792, timed, core)
  assert.deepEqual(saved.batch.bounded, expected)
  assert.equal(forwardStats(saved).batch.bounded.n, 12)
  assert.ok(expected.some((x) => x[1] > 15))
})

test('lead bins use the actual earlier receipt after prediction without changing estimates', () => {
  const run = (received) =>
    batchLeadStudy(
      [...a, ...b, ...c.map((r) => ({ ...r, received })), ...batch('D', 'E', 16, 1060)],
      route,
      core,
    )
  const early = run(900),
    late = run(1000)
  assert.equal(early.from60.bounded.length, 4)
  assert.equal(early.from120.bounded.length, 8)
  assert.equal(late.under30.bounded.length, 12)
  for (const k of ['bounded', 'tracked'])
    assert.deepEqual([...early.from60[k], ...early.from120[k]].sort(), late.under30[k].slice().sort())
})
