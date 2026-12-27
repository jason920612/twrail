import { learnTrafficScale, scaledTraffic } from './tra-traffic.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { prefer, recordMethods, serviceBand } from './tra-method.js'
import { lockMethods, methodSummary } from '../scripts/tra-points.mjs'

const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
test('TRA point selection requires enough prior batches, improvement under both conventions and no extra misses', () => {
  const key = serviceBand({ kind: '區間快' }, 6)
  assert.notEqual(key, serviceBand({ kind: '自強' }, 6))
  assert.notEqual(key, serviceBand({ kind: '區間' }, 4))
  for (let delta = -15000; delta <= 15000; delta += 15) {
    for (const [lo, hi] of [
      [30, 30],
      [30, 60],
      [0, 60],
    ])
      assert.equal(core.minuteLoss(delta, lo, hi), Math.max(0, -lo - delta, delta - hi))
  }
  const losses = {}
  const rows = Array.from({ length: 25 }, () => ({ key, carry: 90, filter: 20, original: 90, chosen: 90 }))
  recordMethods(losses, rows, core)
  const bin = recordMethods(losses, rows, core)[key]
  assert.equal(prefer(bin), undefined)
  recordMethods(losses, rows, core)
  assert.equal(prefer(bin), 'filter')
  assert.equal(losses.methods.changed, 0)
  assert.equal(prefer({ ...bin, filter: { ...bin.filter, miss: bin.carry.miss + 1 } }), undefined)
  assert.equal(prefer({ ...bin, filter: { ...bin.filter, round: bin.carry.round + 1 } }), undefined)
  assert.equal(prefer({ ...bin, filter: { ...bin.filter, truncate: bin.carry.truncate + 1 } }), undefined)
})
test('Live comparison freezes both stop forecasts before the later minute arrives, survives restart and expires unmatched stops', () => {
  const day = '20261227',
    now = Date.parse('2026-12-27T08:00:00+08:00')
  const t = {
    id: '7',
    kind: '自強',
    calls: [
      ['A', 28400, 28500],
      ['B', 29100, 29160],
      ['C', 30000, 30000],
    ],
  }
  const state = {
    method: 'filter',
    defaultMethod: 'carry',
    methodSamples: 100,
    at: now,
    index: 0,
    minute: 5,
    center: 280,
    low: 270,
    high: 350,
    sigma: 12,
  }
  const first = { at: now, trains: { 7: state } },
    audit = {}
  assert.ok(lockMethods(audit, day, [t], first, { at: now, rows: [] }, now, core))
  assert.equal(methodSummary(audit).pending, 2)
  const restored = JSON.parse(JSON.stringify(audit))
  const frozen = restored.pending[day + '|7|B']
  assert.equal(frozen.original, 300)
  assert.ok(frozen.chosen < frozen.original)
  const at = now + 550000
  const snap = { at, rows: [{ id: '7', station: 'B', delay: 3 }] },
    next = { at, trains: {} }
  assert.ok(lockMethods(restored, day, [t], next, snap, at, core))
  assert.equal(lockMethods(restored, day, [t], next, snap, at, core), false)
  assert.equal(methodSummary(restored).n, 1)
  assert.equal(methodSummary(restored).chosen, Math.max(0, frozen.chosen - 240))
  const late = now + 5500000
  lockMethods(restored, day, [t], { at: late, trains: {} }, { at: late, rows: [] }, late, core)
  assert.equal(methodSummary(restored).expired, 1)
})

test('TRA isolates traffic response by group and reverses it when later batches disagree', () => {
  const key = 'local-late'
  const losses = {}
  const batch = (delta, used) => Array.from({ length: 10 }, () => ({ key, delta, extra: 60, used }))
  for (let i = 0; i < 2; i++) assert.equal(learnTrafficScale(losses, batch(-120, 60), core)[key].factor, 1)
  assert.equal(learnTrafficScale(losses, batch(-120, 60), core)[key].factor, 2)
  assert.equal(losses.scales.changed, 0)
  learnTrafficScale(losses, batch(-120, 120), core)
  assert.equal(losses.scales.changed, 10)
  assert.equal(losses.scales.chosen.gap, 0)
  assert.equal(losses.scales.original.gap, 300)
  const groups = learnTrafficScale(
    losses,
    [...batch(0, 120), ...batch(0, 120), ...batch(0, 120), ...batch(0, 120)],
    core,
  )
  assert.notEqual(groups[key].factor, 2)
  assert.equal(scaledTraffic(200, 2), 300)
  assert.equal(scaledTraffic(15, 0.5), 8)
})

test('TRA freezes the traffic-only comparison separately from changes to the underlying delay method', () => {
  const now = Date.parse('2026-12-27T08:00:00+08:00')
  const trains = [
    {
      id: '7',
      kind: '區間',
      calls: [
        ['A', 28400, 28500],
        ['B', 29100, 29160],
      ],
    },
  ]
  const state = {
    method: 'carry',
    minute: 5,
    index: 0,
    at: now,
    center: 300,
    low: 270,
    high: 360,
    sigma: 12,
    useTraffic: true,
    trafficFactor: 2,
    traffic: { seconds: { B: 60 }, extra: 60, until: -1 },
  }
  const filter = { at: now, trains: { 7: state } },
    audit = {}
  lockMethods(audit, '20261227', trains, filter, { at: now, rows: [] }, now, core, true)
  const p = audit.pending['20261227|7|B']
  assert.equal(p.original, 360)
  assert.equal(p.chosen, 420)
  const at = now + 780000
  const restored = structuredClone(audit)
  lockMethods(
    restored,
    '20261227',
    trains,
    { at, trains: {} },
    { at, rows: [{ id: '7', station: 'B', delay: 7 }] },
    at,
    core,
    true,
  )
  assert.equal(methodSummary(restored).original, 30)
  assert.equal(methodSummary(restored).chosen, 0)
})
