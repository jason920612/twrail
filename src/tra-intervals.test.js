import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { intervalTrial, learnIntervals } from './tra-intervals.js'
import { inferCalls } from './quantized.js'
import { timingBuffer } from './planner.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const train = {
  kind: '區間',
  calls: [
    ['A', 0, 0],
    ['B', 360, 390],
    ['C', 1500, 1500],
  ],
}
const state = { center: 300, low: 270, high: 359, sigma: 10, minute: 5, index: 0, at: 0, method: 'carry' }
test('TRA range trials require later batches and preserve asymmetric evidence without moving the ETA', () => {
  const filter = { losses: {} }
  const run = (prior, count, minute) =>
    learnIntervals(
      filter,
      Array.from({ length: count }, () => intervalTrial(state, 300, minute, 120, 360, prior, core)),
    ).late
  const training = run(state, 30, 10)
  assert.equal(training.short.active, false)
  assert.equal(training.short.late, 270)
  assert.equal(training.short.early, 0)
  assert.equal(filter.losses.ranges.base.n, 0)
  const trial = run({ ...state, intervals: training }, 30, 10)
  assert.equal(trial.short.active, false)
  const enabled = run({ ...state, intervals: trial }, 30, 10)
  assert.equal(enabled.short.active, true)
  assert.equal(filter.losses.ranges.applied.miss, 60)
  const old = inferCalls(train, state, new Map(), core, 120000)
  const fresh = inferCalls(train, { ...state, intervals: enabled }, new Map(), core, 120000)
  assert.deepEqual(old.calls, fresh.calls)
  assert.deepEqual(old.bounds[0], fresh.bounds[0])
  assert.deepEqual(old.bounds[2], fresh.bounds[2])
  assert.equal(timingBuffer(fresh, 1, true), timingBuffer(old, 1, true))
  assert.equal(timingBuffer(fresh, 1), 270)
  assert.equal(fresh.rangeSamples[1], 90)
  run({ ...state, intervals: enabled }, 1, 10)
  assert.equal(filter.losses.ranges.applied.miss, 60)
  assert.equal(filter.losses.ranges.base.miss, 61)
})
test('Huge stale buffers cannot win by covering the minute range alone', () => {
  const filter = { losses: {} }
  const stale = { ...state, intervals: { short: { late: 900, early: 300 } } }
  const row = intervalTrial(state, 300, 6, 120, 360, stale, core)
  assert.equal(row.trial.miss, 0)
  assert.ok(row.trial.score > row.base.score)
  for (let i = 0; i < 2; i++)
    assert.equal(learnIntervals(filter, Array(40).fill(row)).late.short.active, false)
  assert.equal(intervalTrial(state, 300, 5, 120, 5401, state, core), undefined)
})
