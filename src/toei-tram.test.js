import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { motionTimes, scoreToei, updateTrip, reportToei } from './toei.js'
import { newTram, observeTram, enableTram, scoreTram } from './toei-tram.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const route = () => ({ len: 400 })
const key = '20261227/T·x'
const t = {
  day: '20261227',
  id: 'T·x',
  number: 6,
  calls: [
    ['A', 100, 100, 1],
    ['B', 200, 200, 2],
    ['C', 320, 320, 3],
  ],
}
const row = {
  seq: 2,
  at: 205,
  stopped: true,
  times: [
    [1, 100, 100, 30],
    [2, 200, 200, 30],
    [3, 205, 205, 60],
  ],
}
const snap = { at: 205, received: 210, trips: { [key]: row } }
test('tram spans bridge missing reports once, respecting direction and vehicle clock', () => {
  const m = newTram()
  const r = {
    ...row,
    seq: 3,
    at: 320,
    times: [
      [1, 100, 100, 30],
      [2, 200, 200, 30, true],
      [3, 320, 320, 30],
    ],
  }
  for (const at of [319, 320, 321])
    observeTram(m, t, key, r, new Map(r.times.map((e) => [e[0], e])), { at })
  assert.deepEqual(m.spans, { 'A-C': [220] })
})
test('expired tram times use only previously qualified estimates and replay the frozen map', () => {
  const tramModel = newTram()
  tramModel.spans = { 'A-C': [160, 170], 'B-C': [60, 60] }
  const audit = { tramModel, at: 0, pending: {}, bias: {}, history: [] }
  const map = (s) => updateTrip(t, s, 0, audit, core)
  const old = map(snap)
  assert.equal(old.tramTimes, undefined)
  assert.equal(old.tramTrial[3], 65)
  for (let i = 0; i < 30; i++) scoreTram(tramModel, { base: 320, trial: 270, active: false }, 270)
  assert.ok(enableTram(tramModel))
  const updated = map(snap)
  assert.deepEqual(updated.calls, old.calls)
  const motion = motionTimes(updated, route, core)
  assert.equal(motion[2][1], 270)
  const replay = updateTrip(
    t,
    { ...snap, trips: { [key]: { ...row, tramTimes: updated.tramTimes } } },
    0,
    {},
    core,
  )
  assert.deepEqual(motionTimes(replay, route, core), motion)
  assert.equal(map({ ...snap, received: 270 }).tramTrial, undefined)
  assert.equal(
    map({ ...snap, trips: { [key]: { ...row, times: [...row.times, [3, 260, 260, 60]] } } }).tramTrial,
    undefined,
  )
  scoreToei(audit, [updated], snap, 0, core, 210, route)
  const next = { at: 275, trips: { [key]: { ...row, seq: 3, at: 275, times: [[3, 270, 275, 30]] } } }
  scoreToei(audit, [map(next)], next, 0, core, 275, route)
  const stats = reportToei(audit)
  assert.equal(stats.spans.n, 1)
  assert.equal(stats.spans.trial.mae, 0)
  assert.equal(stats.n, 0)
})
test('lower mean loss cannot override fewer hits within 15 seconds', () => {
  const m = newTram()
  for (let i = 0; i < 30; i++) scoreTram(m, { base: i % 2 ? 100 : 300, trial: 130 }, 100)
  assert.equal(enableTram(m), false)
})
