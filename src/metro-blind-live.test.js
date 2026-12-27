import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { metroLines } from './metro.js'
import { batchInputs } from './receipt-study.js'
import { blindSpans } from '../scripts/metro-blind-spans.mjs'
import {
  newBlindLive,
  seedBlindLive,
  updateBlindLive,
  blindLiveStats,
} from '../scripts/metro-blind-live.mjs'
const net = { lines: { [metroLines[0]]: ['A', 'B', 'C', 'D'] } }
const core = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync('public/rail.wasm'))).exports
const route = Object.assign(() => ({ len: 1000 }), {
  metroTimes: { travel: { 'A-B': 80, 'B-C': 80 }, dwell: { 'A-B': 20, 'B-C': 20 } },
})
const day = '20261227'
const snaps = []
for (let i = 0; i < 8; i++)
  for (const [station, next, j] of [
    ['A', 'B', 0],
    ['B', 'C', 1],
    ['C', 'D', 2],
  ]) {
    const at = 6000 + i * 600 + j * 120 + 9
    snaps.push({ at: (at + 20) * 1000, raw: [{ at, station, next, dest: 'D' }] })
  }
function run(xs, state = newBlindLive()) {
  for (const snap of xs) {
    updateBlindLive(state, snap.raw, day, snap.at, net, route, core)
    state = JSON.parse(JSON.stringify(state))
  }
  return state
}
test('incremental masked multi-stop forecasts equal replay including overlapping batches and restarts', () => {
  const rows = snaps.flatMap((s) => s.raw.map((r) => ({ ...r, day, received: s.at / 1000 })))
  const frozen = blindSpans(batchInputs(rows, core), net, route, core)
  const state = run(snaps)
  assert.equal(state.scores.length, 5)
  assert.deepEqual(
    state.scores,
    frozen.map((p) => ({
      i: p.i,
      base: Math.abs(p.base - rows[p.id].at),
      trial: Math.abs(p.trial - rows[p.id].at),
      refined: Math.abs(p.refined - rows[p.id].at),
      line: metroLines[0],
      adaptive: Math.abs(p.adaptive - rows[p.id].at),
    })),
  )
  assert.equal(blindLiveStats(state).near.n, 5)
  assert.equal(blindLiveStats(state).far, undefined)
  const changed = run(
    snaps.map((s) => ({ at: s.at + 9000, raw: s.raw.map((r) => ({ ...r, at: r.at + 23 })) })),
  )
  assert.deepEqual(changed.model, state.model)
  assert.notDeepEqual(changed.scores, state.scores)
})
test('initialization never counts old forecasts and replayed batches cannot duplicate scores', () => {
  const state = seedBlindLive(snaps.slice(0, -1), day, net, route, core)
  const next = run(snaps.slice(-1), state)
  assert.equal(next.scores.length, 0)
  assert.deepEqual(run(snaps, next), next)
})
test('the live scorer checks the original receipt at the 60 second boundary', () => {
  const shifted = (lag) =>
    snaps.map((s, i) =>
      i === snaps.length - 3
        ? { ...s, at: s.at + lag }
        : i === snaps.length - 2
          ? { ...s, at: s.at + 80000 }
          : s,
    )
  const a = run(shifted(160000)),
    b = run(shifted(160001))
  assert.equal(a.scores.length, 5)
  assert.equal(b.scores.length, 4)
})
test('recent weight is shrunk and limited, and only paired forecasts enter comparison', () => {
  assert.equal(core.recentWeight(0, 60), 0)
  assert.equal(core.recentWeight(40, 60), 500)
  assert.equal(core.recentWeight(100, 60), 1000)
  const historical = { i: 2, base: 70, trial: 65, refined: 60 }
  const scores = [
    historical,
    { ...historical, line: 'A', refined: 16, adaptive: 14 },
    { ...historical, line: 'B', refined: 15, adaptive: 17 },
  ]
  const result = blindLiveStats({ scores })
  assert.equal(result.n, 3)
  assert.equal(result.comparison.n, 2)
  assert.equal(result.comparison.before.mae, 15.5)
  assert.equal(result.byLine.A.after.hits, 1)
  assert.equal(result.byLine.B.before.hits, 1)
  assert.equal(result.byLine.B.after.hits, 0)
})
test('only past gains for the same destination can shift a newly issued estimate', () => {
  const masked = batchInputs([{ day, station: 'A', next: 'B', dest: 'D', at: 6009, received: 6200 }], core)
  function predict(gains) {
    const durations = [...Array(12).fill(200), 260, 260, 260]
    const state = { gains, paths: { 'A/B/C': durations }, refined: { 'A/B/C': durations } }
    blindSpans(masked, net, route, core, state)
    return state.issued[0][1].chain[0].targets[2]
  }
  const off = predict({ D: [-10], C: [100] })
  assert.equal(off.adaptive, off.refined)
  const on = predict({ D: [100] })
  assert.equal(on.adaptive, on.fast)
  assert.ok(on.adaptive > off.adaptive)
})
