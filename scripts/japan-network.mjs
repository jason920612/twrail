import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { corridors, jpId } from '../src/japan.js'
import { distance } from '../src/engine.js'

const folder = 'N02-25_GML/UTF-8/N02-25_'
const file = (k) => folder + k + '.geojson'
export async function mlit(owner = '西日本旅客鉄道') {
  const layers = ['Station', 'RailroadSection']
  if (!layers.every((k) => existsSync('local/' + file(k)))) {
    const zip = await fetch('https://nlftp.mlit.go.jp/ksj/gml/data/N02/N02-25/N02-25_GML.zip')
    if (!zip.ok) throw Error('MLIT ' + zip.status)
    writeFileSync('local/N02.zip', new Uint8Array(await zip.arrayBuffer()))
    execFileSync('tar', ['-xf', 'local/N02.zip', '-C', 'local', ...layers.map(file)])
  }
  return layers.map((k) =>
    JSON.parse(readFileSync('local/' + file(k)))
      .features.filter((f) => f.properties.N02_004 === owner)
      .map((f) => ({
        name: f.properties.N02_005,
        line: f.properties.N02_003,
        path: f.geometry.coordinates,
      })),
  )
}
const families = {
  sanyo1: ['山陽線'],
  sanyo2: ['山陽線'],
  sanyo3: ['山陽線'],
  setoohashi: ['宇野線', '本四備讃線'],
  unominato: ['宇野線'],
  ako2: ['赤穂線', '山陽線'],
  tsuyama: ['津山線'],
  hakubi1: ['伯備線'],
  fukuen1: ['福塩線'],
  kabe: ['山陽線', '可部線'],
  geibi1: ['芸備線'],
  kure: ['呉線', '山陽線'],
  yamaguchi: ['山口線'],
  sanin3: ['山陰線'],
  sanin4: ['山陰線'],
  imbi1: ['因美線'],
  hakubi2: ['伯備線'],

  kosei: ['北陸線', '湖西線', '東海道線'],
  tozai: ['JR東西線', '片町線', '福知山線', '東海道線'],
  gakkentoshi: ['関西線', 'JR東西線', '片町線'],
  yamatoji: ['関西線'],
  yumesaki: ['大阪環状線', '桜島線'],
  kyoto: ['東海道線'],
  osakaloop: ['大阪環状線'],
  nara: ['奈良線'],
  sagano: ['山陰線'],
  kobesanyo: ['東海道線', '山陽線'],
  hokurikubiwako: ['北陸線', '東海道線'],
  takarazuka: ['東海道線', '福知山線'],
}
function center(path) {
  const a = path[0],
    b = path.at(-1)
  return a.map((x, i) => +((x + b[i]) / 2).toFixed(6))
}
// N02 represents a station by a short line. Connect its two endpoints
// through the common station centre, including interchange platforms.
export function trace(sections, lines, stops) {
  const graph = new Map()
  function link(a, b, path) {
    if (!graph.has(a)) graph.set(a, [])
    const len = path.slice(1).reduce((n, p, i) => n + distance(path[i], p), 0)
    graph.get(a).push({ b, path, len })
  }
  function join(a, b, path) {
    link(a, b, path)
    link(b, a, path.slice().reverse())
  }
  for (const { path } of sections) join(path[0].join(), path.at(-1).join(), path)
  // Two endpoints on the Sanyo line at the Toda–Tonomi boundary
  // are separated by about 12 metres in N02-25.
  const gap = [
    [131.69011, 34.0546],
    [131.69019, 34.05468],
  ]
  if (stops.JW0155 && gap.every((p) => graph.has(p.join()))) join(gap[0].join(), gap[1].join(), gap)
  for (const [id, s] of Object.entries(stops)) {
    for (const { path } of s.platforms) {
      for (const p of [path[0], path.at(-1)]) join(id, p.join(), [s.p, p])
    }
  }
  function between(a, b) {
    const todo = new Map([[a, 0]]),
      done = new Set(),
      prev = new Map()
    while (todo.size) {
      let u,
        best = Infinity
      for (const [v, d] of todo)
        if (d < best) {
          u = v
          best = d
        }
      if (u === b) break
      todo.delete(u)
      done.add(u)
      for (const e of graph.get(u) || []) {
        if (!done.has(e.b) && best + e.len < (todo.get(e.b) ?? Infinity)) {
          todo.set(e.b, best + e.len)
          prev.set(e.b, { u, path: e.path })
        }
      }
    }
    if (!prev.has(b)) throw Error('Missing MLIT rail path ' + stops[a].name + ' ' + stops[b].name)
    const out = [stops[b].p]
    for (let v = b; v !== a;) {
      const { path, u } = prev.get(v)
      out.unshift(...path.slice(0, -1))
      v = u
    }
    return out.filter((p, i) => !i || distance(out[i - 1], p) > 0.1)
  }
  const edges = {}
  for (const line of Object.values(lines)) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1],
        b = line[i]
      if (a === '0467' || b === '0467') continue
      edges[a + '-' + b] ??= between(a, b)
    }
  }
  if (!stops['0467']) return edges
  // This 2026 station postdates N02-25. Project its approximate centre onto
  // the 2025 alignment between Himeji and Agaho.
  const path = between('0452', '0453')
  const ref = [134.67145, 34.82321]
  let error = Infinity,
    index,
    p
  for (let i = 1; i < path.length; i++) {
    const [x, y] = path[i - 1],
      dx = path[i][0] - x,
      dy = path[i][1] - y
    const f = Math.min(1, Math.max(0, ((ref[0] - x) * dx + (ref[1] - y) * dy) / (dx * dx + dy * dy)))
    const q = [x + dx * f, y + dy * f]
    if (distance(q, ref) < error) {
      error = distance(q, ref)
      index = i
      p = q
    }
  }
  if (error > 300) throw Error('Station projection outside corridor')
  stops['0467'].p = p
  edges['0452-0467'] = [...path.slice(0, index), p]
  edges['0467-0453'] = [p, ...path.slice(index)]
  return edges
}
export async function japanNetwork(selected = corridors) {
  const [stations, sections] = await mlit()
  const stops = {},
    lines = {}
  const routes = new Set(Object.values(families).flat())
  for (const [key, label] of Object.entries(selected)) {
    const response = await fetch('https://www.train-guide.westjr.co.jp/api/v3/' + key + '_st.json')
    let rows = (await response.json()).stations
    // The source includes bordering stations on separate branches.
    if (key === 'tozai') rows = rows.slice(1, -2)
    if (key === 'gakkentoshi') rows = rows.slice(1, -1)
    if (key === 'yumesaki') rows = rows.slice(1)
    lines[label] = rows.map(({ info }) => {
      const id = jpId(info.code, key),
        name = info.name.normalize('NFKC').replace('忍ケ丘', '忍ヶ丘')
      const platforms = stations.filter(
        (s) => families[key].includes(s.line) && s.name.replace('下祗園', '下祇園') === name,
      )
      if (!platforms.length && id !== '0467') throw Error('Missing MLIT station ' + name)
      if (stops[id] && stops[id].name !== name) throw Error('Ambiguous ID ' + id)
      stops[id] ??= { name, p: platforms.length ? center(platforms[0].path) : null, platforms: [] }
      stops[id].platforms.push(...platforms)
      return id
    })
    if (key === 'osakaloop') lines[label].push('0416')
  }
  const edges = trace(
    sections.filter((s) => routes.has(s.line)),
    lines,
    stops,
  )
  for (const s of Object.values(stops)) delete s.platforms
  return { stops, lines, edges }
}
