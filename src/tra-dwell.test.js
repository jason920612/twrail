import { applyBias } from './precision.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildTrips, plans, locate } from './engine.js'
import { advance, inferCalls } from './quantized.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const route = () => ({
  len: 1000,
  points: [
    [121, 25],
    [121.01, 25],
  ],
  arc: [0, 1000],
})
const train = {
  id: 'T',
  kind: '區間',
  calls: [
    ['A', 100, 100],
    ['B', 400, 550],
    ['C', 850, 1030],
  ],
}
const state = {
  station: 'A',
  index: 0,
  at: 100000,
  center: 300,
  minute: 5,
  low: 270,
  high: 359,
  sigma: 10,
  method: 'filter',
}
function project(extra = {}) {
  return buildTrips(
    { trains: [train], when: 101000, delayState: { T: { ...state, ...extra } } },
    false,
    {},
    route,
    core,
  )[0]
}
test('TRA allocates recovery to the stop, leaving the following trip duration and predicted arrival intact', () => {
  const t = project()
  assert.deepEqual(t.calls, [
    ['A', 400, 400],
    ['B', 700, 810],
    ['C', 1110, 1290],
  ])
  assert.deepEqual(t.quantized.dwellCuts, { 1: 40 })
  assert.equal(locate(t, 809, route, core).speed, 0)
  assert.ok(locate(t, 820, route, core).speed > 0)
  const plan = plans([t], 'B', 'C', 800, route, core)[0]
  assert.equal(plan.legs[0].start, 810)
  assert.equal(plan.legs[0].dwellCut, 40)
  assert.equal(plan.arrival, 1110)
  assert.deepEqual(plans([t], 'B', 'C', 811, route, core), [])
})
test('TRA never uses running slack, an upstream pass or a traffic delay as dwell savings', () => {
  const refs = new Map([['區間|B|C', 240]])
  const { calls, dwellCuts } = inferCalls(train, state, refs, core, state.at)
  assert.equal(dwellCuts[1], 40)
  assert.equal(calls[2][1] - calls[1][2], 280)
  assert.equal(calls[2][1] - 850, advance(train, state, 2, refs, core).center)
  const through = inferCalls(train, { ...state, index: 1, station: 'X', offset: 90 }, refs, core, state.at)
  assert.deepEqual(through.dwellCuts, {})
  const impacted = project({ useTraffic: true, traffic: { seconds: { B: 25, C: 60 } } })
  assert.equal(impacted.calls[1][2], 835)
  assert.equal(impacted.calls[2][1], 1170)
})
test('TRA dwell adjustments respect selected methods, quantization and the published departure floor', () => {
  for (const [method, cut] of [
    ['blend', 20],
    ['filter', 40],
    ['carry', 0],
    ['growth', 0],
  ]) {
    const t = project({ method })
    assert.equal(850 - t.calls[1][2], cut)
  }
  const small = project({ minute: 0, center: 13, low: 0, high: 30 })
  assert.equal(small.calls[1][2], 550)
  assert.equal(small.calls[2][1], 850)
  assert.equal(small.quantized.dwellCuts[1], 13)
  const blended = project({ minute: 0, center: 13, low: 0, high: 30, method: 'blend' })
  assert.equal(blended.calls[1][2], 550)
  assert.equal(blended.quantized.dwellCuts[1], 7)
})

test('Earlier arrival calibration cannot move a recovered departure before the schedule', () => {
  const t = project({ minute: 0, center: 13, low: 0, high: 30 })
  applyBias([t], { '區間|B': { n: 3, value: -10 } })
  assert.equal(t.calls[1][1], 403)
  assert.equal(t.calls[1][2], 550)
  assert.equal(t.quantized.dwellCuts[1], 3)
})
