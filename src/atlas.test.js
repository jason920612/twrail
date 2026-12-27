import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { atlasIndex, atlasTrips, atlasPlan } from './atlas.js'
import { geometry, locate, distance } from './engine.js'
import { corridors, japanPath, jpId, western } from './japan.js'
import { fleet, referenceType } from './fleet.js'
import { coach } from './coach.js'
import { landscape } from './scenery.js'
const n = JSON.parse(readFileSync('public/japan.json'))
const jr = JSON.parse(readFileSync('public/network.json'))
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const index = atlasIndex(n, core),
  route = geometry(n)
test('Japan has connected station groups and usable demonstration trains in every prefecture', () => {
  assert.equal(Object.keys(n.prefs).length, 47)
  assert.equal(Object.keys(index.adj).length, Object.keys(n.stops).length)
  for (const [key, path] of Object.entries(n.edges)) {
    const [a, b] = key.split('-')
    for (const [id, point] of [
      [a, path[0]],
      [b, path.at(-1)],
    ]) {
      const station = n.stops[id]
      assert.ok(
        [station.p, ...(station.platforms || [])].some((p) => p[0] === point[0] && p[1] === point[1]),
      )
    }
  }
  for (const [line, ids] of Object.entries(n.lines)) {
    for (let i = 1; i < ids.length; i++) {
      const a = ids[i - 1],
        b = ids[i]
      const incoming = route(a, b, false, line)
      const ref = index.adj[a].find((e) => e.b === b && e.line === line)
      const track = n.edges[ref.key]
      assert.deepEqual(incoming.points, a < b ? track : track.slice().reverse())
      assert.deepEqual(route(b, a, false, line).points.at(-1), incoming.points[0])
      if (ids[i + 1]) {
        const next = route(b, ids[i + 1], false, line)
        const stop = incoming.points.at(-1),
          prev = incoming.points.at(-2),
          following = next.points[1]
        assert.deepEqual(stop, next.points[0])
        assert.ok(
          distance(prev, following) > Math.max(distance(prev, stop), distance(stop, following)),
          line + ' ' + b,
        )
      }
    }
  }
  for (let pref = 1; pref <= 47; pref++) {
    assert.equal(n.stops[index.hub[pref]].pref, pref)
    const trips = atlasTrips(n, index, pref, 43200)
    assert.ok(trips.length >= 2)
    for (const t of trips) {
      assert.equal(t.simulation, true)
      const v = locate(t, 43200, route, core)
      assert.ok(v?.p.every(Number.isFinite))
      assert.equal(v.path.sections.length, 1)
      assert.ok(t.calls.some(([id]) => n.stops[id].pref === pref))
    }
  }
})
test('Nationwide journeys traverse connected track and never invent a ferry to Okinawa', () => {
  const { hub } = index
  const path = atlasPlan(index, hub[1], hub[46])
  assert.ok(path.metres > 2000000 && path.metres < 3000000)
  assert.ok(path.legs.some((l) => l.family.includes('北海道新幹線')))
  assert.ok(path.legs.some((l) => l.family.includes('九州新幹線')))
  assert.ok(atlasPlan(index, hub[37], hub[23]).legs.some((l) => l.family.includes('本四備讃線')))
  assert.equal(atlasPlan(index, hub[47], hub[13]), undefined)
  assert.ok(
    atlasPlan(index, hub[13], hub[27], 300, true).legs.length <=
      atlasPlan(index, hub[13], hub[27]).legs.length,
  )
})
test('Western source windows share Kobe boundary stations but never alias other areas', () => {
  assert.equal(jpId('0265', 'sanyo1'), '0458')
  assert.equal(jpId('0447', 'sanyo2'), 'JW0447')
  assert.equal(jpId('####', 'sanyo2'), '####')
  assert.equal(Object.keys(western).length, 17)
  for (const [key, id, dir, dest] of [
    ['sanyo1', 'JW0245', 1, '広島'],
    ['sanyo1', 'JW0245', -1, '姫路'],
    ['sanin4', 'JW0035', -1, '鳥取'],
    ['hakubi1', 'JW0075', 1, '出雲市'],
    ['kure', 'JW0118', 1, '岩国'],
    ['unominato', 'JW0264', -1, '岡山'],
    ['kabe', 'JW0313', -1, '糸崎'],
  ]) {
    const { path } = japanPath({ a: id, station: id, line: corridors[key], dir, dest }, jr)
    assert.equal(jr.stops[path.at(-1)].name, dest)
    assert.equal(new Set(path).size, path.length)
    for (let i = 1; i < path.length; i++)
      assert.ok(jr.edges[path[i - 1] + '-' + path[i]] || jr.edges[path[i] + '-' + path[i - 1]])
  }
})
test('Codelang camera follows the short arc through north, caps turns, and frames a longer train wider', () => {
  const v = { t: { id: 'test', cars: 4 }, speed: 20, bearing: -179, sample: () => [130, 33] }
  const a = landscape(v, 'right', null, 0, core)
  const b = landscape({ ...v, bearing: 179 }, 'right', a, 100, core)
  assert.ok(b.bearing < a.bearing && b.bearing >= a.bearing - 2)
  assert.ok(Math.abs(landscape(v, 'left', b, 200, core).bearing - b.bearing) <= 3.6)
  assert.ok(landscape(v, 'right', null, 0, core, true).zoom > a.zoom)
  assert.ok(core.scenicZoom(500, 16) < core.scenicZoom(120, 4))
})
test('Reference meshes use finite lead, trailer and rear geometry within the selected vehicle envelope', () => {
  assert.equal(referenceType({ kind: '新自強' }), 'emu3000')
  assert.equal(referenceType({ line: '北海道旅客鉄道 · 北海道新幹線' }), 'e5')
  assert.equal(referenceType({ line: '沖縄都市モノレール線' }), 'yui')
  assert.equal(referenceType({ hsr: true }), 'thsr')
  assert.equal(referenceType({ toei: true, number: 2 }), undefined)
  assert.equal(core.consistOffset(2, 27000, 25000), 52000)
  for (const [key, s] of Object.entries(fleet))
    for (const [cab, tail] of [
      [true, false],
      [false, false],
      [true, true],
    ]) {
      const g = coach(key, cab, tail)
      g.computeBoundingBox()
      const { min, max } = g.boundingBox
      assert.ok(g.attributes.position.array.every(Number.isFinite))
      assert.ok(g.attributes.normal.array.every(Number.isFinite))
      assert.equal(g.attributes.color.count, g.attributes.position.count)
      assert.ok(Math.abs(max.x - min.x - (cab ? s.cabPitch : s.pitch)) < 0.4, key)
      assert.ok(max.y - min.y <= s.width + 0.3, key)
      g.dispose()
    }
})
