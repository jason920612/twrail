import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { motionTimes, scoreToei, updateTrip, reportToei } from './toei.js'
import { newPaths } from './toei-path.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const route = () => ({ len: 400 })
const t = {
  id: 'T·x',
  day: '20261227',
  number: 2,
  calls: [
    ['A', 100, 110, 1],
    ['B', 240, 250, 2],
    ['C', 360, 370, 3],
  ],
}
const key = '20261227/T·x'
const snap = {
  at: 120,
  received: 125,
  trips: {
    [key]: {
      at: 115,
      seq: 1,
      stopped: true,
      times: [
        [1, 100, 110, 30, false],
        [2, 240, 250, 60, false],
        [3, 360, 370, 60, false],
      ],
    },
  },
}
function model() {
  const pathModel = newPaths()
  pathModel.paths['2/A/B'] = [115, 120, 125]
  pathModel.paths['2/A/C'] = [150, 160, 170]
  pathModel.lines[2] = { n: 30, base: 600, trial: 300, baseHits: 15, trialHits: 20 }
  return { at: 0, bias: {}, pending: {}, history: [], pathModel }
}
test('Tokyo uses the full stop pattern and only enables corrections after prior line-level improvement', () => {
  const a = model()
  const run = () => motionTimes(updateTrip(t, snap, 0, a, core), route, core)
  assert.equal(run()[1][1], 220)
  assert.equal(run()[2][1], 360)
  a.pathModel.lines[2].n = 29
  assert.equal(run()[1][1], 240)
  a.pathModel.lines[2].n = 30
  a.pathModel.lines[2].trialHits = 14
  assert.equal(run()[1][1], 240)
  a.pathModel.lines[2].trialHits = 17
  a.pathModel.paths['2/A/B'].pop()
  assert.equal(run()[1][1], 240)
})
test('Later Tokyo reports score the immutable pair after restart without revising passenger times', () => {
  const a = model()
  const trip = updateTrip(t, snap, 0, a, core)
  assert.equal(trip.calls[1][1], 240)
  scoreToei(a, [trip], snap, 0, core, 125, route)
  const restored = structuredClone(a)
  const next = structuredClone(snap)
  next.at = next.received = 235
  const row = next.trips[key]
  row.at = 230
  row.seq = 2
  row.times[1] = [2, 221, 250, 30, false]
  const after = updateTrip(t, next, 0, restored, core)
  scoreToei(restored, [after], next, 0, core, 235, route)
  scoreToei(restored, [after], next, 0, core, 235, route)
  const result = reportToei(restored).paths
  assert.equal(result.n, 1)
  assert.equal(result.base.mae, 19)
  assert.equal(result.trial.mae, 1)
  assert.deepEqual(restored.pathModel.paths['2/A/B'], [115, 120, 125, 121])
  const replay = structuredClone(snap)
  replay.trips[key].pathOffsets = trip.offsets
  assert.deepEqual(
    motionTimes(updateTrip(t, replay, 0, null, core), route, core),
    motionTimes(trip, route, core),
  )
})
test('A fresh stopped vehicle can lead the trip feed, without violating minimum motion time', () => {
  const s = structuredClone(snap)
  const row = s.trips[key]
  row.at = 121
  row.seq = 2
  row.times[0][2] = 200
  const trip = updateTrip(t, s, 0, null, core)
  const times = motionTimes(trip, route, core)
  assert.equal(trip.calls[1][1], 200)
  assert.equal(times[1][1], 121)
  assert.ok(times[1][1] - times[0][2] >= core.runFloor(400, 260))
  s.received = 120
  assert.equal(updateTrip(t, s, 0, null, core).stoppedSecond, undefined)
})
