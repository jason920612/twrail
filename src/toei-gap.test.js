import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { newGaps, updateGaps, gapStats, applyGap } from './toei-gap.js'
import { motionTimes, updateTrip } from './toei.js'
import { newAudit, lockPredictions } from './precision.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync('public/rail.wasm'))).exports
const route = () => ({ len: 300 })
const train = {
  id: 'T·1',
  day: '20261227',
  toei: true,
  number: 6,
  calls: [
    ['A', 50, 60, 1],
    ['B', 160, 170, 2],
    ['C', 270, 280, 3],
  ],
}
const key = '20261227/T·1'
function step(state, at, row, version = 'a') {
  const snap = {
    at,
    received: at,
    receivedMs: at * 1000,
    trips: row ? { [key]: { at, seq: 2, stopped: true, times: [], ...row } } : {},
    version,
  }
  snap.projections = updateGaps(state, snap, [train], 0, route, core)
  return snap
}
test('a short disappearance freezes the last delay for the map and leaves passenger times and source status alone', () => {
  const s = newGaps()
  step(s, 300, {})
  const first = step(s, 330)
  const restored = JSON.parse(JSON.stringify(s))
  const snap = step(restored, 360)
  assert.deepEqual(first.projections, snap.projections)
  const t = updateTrip(train, snap, 0, {}, core)
  applyGap(t, snap, 359999)
  assert.equal(t.tramCarry, undefined)
  applyGap(t, snap, 360000)
  assert.equal(t.realtime, false)
  assert.equal(t.calls[2][1], 270)
  t.motion = motionTimes(t, route, core)
  assert.equal(t.motion[2][1], 400)
  const audit = newAudit()
  lockPredictions(audit, [t], 330000, 0, train.day)
  assert.equal(audit.pending['20261227|T·1|C|3'].toeiInput, 'carry')
  const live = step(restored, 405, { seq: 3 })
  assert.deepEqual(live.projections, {})
  assert.equal(gapStats(restored).selected.mean, 0)
  assert.equal(gapStats(restored).base.mean, 125)
  assert.equal(gapStats(restored).ahead.n, 1)
  step(restored, 405, { seq: 3 })
  assert.equal(gapStats(restored).n, 1)
})
test('wait rule is learned from earlier batches, holds the reported station without reversing and never slides', () => {
  const s = newGaps()
  s.history = Array.from({ length: 12 }, (_, i) => ({
    batch: i % 3,
    carry: 80,
    wait: 0,
    selected: 80,
    base: 130,
    lead: 30,
  }))
  step(s, 300, {})
  const snap = step(s, 330)
  const later = step(s, 365)
  assert.deepEqual(later.projections, snap.projections)
  const t = updateTrip(train, snap, 0, {}, core)
  applyGap(t, snap, 335000)
  const motion = motionTimes(t, route, core)
  assert.deepEqual(motion[1], ['B', 290, 360])
  assert.deepEqual(motion[2], ['C', 460, 470])
  step(s, 370, {})
  assert.equal(s.history.at(-1).selected, 10)
  assert.equal(s.history.at(-1).carry, 70)
})
test('absence cannot carry across a feed change, cancellation, skipped stop, fresh service or three-minute limit', () => {
  for (const row of [
    { cancelled: true },
    { times: [[2, 300, 310, 30, true]] },
    { seq: 3 },
    { at: 200 },
    { stopped: false },
    { at: 305 },
  ]) {
    const s = newGaps()
    step(s, 300, row)
    assert.deepEqual(step(s, 330).projections, {})
  }
  const s = newGaps()
  step(s, 185, {})
  assert.deepEqual(step(s, 210).projections, {})
  step(s, 300, {})
  assert.deepEqual(step(s, 330, null, 'b').projections, {})
  step(s, 360, {})
  const snap = step(s, 390)
  const t = updateTrip(train, snap, 0, {}, core)
  applyGap(t, snap, 540001)
  assert.equal(t.tramCarry, undefined)
  assert.deepEqual(step(s, 541).projections, {})
  step(s, 570, {})
  assert.equal(s.history.length, 0)
  assert.equal(s.expired, 1)
})
