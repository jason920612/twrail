import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { batchInputs, receiptForecasts, forwardBatch, forwardStats } from './receipt-study.js'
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
