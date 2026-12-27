import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { alignTracks, pruneReversals } from '../scripts/alignment.mjs'
import { geometry, distance, pose, point } from './engine.js'

const net = JSON.parse(readFileSync('public/network.json'))
const route = geometry(net)
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports

test('rail fillets leave space for the next bend and keep both platforms fixed', () => {
  assert.equal(core.railSetback(10000, 10000), 4500)
  assert.equal(core.railSetback(10000, 3000), 3000)
  const a = [121, 25],
    b = [121.002, 25.002]
  const n = alignTracks({
    edges: { 'a-b': [a, [121.002, 25], b] },
    stops: { a: { p: a }, b: { p: b } },
    lines: { x: ['a', 'b'] },
  })
  const path = n.edges['a-b']
  assert.deepEqual(path[0], a)
  assert.deepEqual(path.at(-1), b)
  assert.ok(path.length > 5)
  assert.ok(path.every(([x, y]) => x >= a[0] && x <= b[0] && y >= a[1] && y <= b[1]))
})

test('remove a redundant turnout reversal while retaining a required switchback', () => {
  const straight = {
    path: [
      [130, 31],
      [130.01, 31],
    ],
    d: 1000,
  }
  const reverse = {
    path: [
      [130, 31],
      [130.002, 31],
      [130.003, 31],
      [130.002, 31.0001],
      [130.001, 31.0002],
    ],
    d: 500,
  }
  const links = new Map([
    ['a-b', straight],
    ['b-c', straight],
    ['a-c', reverse],
    ['c-d', reverse],
  ])
  pruneReversals(links)
  assert.deepEqual([...links.keys()], ['a-b', 'b-c', 'c-d'])
})

test('imported live-network track has finite continuous tangents, including both directions at stations', () => {
  const check = (a, b, c, key) => {
    const l = distance(a, b),
      r = distance(b, c),
      d = distance(a, c)
    assert.ok(l > 0 && r > 0 && d * d > l * l + r * r + 2 * l * r * Math.cos(Math.PI / 9), key)
  }
  for (const [k, path] of Object.entries(net.edges)) {
    const [a, b] = k.split('-')
    assert.deepEqual(path[0], net.stops[a].p)
    assert.deepEqual(path.at(-1), net.stops[b].p)
    for (let i = 1; i < path.length - 1; i++) check(path[i - 1], path[i], path[i + 1], k)
  }
  for (const line of Object.values(net.lines))
    for (let i = 1; i < line.length - 1; i++) {
      const [a, b, c] = line.slice(i - 1, i + 2)
      const x = route(a, b),
        y = route(b, c)
      if (x.sections.length === 1 && y.sections.length === 1)
        check(x.points.at(-2), x.points.at(-1), y.points[1], [a, b, c].join('-'))
    }
  for (const ids of [
    ['0910', '0920', '0930'],
    ['2200', '2210', '2220'],
    ['MBL11', 'MBL12', 'MBL13'],
    ['H1047', 'H1050', 'H1060'],
  ]) {
    for (const path of [ids, ids.slice().reverse()]) {
      const t = { calls: path.map((s) => [s]) }
      const v = pose(t, route, 1, 0, 0)
      assert.ok(distance(v.sample(-25), v.sample(25)) > 48, path.join('-'))
    }
  }
})

test('a car-length chord catches clustered reversals even when each vertex is gentle', () => {
  for (const key of Object.keys(net.edges)) {
    const [a, b] = key.split('-'),
      path = route(a, b)
    for (let i = 1; i < path.arc.length - 1; i++) {
      const d = path.arc[i],
        m = path.points[i]
      const p = point(path, d - 20),
        q = point(path, d + 20)
      const l = distance(p, m),
        r = distance(m, q)
      // A train should not double back over its own cars.
      assert.ok(distance(p, q) ** 2 > l * l + r * r + 2 * l * r * Math.cos(Math.PI / 4), key + ' at ' + d)
    }
  }
})
