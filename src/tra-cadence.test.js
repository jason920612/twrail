import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildTrips, plans } from './engine.js'
import { observe, fresh } from './model.js'
import { assess, record } from './risk.js'
import { blankFilter, updateFilter } from './quantized.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const t = {
  id: '1',
  kind: '區間',
  calls: [
    ['A', 28800, 28800],
    ['B', 29010, 29040],
    ['C', 29340, 29340],
  ],
}
const path = () => ({ len: 1000 })
test('TRA schedule and network risk ignore download spacing even with legacy sections', () => {
  const model = fresh()
  model.sections['TRA:A-B'] = { value: 1620, n: 8, errors: [100, 300, 400] }
  const risk = { at: 1000, delays: { 1: 5 } }
  assert.deepEqual(assess(risk, 601000, model, core), assess(risk, 601000, fresh(), core))
  for (const delay of [0, 5]) {
    const [train] = buildTrips(
      { model, trains: [t], snap: { rows: [{ id: '1', station: 'A', delay }] } },
      false,
      {},
      path,
      core,
    )
    assert.deepEqual(
      train.calls,
      t.calls.map(([s, a, d]) => [s, a + 60 * delay, d + 60 * delay]),
    )
    assert.equal(plans([train], 'A', 'C', 28800, path, core)[0].arrival, 29340 + 60 * delay)
  }
})
test('TRA observations do not overwrite a JR train with the same number', () => {
  const m = fresh()
  const sample = (kind, station, ms) => observe(m, [{ id: '1', kind, station }], ms, core)
  sample('普通', 'A', 1000)
  sample('TRA', 'X', 2000)
  sample('普通', 'B', 61000)
  sample('TRA', 'Y', 302000)
  assert.equal(m.sections['普通:A-B'].value, 60)
  assert.equal(m.sections['TRA:X-Y'].value, 300)
})
test('Unconfirmed upstream reports after the delayed terminus stay out of disruption counts', () => {
  const f = blankFilter()
  const row = { id: '1', station: 'B', delay: 10 }
  const snapshot = (at) => ({ at, rows: [row, { id: '2', station: 'B', delay: 0 }] })
  const atEnd = snapshot(1140000)
  updateFilter(f, [t], atEnd, core)
  assert.deepEqual(f.latest.unconfirmed, [])
  const after = snapshot(1141000)
  updateFilter(f, [t], after, core)
  assert.deepEqual(f.latest.unconfirmed, [{ id: '1', station: 'B', end: 29940, minute: 10 }])
  const decision = { key: 'interval15-20-normal', age: 18 }
  const next = record({}, after, decision, f.latest)
  assert.deepEqual(next.delays, { 2: 0 })
  assert.deepEqual(record({}, after, decision, { ...f.latest, at: atEnd.at }).delays, { 1: 10, 2: 0 })
  updateFilter(f, [t], { at: 1142000, rows: [{ ...row, station: 'C' }] }, core)
  assert.deepEqual(f.latest.unconfirmed, [])
})
