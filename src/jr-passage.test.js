import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { passageEnd, forecastPassage, learnPassage, newPassages } from './jr-passage.js'
import { newWindows, updateWindows, windowStats } from './jr-window.js'
import { buildTrips } from './engine.js'
import { boardingDeadline } from './planner.js'
import { fresh } from './model.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const start = Date.parse('2026-12-27T10:00:00+09:00')
const route = () => ({ len: 1000 })
const train = { id: 'R', line: 'L', dir: 1, kind: '普通', dest: 'C', a: 'A', b: 'B' }
const pending = () => ({
  ...train,
  from: 'A',
  to: 'B',
  at: start + 10000,
  last: start + 60000,
  issued: start + 11000,
  expected: start + 65000,
  clock: { line: 'L', id: '普通|A|B', start },
  window: { applied: true, from: 'A', to: 'B', clockStart: start, expected: start + 65000 },
  recheck: { at: start + 60000, issued: start + 61000, base: start + 65000, expected: start + 65000 },
})
const next = { ...train, a: 'B', b: 'C', stateSince: start + 110000, at: start + 120000 }
const trip = {
  id: 'R',
  calls: [
    ['B', 36090, 36120],
    ['C', 36180, 36210],
  ],
}
test('Only a continuous next section provides an upper bound and it cannot count as a stop', () => {
  const p = pending()
  assert.equal(passageEnd(p, next, trip), next.stateSince)
  for (const extra of [
    { line: 'other' },
    { a: 'A' },
    { b: 'A' },
    { b: 'D' },
    { stateSince: null },
    { stateSince: p.last },
    { stateSince: next.at + 1 },
    { station: 'B' },
  ])
    assert.equal(passageEnd(p, { ...next, ...extra }, trip), undefined)
  for (const change of [{}, { dest: 'D' }, { dir: -1 }, { at: start + 151000 }]) {
    const s = newWindows()
    s.at = p.last
    s.pending.R = structuredClone(p)
    const row = { ...next, ...change }
    const snap = { at: row.at, rows: [row] }
    updateWindows(s, snap, [trip], route, core, row.at + 1000)
    updateWindows(s, snap, [trip], route, core, row.at + 1000)
    const stats = windowStats(s)
    assert.equal(stats.clock, null)
    assert.equal(stats.rechecks.unmatched, 1)
    assert.equal(stats.passages?.n ?? 0, Object.keys(change).length ? 0 : 1)
  }
})
test('Prior windows limit the live adjustment without extending the earlier boarding cutoff', () => {
  assert.equal(core.passageExtension(5000, 500000, 700000), 120000)
  assert.equal(core.passageExtension(5000, 90000, 30000), 25000)
  assert.equal(core.passageExtension(5000, 90000, 4900), 0)
  const state = { passages: newPassages() }
  for (const left of [90000, 105000, 120000]) {
    const p = pending()
    p.last = start + left
    learnPassage(state, p, start + left + 10000, core)
  }
  const attempt = (dir = 1) => {
    const p = pending()
    p.dir = dir
    p.last = start + 10000
    forecastPassage(state, p, core)
    return p
  }
  state.passages.pairs = Array.from({ length: 19 }, () => [25000, 0])
  assert.equal(attempt().recheck.revised, undefined)
  state.passages.pairs.push([25000, 0])
  assert.equal(attempt(-1).recheck.revised, undefined)
  const p = attempt()
  assert.equal(p.recheck.revised, start + 100000)
  assert.equal(p.window.expected, start + 65000)
  const row = { ...train, window: p.window, at: start + 60000, stateSince: start }
  const net = {
    lines: { L: ['A', 'B', 'C'] },
    stops: { A: { name: 'A' }, B: { name: 'B' }, C: { name: 'C' } },
  }
  const [t] = buildTrips({ snap: { at: row.at, rows: [row] }, model: fresh() }, true, net, route, core)
  assert.equal(t.calls[1][1], 36100)
  assert.equal(t.approachShift, 35)
  assert.equal(boardingDeadline(t, 1), 36095)
  state.passages.pairs = Array.from({ length: 20 }, () => [0, 5000])
  assert.equal(attempt().recheck.revised, undefined)
})
