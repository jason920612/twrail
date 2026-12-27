import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { geometry, locate, pose, distance } from './engine.js'
import { attachTracks, trainPath } from './tracks.js'
import { world, positions, step } from './sandbox.js'
import { convertDEM } from './terrain.js'
const read = (name) => JSON.parse(readFileSync('public/' + name + '.json'))
const core = (await WebAssembly.instantiate(readFileSync('public/rail.wasm'))).instance.exports
const net = read('network')
function layout(region) {
  const route = geometry(net)
  attachTracks(route, net, read('tracks-' + region), core)
  return route
}
const trip = (ids, kind = '區間') => ({
  id: 'demo',
  delay: 0,
  cars: 8,
  kind,
  calls: ids.map((s, i) => [s, 100 + i * 180, 125 + i * 180, i + 3]),
})
for (const [country, ids, ref, kind] of [
  ['taiwan', ['1030', '1040', '1050'], '1A', '區間'],
  ['japan', ['0461', '0408', '0409'], '5', '普通'],
]) {
  test(country + ' real approach, live and sandbox use the same connected turnout path', () => {
    const t = trip(ids, kind)
    const r = layout(country)
    t.assigned = { 1: ref }
    const p = trainPath(t, r, 0),
      q = trainPath(t, r, 1)
    assert.equal(p.track.platform, ref)
    assert.equal(p.track.end, q.track.start)
    assert.deepEqual(p.points.at(-1), q.points[0])
    assert.ok(p.track.branches.length)
    assert.ok(p.track.branches.every((x) => p.track.switches.includes(x)))
    const train = locate(t, 210, r, core)
    const w = world('test', net, [t], 210, country === 'japan', '駕駛體驗')
    w.flags.demand = false
    const v = positions(w, r, core)[0]
    assert.deepEqual(v.p, train.p)
    assert.deepEqual(v.path.track, p.track)
    Object.assign(w.cars.demo, { d: p.track.branches[0] - 140, speed: 100 })
    let crossed = false
    for (let i = 0; i < 380 && !w.cars.demo.i; i++) {
      step(w, r, core)
      if (w.cars.demo.d >= p.track.branches[0]) crossed = true
    }
    assert.ok(crossed)
    assert.equal(w.cars.demo.i, 1)
    assert.ok(distance(positions(w, r, core)[0].p, q.points[0]) < 0.1)
    assert.ok(distance(pose(t, r, 1, 0, 0).sample(-20), pose(t, r, 0, p.len - 20, 0).p) < 0.01)
  })
}
test('timetable refresh reuses a route until a platform or stop pattern changes', () => {
  const r = layout('taiwan')
  const t = trip(['1030', '1040', '1050'])
  const paths = r.running(t)
  const updated = { ...t, delay: 1, calls: t.calls.map(([id, a, b]) => [id, a + 60, b + 60]) }
  assert.equal(r.running(updated), paths)
  assert.notEqual(r.running(trip(['1050', '1040', '1030'])), paths)
  assert.equal(r.assign(updated, { i: 0, d: 0, speed: 0 }, '1A'), undefined)
  assert.equal(r.running(updated)[0].track.platform, '1A')
  assert.equal(r.running(t)[0].track.platform, '1B')
})
test('directional track choice and platform changes before but never behind the train', () => {
  const r = layout('taiwan')
  const t = trip(['1030', '1040', '1050'])
  assert.equal(trainPath(t, r, 0).track.platform, '1B')
  const reverse = trainPath(trip(['1050', '1040', '1030']), r, 0)
  assert.equal(reverse.track.platform, '2A')
  assert.ok(r.platforms(reverse).includes('2A'))
  assert.equal(r.assign(t, { i: 0, d: 0, speed: 0 }, '1A'), undefined)
  const chosen = trainPath(t, r, 0)
  assert.equal(chosen.track.platform, '1A')
  assert.ok(r.assign(t, { i: 0, d: chosen.len - 10, speed: 0 }, '1B'))
  assert.ok(r.assign(t, { i: 0, d: 0, speed: 0 }, '3'))
  assert.equal(trainPath(t, r, 0), chosen)
})
test('JR service class, non-stopping outer lines and Toei timetable sequence', () => {
  const r = layout('japan')
  assert.equal(trainPath(trip(['0407', '0408', '0415'], '新快速'), r, 0).track.platform, '6')
  assert.equal(trainPath(trip(['0415', '0408', '0407'], '新快速'), r, 0).track.platform, '1')
  const t = trip(['JT102', 'JT101'], '都營')
  t.platforms = { 4: '2' }
  assert.equal(trainPath(t, r, 0).track.platform, '2')
  assert.equal(trainPath(t, r, 0).track.source, '班表指定')
  const other = { ...t, platforms: { 4: '99' } }
  assert.equal(trainPath(other, r, 0), r('JT102', 'JT101'))
})
test('GSI centimetres include below sea level and missing data triggers fallback', () => {
  const data = new Uint8ClampedArray([0, 0, 100, 255, 255, 255, 156, 255])
  assert.ok(convertDEM(data))
  assert.deepEqual([...data], [128, 1, 0, 255, 127, 255, 0, 255])
  assert.equal(convertDEM(new Uint8ClampedArray([128, 0, 0, 255])), false)
})
