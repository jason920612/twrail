import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildTrips } from './engine.js'
import { plans, passedStop } from './planner.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const route = () => ({ len: 1000 })
const train = (id, dep, early) => ({
  id,
  kind: '區間',
  calls: [
    ['A', dep - 15, dep],
    ['B', dep + 120, dep + 120],
  ],
  departureMargins: [early, 0],
})

test('First boarding compares departure uncertainty with time left and never adds a same-platform walk', () => {
  const runs = [train('early', 110, 30), train('safe', 145, 45)]
  const search = (now, robust) => plans(runs, 'A', 'B', now, route, core, 300, robust)
  const fast = search(100, false)[0]
  assert.equal(fast.legs[0].id, 'early')
  assert.equal(fast.legs[0].connection, null)
  assert.deepEqual(fast.legs[0].boarding, { slack: 10, reserve: 30, margin: -20 })
  const safe = search(100, true)[0]
  assert.equal(safe.legs[0].id, 'safe')
  assert.equal(safe.deficit, 0)
  assert.equal(search(100.1, true)[0].deficit, 1)
  assert.equal(search(146, true).length, 0)
  const other = () => ({ len: 1000 })
  other.transfers = new Map([['A', ['X']]])
  const cross = plans(runs, 'X', 'B', 0, other, core, 120, true)[0]
  assert.equal(cross.legs[0].boarding, null)
  assert.deepEqual(cross.legs[0].connection, { slack: 25, reserve: 45, margin: -20 })
})
test('TRA position excludes prior stops even when delayed departure estimates are still in the future', () => {
  const t = {
    id: 'T',
    kind: '區間',
    calls: [
      ['A', 100, 120],
      ['B', 300, 320],
      ['C', 500, 520],
      ['D', 720, 740],
    ],
  }
  for (const [station, offset, first] of [
    ['B', 0, 1],
    ['pass', 60, 2],
  ]) {
    const state = {
      at: 100,
      index: 1,
      station,
      offset,
      center: 300,
      minute: 5,
      method: 'carry',
      sigma: 12,
      low: 270,
      high: 360,
    }
    const [trip] = buildTrips({ when: 100, trains: [t], delayState: { T: state } }, false, {}, route, core)
    for (let i = 0; i < 3; i++) {
      const call = trip.calls[i]
      assert.equal(passedStop(trip, call), i < first)
      assert.equal(plans([trip], call[0], 'D', 350, route, core).length, i < first ? 0 : 1)
    }
  }
})
