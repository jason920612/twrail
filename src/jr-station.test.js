import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildTrips, locate, plans, localTime } from './engine.js'
import { fresh } from './model.js'
import { newStationSpans, updateStationSpans, stationStats } from './jr-station.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync('public/rail.wasm'))).exports
const net = {
  lines: { L: ['A', 'B', 'C'] },
  stops: { A: { name: 'A' }, B: { name: 'B' }, C: { name: 'C' } },
}
const route = () => ({
  len: 1000,
  points: [
    [135, 35],
    [135.01, 35],
  ],
  arc: [0, 1000],
})
const start = Date.parse('2026-12-27T10:00:00+09:00')
const train = { id: 'x', kind: '普通', line: 'L', dir: 1, dest: 'C' }
function processBatch(s, rows) {
  const snap = { at: rows[0].at, rows }
  const build = () => buildTrips({ snap, model: fresh() }, true, net, route, core)
  updateStationSpans(s, snap, new Map(build().map((t) => [t.id, t])), route, core, snap.at + 1000)
  return build()
}
const station = (at, id = 'x') => ({
  ...train,
  id,
  station: 'A',
  a: 'A',
  b: '####',
  at,
  stateSince: at - 10000,
})
const end = (at) => ({
  ...train,
  station: 'B',
  a: 'B',
  b: '####',
  at: at + 160000,
  stateSince: at + 150000,
})
function travel(s, at) {
  processBatch(s, [station(at)])
  processBatch(s, [{ ...train, a: 'A', b: 'B', at: at + 80000, stateSince: at + 70000 }])
  return processBatch(s, [end(at)])
}
test('JR station estimates freeze before batch learning and never extend boarding time', () => {
  const s = newStationSpans()
  for (let i = 0; i < 2; i++) travel(s, start + i * 300000)
  const prev = start + 600000
  processBatch(s, [station(prev)])
  processBatch(s, [{ ...train, a: 'A', b: 'B', at: prev + 80000, stateSince: prev + 70000 }])
  const [, sameBatch] = processBatch(s, [end(prev), station(prev + 160000, 'new')])
  assert.equal(sameBatch.stationSpan, undefined)
  const at = prev + 300000,
    now = localTime(at, true)
  const [t] = processBatch(s, [station(at)])
  assert.equal(t.stationSpan.samples, 3)
  assert.equal(t.stationSpan.movingAt, at + 70000)
  assert.equal(t.calls[0][2], now + 15)
  assert.equal(t.calls[1][1], now + 150)
  assert.equal(locate(t, now + 50, route, core).speed, 0)
  assert.ok(locate(t, now + 100, route, core).speed > 0)
  assert.equal(plans([t], 'A', 'B', now, route, core)[0].arrival, now + 150)
  assert.equal(plans([t], 'B', 'C', t.calls[1][2] - t.stationShift + 1, route, core).length, 0)
  const repeated = processBatch(s, [{ ...station(at), at: at + 60000 }])[0]
  assert.equal(repeated.stationSpan.expected, t.stationSpan.expected)
  processBatch(s, [{ ...train, a: 'A', b: 'B', at: at + 100000, stateSince: at + 70000 }])
  processBatch(s, [end(at)])
  assert.equal(stationStats(s).used.selected.mae, 0)
  assert.equal(stationStats(s).all.n, 4)
})
test('JR station comparisons reject revised, stale, ambiguous and mismatched observations', () => {
  for (const change of [
    { line: 'other' },
    { dir: -1 },
    { kind: '快速' },
    { dest: 'B' },
    { stateSince: start + 60000 },
    { stateSince: start + 161000 },
    { at: start + 190000 },
  ]) {
    const s = newStationSpans()
    processBatch(s, [station(start)])
    processBatch(s, [{ ...train, a: 'A', b: 'B', at: start + 80000, stateSince: start + 70000 }])
    processBatch(s, [{ ...end(start), ...change }])
    assert.equal(s.history.length, 0)
  }
})
test('Codelang requires stable observations before correcting a long wait', () => {
  assert.equal(core.stationEvidence(2, 0, 60), 0)
  assert.equal(core.stationEvidence(3, 20000, 240), 1)
  assert.equal(core.stationEvidence(4, 0, 241), 0)
  assert.equal(core.stationEvidence(5, 60000, 600), 1)
  assert.equal(core.stationEvidence(5, 60001, 600), 0)
  assert.equal(core.stationEvidence(31, 0, 601), 0)
})
