import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { geometry } from './engine.js'
import { world, step, timetable } from './sandbox.js'
import {
  newExperiment,
  forecastMinute,
  observeMinute,
  scoreStop,
  experimentStats,
} from './sandbox-minutes.js'
import { simulateMinutes } from '../scripts/sandbox-benchmark.mjs'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const net = JSON.parse(readFileSync('public/network.json'))

test('Minute-only forecasts cannot see seconds or learn from another run before its minute closes', () => {
  const obs = { key: 'A-B', minute: 100, metres: 1200, limit: 340, physics: true, planned: 2 }
  const replay = (seconds) => {
    const model = newExperiment()
    const locked = forecastMinute(model, obs, null, core)
    const prior = observeMinute(model, locked, 102, core)
    scoreStop(model, locked, 6120 + seconds, 'X', 'B', core, 6001)
    const same = forecastMinute(model, { ...obs, minute: 102 }, prior, core)
    assert.equal(same.n, 0)
    const later = forecastMinute(model, { ...obs, minute: 103 }, null, core)
    assert.equal(later.n, 1)
    return { later, same, prior, errors: model.history }
  }
  const a = replay(1),
    b = replay(59)
  assert.notDeepEqual(a.errors, b.errors)
  assert.deepEqual(a.later, b.later)
  assert.deepEqual(a.same, b.same)
  assert.deepEqual(a.prior, b.prior)
})
test('A closure after departure counts against the original forecast across a sandbox save', () => {
  let w = world('test', net, [], 0, false, '自由創造')
  let route = geometry(w.net)
  const [t] = timetable(w, ['0900', '0910'], 1, route, 1, 5, 6)
  for (let i = 0; i < 30; i++) step(w, route, core)
  const forecast = w.cars[t.id].frozen.expected
  w.closed.push('0910')
  for (let i = 0; i < 180; i++) step(w, route, core)
  w = structuredClone(w)
  route = geometry(w.net)
  w.closed = []
  for (let i = 0; i < 600 && !w.cars[t.id].done; i++) step(w, route, core)
  const result = experimentStats(w.experiment)
  assert.equal(result.n, 1)
  assert.equal(result.candidate.hits, 0)
  assert.equal(result.last.expected, forecast)
  assert.equal(result.last.actual, w.now)
  assert.ok(result.last.error > 100)
  assert.equal(w.experiment.issued, w.experiment.scored)
})
test('Synthetic Taiwan, Kansai and Tokyo timetables cover every stop and keep a separate experiment per world', () => {
  const results = simulateMinutes(net, core)
  assert.equal(Object.keys(results).length, 3)
  for (const x of Object.values(results)) {
    assert.equal(x.n, 72)
    assert.equal(x.n, x.stops)
    assert.equal(x.learned, 66)
    assert.ok(+x.candidate.mae < +x.baseline.mae)
    assert.ok(x.candidate.hits > x.baseline.hits)
    assert.ok(x.candidate.hits < x.n)
  }
})
