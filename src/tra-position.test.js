import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildTrips, geometry, locate, localTime, plans } from './engine.js'
import { blankFilter, updateFilter } from './quantized.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const net = {
  stops: Object.fromEntries([...'ABCD'].map((id, i) => [id, { p: [121 + i * 0.04, 24] }])),
  edges: {},
}
for (const [a, b] of [
  ['A', 'B'],
  ['B', 'C'],
  ['C', 'D'],
])
  net.edges[a + '-' + b] = [net.stops[a].p, net.stops[b].p]
const route = geometry(net)
const train = {
  id: 'T',
  kind: '自強',
  calls: [
    ['A', 28770, 28800],
    ['C', 29200, 29260],
    ['D', 29500, 29600],
  ],
}
const midnight = Date.parse('2026-12-27T00:00:00+08:00')
function report(station, second, lag = 0) {
  const at = midnight + second * 1000,
    received = at + lag
  const snap = { at, received, rows: [{ station, id: 'T', delay: 0 }] }
  const f = blankFilter()
  updateFilter(f, [train], snap, core, route)
  const build = (when) =>
    buildTrips(
      { trains: [train], delayState: f.trains, model: { sections: {} }, when },
      false,
      net,
      route,
      core,
    )[0]
  return { t: build(received), before: build(received - 1), now: localTime(received, false) }
}
test('An early passing report anchors position only after receipt and preserves the remaining trajectory', () => {
  const { t, before, now } = report('B', 28920, 12743)
  assert.equal(before.quantized, undefined)
  const b = route('A', 'B').len
  assert.ok(locate(t, now - 0.001, route, core).d < b)
  const initial = locate(t, now, route, core)
  assert.ok(initial.anchored && initial.d >= b && initial.speed > 0)
  let last = initial.d
  for (let s = now + 1; s < t.calls[1][1]; s++) {
    const v = locate(t, s, route, core)
    assert.ok(v.d >= last && v.d <= v.path.len)
    last = v.d
  }
  assert.equal(locate(t, t.calls[1][1], route, core).i, 1)
  assert.deepEqual(
    t.calls.map((c) => c[0]),
    ['A', 'C', 'D'],
  )
  assert.deepEqual(plans([t], 'A', 'C', 28780, route, core), [])
  assert.deepEqual(plans([t], 'B', 'D', now, route, core), [])
  assert.equal(plans([t], 'C', 'D', now, route, core)[0].arrival, t.calls[2][1])
})
test('A report behind the model never pulls it back or changes its speed', () => {
  const { t, now } = report('B', 29120)
  const v = locate(t, now, route, core),
    original = locate({ ...t, quantized: undefined }, now, route, core)
  assert.equal(v.d, original.d)
  assert.equal(v.speed, original.speed)
  assert.equal(v.anchored, undefined)
})
test('Early stop reports hold at the origin, intermediate platform or terminus without moving the departure', () => {
  for (const [s, second] of [
    ['A', 28700],
    ['C', 29120],
    ['D', 29430],
  ]) {
    const { t, now } = report(s, second)
    const v = locate(t, now, route, core)
    assert.equal(v.speed, 0)
    assert.equal(v.anchored, true)
    assert.deepEqual(v.p, net.stops[s].p)
    if (s !== 'D') {
      const call = t.calls.find((c) => c[0] === s)
      assert.equal(locate(t, call[2], route, core).speed, 0)
      assert.ok(locate(t, call[2] + 1, route, core).speed > 0)
    } else assert.equal(locate(t, t.calls.at(-1)[2] + 1, route, core), undefined)
  }
})
test('Codelang remaining phase is bounded and monotone at the ends and ramp transitions', () => {
  for (const start of [0, 1, 1500, 5000, 8500, 9999, 10000]) {
    let last = start
    for (const progress of [0, 1, 2000, 4999, 5000, 9999, 10000]) {
      const phase = core.remainingPhase(start, progress)
      assert.ok(phase >= last && phase <= 10000)
      last = phase
    }
    assert.equal(core.remainingPhase(start, 0), start)
    assert.equal(last, 10000)
  }
})
