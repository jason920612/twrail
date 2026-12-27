import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { newAudit, lockPredictions, evaluate, liveAudit } from './precision.js'
import { rideTarget, compareStop } from './ride-check.js'
import { lockedMinutes, shadowFor } from '../scripts/tra-locked.mjs'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const day = '20261227'
const midnight = Date.parse('2026-12-27T00:00:00+08:00')
const at = (s) => midnight + s * 1000
const trip = (id, start = 0) => ({
  id,
  kind: '區間',
  calls: [
    ['A', start, start],
    ['B', start + 120, start + 135],
    ['C', start + 220, start + 240],
  ],
})
const row = (id) => ({ id, station: 'B', delay: 1 })
test('Previously reported stops cannot be locked again as future arrivals', () => {
  const a = newAudit()
  const t = trip('1')
  lockPredictions(
    a,
    [
      { ...t, quantized: { anchor: { index: 1 } } },
      { ...trip('2'), observed: 'B' },
    ],
    midnight,
    midnight,
    day,
  )
  assert.deepEqual(Object.keys(a.pending), [day + '|1|C', day + '|2|C'])
})
test('Separate minute evidence keeps the original point and independent arrival available', () => {
  const a = newAudit(),
    t = trip('1')
  const shadow = shadowFor([t], { shifts: { normal: 15 } })
  lockPredictions(a, [t], midnight, midnight, day, shadow)
  const snaps = [
    { at: at(180), rows: [row('1')] },
    { at: at(200), rows: [row('1')] },
  ]
  const original = structuredClone(a)
  const s = lockedMinutes(a, day, [t], snaps, core)
  assert.equal(s.n, 1)
  assert.equal(s.frozen.miss, 1)
  assert.equal(s.forward.trial.miss, 0)
  assert.equal(s.forward.n, 1)
  assert.equal(s.trial.miss, 1)
  assert.deepEqual(a, original)
  evaluate(
    a,
    [
      {
        day,
        train: '1',
        station: 'B',
        actualMs: at(122),
        type: 'arrival',
        precisionMs: 500,
        source: 'fixture',
      },
    ],
    at(201),
    core,
  )
  assert.equal(a.history[0].error, 2000)
  assert.deepEqual(lockedMinutes(a, day, [t], snaps, core), s)
})
test('Reject prior station reports, conflicts, ambiguous stations and implausible labels but retain short outcomes', () => {
  const a = newAudit(),
    ts = ['1', '2', '3', '4', '5'].map((id) => trip(id))
  ts[2].calls.push(['B', 280, 290])
  lockPredictions(a, ts, at(60), midnight, day)
  const snaps = [
    { at: at(51), rows: [row('1')] },
    {
      at: at(180),
      rows: [
        row('1'),
        row('2'),
        { ...row('2'), delay: 2 },
        row('3'),
        { ...row('4'), delay: 0 },
        { ...row('5'), delay: 6 },
      ],
    },
  ]
  const result = lockedMinutes(a, day, ts, snaps, core)
  assert.equal(result.n, 1)
  assert.equal(result.short, 1)
})
test('Late estimates remain scored even if the earliest compatible time is close to issue', () => {
  const a = newAudit(),
    t = trip('1')
  const forecast = trip('1', 120)
  const snaps = [{ at: at(121), rows: [{ ...row('1'), delay: 0 }] }]
  lockPredictions(a, [forecast], at(89), midnight, day)
  assert.equal(lockedMinutes(a, day, [t], snaps, core).frozen.late, 1)
  const simultaneous = newAudit()
  lockPredictions(simultaneous, [forecast], at(90), midnight, day)
  assert.equal(lockedMinutes(simultaneous, day, [t], snaps, core).n, 0)
})
test('Training waits for receipt, freezes each decision and never sees its own batch', () => {
  const a = newAudit(),
    trips = [],
    snaps = []
  for (const [i, start] of [0, 300, 600, 800, 820].entries()) {
    const ts = Array.from({ length: i < 3 ? 20 : 1 }, (_, k) => trip(i + '-' + k, start))
    trips.push(...ts)
    lockPredictions(a, ts, at(start), midnight, day)
    snaps.push({ at: at(start + 180), received: at(start + 210), rows: ts.map((t) => row(t.id)) })
  }
  const s = lockedMinutes(a, day, trips, snaps, core)
  assert.equal(s.n, 62)
  assert.equal(s.changed, 1)
  assert.equal(s.trial.miss, 61)
  assert.equal(s.shifts.normal, 30)
  assert.equal(s.bounded.changed, 1)
  assert.equal(s.bounded.trial.miss, 61)
})
test('Codelang offset never increases late distance to either nonnegative minute convention', () => {
  for (const p of [-20000, -1, ...Array.from({ length: 91 }, (_, i) => i), 20000]) {
    for (let step = 0; step <= 30; step++) {
      const shift = core.boundedOffset(p, step)
      assert.equal(shift, Math.max(0, Math.min(step, 30 - p)))
      for (const right of [30, 60])
        for (const m of [0, 1, 2, 240]) {
          const upper = m * 60 + right
          assert.equal(Math.max(0, p + shift - upper), Math.max(0, p - upper))
        }
    }
  }
})
test('Minute, device and independent evidence use the same frozen offset without changing the published forecast', () => {
  const audit = newAudit(),
    schedule = trip('1'),
    t = trip('1', 10)
  const shadow = shadowFor([schedule], { shifts: { normal: 15 }, boundedStep: 30 }, core)
  lockPredictions(audit, [t], midnight, midnight, day, shadow)
  const id = day + '|1|B'
  assert.equal(audit.pending[id].traBound, 20)
  const later = shadowFor([schedule], { shifts: { normal: 0 }, boundedStep: 0 }, core)
  lockPredictions(audit, [t], at(1), midnight, day, later)
  const view = liveAudit(audit, at(2), day)
  const target = rideTarget({ t, i: 0 }, view, { B: { p: [121, 24] } }, at(2))
  assert.equal(target.expected, at(130))
  assert.equal(target.bounded, 20)
  const stop = compareStop(target, { left: at(129), right: at(130) }, core)
  assert.equal(stop.verdict, 'inside')
  assert.equal(stop.bounded.verdict, 'outside')
  const snaps = [{ at: at(180), rows: [row('1')] }]
  const f = lockedMinutes(audit, day, [schedule], snaps, core).bounded.forward
  assert.equal(f.n, 1)
  assert.equal(f.frozen.miss, 1)
  assert.equal(f.trial.miss, 0)
  assert.equal(view.paired.n, 0)
  evaluate(
    audit,
    [
      {
        type: 'arrival',
        day,
        train: '1',
        station: 'B',
        actualMs: at(130),
        precisionMs: 500,
        source: 'fixture',
      },
    ],
    at(180),
    core,
  )
  const actual = liveAudit(audit, at(180), day)
  assert.equal(actual.hits, 1)
  assert.equal(actual.paired.base, 1)
  assert.equal(actual.paired.trial, 0)
  assert.equal(actual.paired.trialLate, 1)
  assert.equal(actual.paired.trialError, 20000)
  assert.deepEqual(lockedMinutes(audit, day, [schedule], snaps, core).bounded.forward, f)
})
