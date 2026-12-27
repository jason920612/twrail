import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { newMetroSpans, updateMetroSpans, applyMetroSpan, spanReport } from './metro-spans.js'
import { replayMetroSpans } from '../scripts/metro-spans.mjs'
import { metroTrips } from './metro.js'
import { plans } from './planner.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync('public/rail.wasm'))).exports
const midnight = Date.parse('2026-12-27T00:00:00+08:00')
const at = (s) => midnight + s * 1000
const route = Object.assign(() => ({ len: 1000 }), {
  metroTimes: { travel: { 'A-B': 80, 'B-C': 80, 'C-D': 80 }, dwell: { 'A-B': 20, 'B-C': 20, 'C-D': 20 } },
})
function frame(index = 0, second = 100, id = 'R1') {
  return {
    id,
    metro: true,
    kind: '北捷',
    calls: ['A', 'B', 'C', 'D']
      .slice(index)
      .map((s, i) => [s, second + 100 * i, second + 100 * i + (index + i === 3 ? 0 : 20)]),
  }
}
function trained() {
  const state = newMetroSpans()
  state.paths['A/B/C'] = [220, 220, 220, 220]
  state.checks[2] = Array.from({ length: 40 }, () => ({ base: 21, trial: 10 }))
  return state
}
test('multi-stop estimates preserve the next station, dwell and routing margins', () => {
  const spans = trained()
  const state = {
    spans,
    at: at(100),
    runs: [{ id: 'R1', path: ['A', 'B', 'C', 'D'], at: at(100), eta: 100 }],
    learned: {},
  }
  const before = metroTrips(state, at(120), route, core)[0]
  updateMetroSpans(spans, [before], at(120), core)
  const trip = metroTrips(state, at(120), route, core)[0]
  assert.deepEqual(trip.spanOffsets, { 2: 10 })
  assert.deepEqual(trip.calls.slice(0, 2), before.calls.slice(0, 2))
  assert.deepEqual(trip.calls[2], ['C', 310, 330])
  assert.deepEqual(trip.margins, before.margins)
  assert.equal(plans([trip], 'A', 'C', 110, route, core, 0)[0].arrival, 310)
  const onward = {
    id: 'S2',
    kind: '區間',
    calls: [
      ['C', 304, 305],
      ['E', 400, 410],
    ],
  }
  assert.equal(plans([before, onward], 'A', 'E', 110, route, core, 0).length, 1)
  assert.equal(plans([trip, onward], 'A', 'E', 110, route, core, 0).length, 0)
})
test('freeze both variants, score once and reject a missing station or a changed destination', () => {
  for (const mode of ['ok', 'missing', 'destination']) {
    const s = trained()
    updateMetroSpans(s, [frame()], at(120), core)
    if (mode !== 'missing') updateMetroSpans(s, [frame(1, 200)], at(220), core)
    const current = frame(2, 320)
    if (mode === 'destination') current.calls[1][0] = 'X'
    const restored = JSON.parse(JSON.stringify(s))
    const scores = updateMetroSpans(restored, [current], at(340), core)
    assert.equal(scores.length, mode === 'ok' ? 1 : 0)
    if (mode === 'ok') {
      assert.equal(spanReport(scores).base.mae, 20)
      assert.equal(spanReport(scores).selected.mae, 10)
    }
    assert.deepEqual(updateMetroSpans(restored, [current], at(350), core), [])
  }
})
test('section updates cannot influence a train in the same batch and fewer hits veto adoption', () => {
  const s = trained()
  s.paths['A/B/C'].pop()
  updateMetroSpans(s, [frame()], at(120), core)
  updateMetroSpans(s, [frame(1, 200)], at(220), core)
  updateMetroSpans(s, [frame(2, 310), frame(0, 310, 'R2')], at(320), core)
  assert.equal(s.pending.R2[0].targets[2].trial, 209)
  s.checks[2] = Array.from({ length: 40 }, (_, i) => ({ base: i % 2 ? 50 : 10, trial: 17 }))
  const t = frame(0, 400, 'R3')
  updateMetroSpans(s, [t], at(405), core)
  assert.equal(applyMetroSpan(s, t, at(400)).spanOffsets, undefined)
})
test('historical projections are removed during replay and cannot enter live scores', () => {
  const t = frame()
  t.spanOffsets = { 2: 10 }
  t.calls[2][1] += 10
  t.calls[2][2] += 10
  const seed = replayMetroSpans([{ at: at(120), trips: [t] }], core, true)
  assert.equal(seed.pending.R1[0].targets[2].base, 200)
  assert.deepEqual(seed.history, [])
  assert.equal(seed.pending.R1[0].seed, true)
})

import { blindSpans } from '../scripts/metro-blind-spans.mjs'
import { batchInputs } from './receipt-study.js'
import { metroLines } from './metro.js'

test('multi-stop blind forecasts survive replacing both clocks, and future rows cannot revise a forecast', () => {
  const net = { lines: { [metroLines[0]]: ['A', 'B', 'C', 'D'] } }
  const rows = []
  for (let run = 0; run < 6; run++) {
    for (const [station, next, minute] of [
      ['A', 'B', 0],
      ['B', 'C', 2],
      ['C', 'D', 4],
    ]) {
      rows.push({
        station,
        next,
        dest: 'D',
        at: (run * 10 + minute) * 60 + 9,
        received: run * 100 + minute,
      })
    }
  }
  const trace = (xs) => blindSpans(batchInputs(xs, core), net, route, core)
  const values = trace(rows)
  assert.ok(values.length > 0)
  assert.equal(values[0].i, 2)
  assert.deepEqual(
    trace(rows.map((x) => ({ ...x, at: x.at + 42, received: 10000 + x.received * 3 }))),
    values,
  )
  assert.deepEqual(trace(rows.slice(0, -3)), values.slice(0, -1))
})
