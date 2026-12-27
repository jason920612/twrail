import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { geometry, point, distance } from './engine.js'
import { consistLength } from './fleet.js'
import { positions, step, world } from './sandbox.js'
import { switchTrack, prepareTurnout, switchedPath, turnoutState, turnoutLimit } from './turnout.js'

const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const A = [121, 25],
  B = [121.02, 25],
  C = [121.04, 25]
const net = {
  stops: { a: { p: A, name: '甲' }, b: { p: B, name: '乙' }, c: { p: C, name: '丙' } },
  lines: { rail: ['a', 'b', 'c'] },
  edges: { 'a-b': [A, B], 'b-c': [B, C] },
}
const train = {
  id: 'S1',
  operator: '自營',
  cars: 6,
  kind: '沙盒',
  calls: [
    ['a', 0, 0],
    ['b', 120, 150],
  ],
}
const route = geometry(net)
function fixture(trips = [train]) {
  const w = world('試跑', net, trips, 0, false, '駕駛體驗')
  positions(w, route, core)
  return w
}
test('Codelang blends both tracks smoothly, with the offset relative to direction of travel', () => {
  assert.deepEqual([0, 250, 500, 750, 1000].map(core.turnoutShift), [0, 1000, 3200, 5400, 6400])
  for (const [a, b, sign] of [
    ['a', 'b', 1],
    ['b', 'a', -1],
  ]) {
    const base = route(a, b)
    for (const side of [-1, 1]) {
      const { path, plan } = prepareTurnout(train, base, 120, 0, side, core)
      assert.deepEqual(path.points[0], base.points[0])
      assert.deepEqual(path.points.at(-1), base.points.at(-1))
      const q = point(path, (path.inside + path.exit) / 2)
      assert.ok(Math.abs((25 - q[1]) * 111320 - 6.4 * sign * side) < 0.01)
      assert.ok(path.len > base.len)
      assert.strictEqual(switchedPath(base, plan, core), path)
    }
  }
})
test('the rear follows the front through both turnouts and the lock survives save/load', () => {
  let w = fixture()
  const n = w.trips[0]
  const c = w.cars.S1
  c.d = 200
  c.speed = 270
  assert.equal(switchTrack(w, n, route, core, 1), undefined)
  const length = consistLength(n, core)
  const loop = positions(w, route, core)[0].path
  assert.equal(length, 120)
  c.d = loop.inside
  const v = positions(w, route, core)[0]
  assert.ok(distance(v.p, point(route('a', 'b'), c.d)) > 6)
  assert.equal(v.sample(-length)[1], 25)
  assert.match(switchTrack(w, n, route, core, 0), /鎖定/)
  w = structuredClone(w)
  const restored = positions(w, geometry(w.net), core)[0]
  assert.deepEqual(v.p, restored.p)
  assert.equal(w.cars.S1.turnout.side, 1)
  const d = loop.merge + 30
  w.cars.S1.d = d
  w.cars.S1.speed = 110
  assert.equal(turnoutState(loop, d, w.cars.S1.turnout).text, '等待車尾通過')
  let last
  while (w.cars.S1.turnout && w.now < 40) {
    last = positions(w, route, core)[0]
    step(w, route, core)
  }
  assert.ok(w.cars.S1.switchedAt > 0)
  assert.equal(w.cars.S1.turnout, undefined)
  const normal = positions(w, route, core)[0]
  assert.ok(distance(last.p, normal.p) <= 12.51)
  assert.equal(normal.sample(-length)[1], 25)
  assert.equal(normal.path, route('a', 'b'))
  assert.ok(normal.clearedSiding)
})
test('cancel before entry, reject short approaches, and protect overlapping reverse sections', () => {
  const other = {
    ...train,
    id: 'S2',
    calls: [
      ['c', 0, 0],
      ['a', 210, 250],
    ],
  }
  const w = fixture([train, other])
  assert.equal(switchTrack(w, train, route, core, -1), undefined)
  assert.equal(switchTrack(w, train, route, core, 0), undefined)
  assert.equal(w.cars.S1.turnout, undefined)
  w.cars.S2.d = 20
  assert.match(switchTrack(w, train, route, core, 1), /S2/)
  w.cars.S2.d = 0
  w.cars.S1.d = route('a', 'b').len - 100
  assert.match(switchTrack(w, train, route, core, 1), /距離/)
  w.cars.S1.d = 0
  switchTrack(w, train, route, core, 1)
  assert.match(switchTrack(w, other, route, core, -1), /S1/)
  step(w, route, core)
  assert.equal(w.cars.S2.d, 0)
  assert.equal(w.cars.S2.blocked, true)
})
test('manual power and automatic driving both respect the diverging speed through tail clearance', () => {
  for (const manual of [true, false]) {
    const w = fixture(),
      c = w.cars.S1
    Object.assign(c, { manual, speed: 340, power: 10, d: 300 })
    assert.equal(switchTrack(w, train, route, core, -1), undefined)
    const phases = new Set()
    while (c.turnout && w.now < 160) {
      const v = positions(w, route, core)[0]
      const state = turnoutState(v.path, c.d, c.turnout)
      phases.add(state.text)
      if (c.d >= v.path.entry) assert.ok(c.speed <= turnoutLimit)
      step(w, route, core)
    }
    assert.equal(c.turnout, undefined)
    assert.deepEqual([...phases], ['接近道岔', '駛入副線', '副線行駛', '切回主線', '等待車尾通過'])
  }
})
