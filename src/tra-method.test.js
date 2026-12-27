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
