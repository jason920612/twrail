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
