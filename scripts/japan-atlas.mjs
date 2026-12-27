import { alignTracks, pruneReversals, splitAtReversals } from './alignment.mjs'
// Build a separate nationwide graph so loading a Taiwan map never downloads it.
import fs from 'node:fs'
import { mlit } from './japan-network.mjs'
import { distance } from '../src/engine.js'

await mlit()
const layer = (k) => JSON.parse(fs.readFileSync('local/N02-25_GML/UTF-8/N02-25_' + k + '.geojson')).features
const file = 'local/prefs.json'
if (!fs.existsSync(file)) {
  const r = await fetch('https://raw.githubusercontent.com/dataofjapan/land/master/japan.geojson')
  if (!r.ok) throw Error('Prefectures ' + r.status)
  fs.writeFileSync(file, await r.text())
}
const prefs = {},
  areas = []
for (const {
  properties: { id, nam_ja },
  geometry: g,
} of JSON.parse(fs.readFileSync(file)).features) {
  prefs[id] = nam_ja
  for (const [ring] of g.type === 'Polygon' ? [g.coordinates] : g.coordinates) {
    const x = ring.map((p) => p[0]),
      y = ring.map((p) => p[1])
    areas.push({ id, ring, w: Math.min(...x), e: Math.max(...x), s: Math.min(...y), n: Math.max(...y) })
  }
}
function prefecture([x, y]) {
  let best = Infinity,
    near
  for (const { id, ring, w, e, s, n } of areas) {
    if (x < w - 0.2 || x > e + 0.2 || y < s - 0.2 || y > n + 0.2) continue
    let inside = false,
      [a, b] = ring.at(-1)
    for (const [u, v] of ring) {
      if (b > y !== v > y && x < ((a - u) * (y - v)) / (b - v) + u) inside = !inside
      const d = (x - u) ** 2 + (y - v) ** 2
      if (d < best) {
        best = d
        near = id
      }
      a = u
      b = v
    }
    if (inside) return id
  }
  if (!near) throw Error('Unknown prefecture ' + [x, y])
  return near
}
const stops = {},
  edges = {},
  lines = {},
  families = {},
  variants = {},
  groups = new Map()
function group(f) {
  const { N02_004: owner, N02_003: line } = f.properties
  const key = owner + ' · ' + line
  if (!groups.has(key)) groups.set(key, { stations: [], sections: [] })
  return groups.get(key)
}
for (const f of layer('Station')) {
  const { N02_005: name, N02_005g: code } = f.properties
  const id = 'JN' + code,
    path = f.geometry.coordinates
  const p = path[0].map((x, i) => +((x + path.at(-1)[i]) / 2).toFixed(6))
  stops[id] ??= { name, p, pref: prefecture(p) }
  const stop = stops[id]
  if (distance(p, stop.p) > 0 && !stop.platforms?.some((q) => distance(q, p) === 0))
    (stop.platforms ??= []).push(p)
  group(f).stations.push({ id, path, p })
}
for (const f of layer('RailroadSection')) group(f).sections.push(f.geometry.coordinates)
const reverse = (p) => p.slice().reverse()
for (const [name, { stations, sections }] of groups) {
  const nodes = new Map(),
    platforms = new Map(),
    links = new Map()
  function node(p) {
    const k = p.join()
    if (!nodes.has(k)) nodes.set(k, { p, out: [] })
    return nodes.get(k)
  }
  function join(path) {
    const a = node(path[0]),
      b = node(path.at(-1))
    if (a === b) return
    const length = path.slice(1).reduce((n, p, i) => n + distance(path[i], p), 0)
    a.out.push({ b, path, length })
    b.out.push({ b: a, path: reverse(path), length })
  }
  for (const path of sections) join(path)
  const centres = new Map(stations.map((s) => [s.id, s.p]))
  for (const { id, path } of stations) {
    join(path)
    if (!platforms.has(id)) platforms.set(id, new Set())
    for (const p of [path[0], path.at(-1)]) {
      const a = node(p)
      a.id = id
      platforms.get(id).add(a)
    }
  }
  // Join tiny endpoint discrepancies only within one operator and line.
  for (const a of nodes.values())
    if (!a.id && a.out.length === 1) {
      let near,
        best = 16
      for (const b of nodes.values()) {
        if (a === b || a.out[0].b === b) continue
        const d = distance(a.p, b.p)
        if (d < best) {
          near = b
          best = d
        }
      }
      if (near) join([a.p, near.p])
    }
  // Search only to the next station, never through an intermediate stop.
  for (const [id, starts] of platforms) {
    const q = new Map(),
      seen = new Set()
    for (const a of starts) q.set(a, { d: 0, path: [centres.get(id), a.p] })
    while (q.size) {
      let a,
        best = Infinity
      for (const [k, v] of q)
        if (v.d < best) {
          best = v.d
          a = k
        }
      const { path } = q.get(a)
      q.delete(a)
      seen.add(a)
      if (a.id && a.id !== id) {
        const k = [id, a.id].sort().join('-')
        if (!links.has(k) || links.get(k).d > best) {
          const full = [...path, centres.get(a.id)].filter(
            (p, i, arr) => !i || distance(arr[i - 1], p) > 0.01,
          )
          links.set(k, { d: best, path: id < a.id ? full : reverse(full) })
        }
        continue
      }
      for (const e of a.out)
        if (!seen.has(e.b) && best + e.length < (q.get(e.b)?.d ?? Infinity))
          q.set(e.b, { d: best + e.length, path: path.concat(e.path.slice(1)) })
    }
  }

  pruneReversals(links)
  // Split branches into continuous chains for simulated trains.
  const adj = {},
    tracks = {},
    chains = [],
    unused = new Set(links.keys())
  for (const [k, { path }] of links) {
    const [a, b] = k.split('-')
    tracks[k] = path
    ;(adj[a] ??= []).push(b)
    ;(adj[b] ??= []).push(a)
  }
  let n = 0
  function follow(a, b) {
    const ids = [a]
    while (b && unused.delete([a, b].sort().join('-'))) {
      ids.push(b)
      if (adj[b].length !== 2) break
      const next = adj[b].find((x) => x !== a)
      a = b
      b = next
    }
    if (ids.length > 1) chains.push(ids)
  }
  for (const [a, ns] of Object.entries(adj)) if (ns.length !== 2) for (const b of ns) follow(a, b)
  for (const k of unused) follow(...k.split('-'))
  // The passenger interchange can be far from the actual platforms.
  // Keep separate geometries when different lines serve the same pair.
  alignTracks({ stops, edges: tracks, lines: chains })
  for (const chain of chains)
    for (const ids of splitAtReversals(chain, tracks)) {
      const label = n++ ? name + ' (' + n + ')' : name
      lines[label] = ids
      families[label] = name
    }
  for (const [key, path] of Object.entries(tracks)) {
    if (!edges[key]) edges[key] = path
    else {
      let i = 2
      while (edges[key + '-' + i]) i++
      const id = key + '-' + i
      ;(variants[name] ??= {})[key] = id
      edges[id] = path
    }
  }
}
const covered = new Set(Object.values(lines).flat())
console.log(
  'Stations, connected, segments, chains, prefectures',
  Object.keys(stops).length,
  covered.size,
  Object.keys(edges).length,
  Object.keys(lines).length,
  new Set([...covered].map((i) => stops[i].pref)).size,
)
if (Object.keys(prefs).length !== 47 || covered.size < 8500) throw Error('Incomplete Japan network')
fs.writeFileSync('public/japan.json', JSON.stringify({ prefs, stops, lines, edges, families, variants }))
