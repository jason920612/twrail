import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assess, record, allowed } from './risk.js'
import { fresh, observe, predictNext } from './model.js'
import { geometry, plans, locate, propagate } from './engine.js'
import { world, step, positions, addTrip, addTrack } from './sandbox.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const net = JSON.parse(readFileSync('public/network.json'))
const route = geometry(net)
test('TDX only for elevated drift, active services and remaining budget', () => {
  const at = 100000000,
    model = fresh(),
    state = { at, delays: { 1: 0, 2: 4 } }
  const low = assess(state, at + 600000, model, core)
  const high = assess({ ...state, rapid: 0.9 }, at + 900000, model, core)
  assert.equal(low.due, false)
  assert.equal(high.due, true)
  const sample = { ...high, active: 10, used: 1 }
  assert.equal(allowed(sample, {}, at), true)
  assert.equal(allowed({ ...sample, active: 0 }, {}, at), false)
  assert.equal(allowed({ ...sample, used: 48 }, {}, at), false)
  assert.equal(allowed(sample, { next: at + 1 }, at), false)
  const updated = record(
    state,
    {
      at: at + 900000,
      rows: [
        { id: 1, delay: 5 },
        { id: 2, delay: 3 },
      ],
    },
    high,
  )
  assert.equal(updated.rapid, 0.5)
  assert.equal(updated.bins[high.key].n, 2)
  assert.equal(record(updated, { at, rows: [{ id: 1, delay: 0 }] }, high), updated)
})
test('online update waits for a distinct observation before replacing the model', () => {
  const model = fresh()
  for (const [i, t] of [100, 160, 180].entries()) {
    const row = { id: String(i), kind: '普通' }
    observe(model, [{ ...row, station: 'a' }], 1000, core)
    observe(model, [{ ...row, station: 'b' }], 1000 + t * 1000, core)
    if (i < 2) assert.equal(model.version, 1)
  }
  assert.equal(model.version, 2)
  assert.equal(model.tests, 2)
})
test('station paths, bounded position and timed transfer', () => {
  const a = {
    id: '1',
    kind: '區間',
    calls: [
      ['1000', 0, 5],
      ['1010', 200, 230],
    ],
  }
  const b = {
    id: '2',
    kind: '區間',
    calls: [
      ['1010', 300, 400],
      ['1020', 600, 625],
    ],
  }
  assert.ok(route('1000', '1010').points.length > 3)
  assert.ok(route('0402', '0416').points.length > 3)
  assert.equal(plans([a, b], '1000', '1020', 0, route, core, 300).length, 0)
  assert.equal(plans([a, b], '1000', '1020', 0, route, core, 120)[0].legs.length, 2)
  const v = locate(a, 103, route, core)
  assert.ok(Math.abs(v.d / v.path.len - 0.5) < 0.02)
  assert.throws(() => core.progress(2, 0))
})
test('sandbox keeps its own track, budget, signals and observations', () => {
  const model = fresh(),
    w = world('test', net, [], 0, false, '自由創造', model)
  const id = addTrack(w, '1000', [121.519, 25.05], '試驗站', '地面')
  assert.ok(!net.stops[id])
  const r = geometry(w.net),
    t = addTrip(w, ['1000', id], 0, r)
  w.red.push('1000')
  for (let i = 0; i < 50; i++) step(w, r, core)
  assert.equal(positions(w, r, core)[0].d, 0)
  w.red = []
  for (let i = 0; i < 200; i++) step(w, r, core)
  assert.equal(w.cars[t.id].done, true)
  assert.ok(w.count > 0)
  assert.deepEqual(model, fresh())
})

test('a reported train takes precedence over predicted headway delays', () => {
  const original = [
    {
      id: 'A',
      calls: [
        ['x', 10, 20],
        ['y', 100, 115],
      ],
    },
    {
      id: 'B',
      calls: [
        ['x', 130, 140],
        ['y', 220, 235],
      ],
    },
  ]
  const trains = structuredClone(original)
  trains[0].calls[1] = ['y', 240, 255]
  const live = structuredClone(trains)
  live[1].observed = 'x'
  assert.equal(propagate(trains, original, core)[1].calls[1][1], 315)
  assert.equal(propagate(live, original, core)[1].calls[1][1], 220)
})

test('route observation probabilities are directional and require three independent transitions', () => {
  const m = fresh(),
    train = { kind: '快速', line: 'JR 京都線', dir: 1 }
  for (let i = 0; i < 3; i++) {
    assert.equal(predictNext(m, train, '0401', ['0402']), null)
    observe(m, [{ ...train, id: String(i), station: '0401' }], 1000, core)
    observe(m, [{ ...train, id: String(i), station: '0402' }], 185000, core)
  }
  assert.deepEqual(predictNext(m, train, '0401', ['0402']), { station: '0402', confidence: 100, n: 3 })
  assert.equal(predictNext(m, { ...train, dir: -1 }, '0401', ['0402']), null)
})
