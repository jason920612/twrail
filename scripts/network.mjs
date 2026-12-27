import { hsrStations, hsrLine } from '../src/hsr.js'
import { metroNetwork } from './metro-network.mjs'
import { jpId, centers, corridors } from '../src/japan.js'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
mkdirSync('local', { recursive: true })
const stations = await (
  await fetch(
    'https://ods.railway.gov.tw/tra-ods-web/ods/download/dataResource/0518b833e8964d53bfea3f7691aea0ee',
  )
).json()
const tw = stations
  .filter((s) => !['1001', '1998', '5998', '5999'].includes(s.stationCode))
  .map((s) => [s.stationCode, s.name, ...s.gps.split(/ +/).reverse().map(Number)])
const jp = (
  await (await fetch('https://www.train-guide.westjr.co.jp/api/v3/kyoto_st.json')).json()
).stations.map(({ info }) => [
  info.code,
  info.name,
  ...{
    '0401': [135.8171, 34.9923],
    '0402': [135.7588, 34.9856],
    '0404': [135.7328, 34.981],
    '0464': [135.71, 34.9647],
    '0405': [135.709, 34.9547],
    '0406': [135.7003, 34.9231],
    '0407': [135.6798, 34.892],
    '0461': [135.6634, 34.8811],
    '0408': [135.617, 34.8517],
    '0409': [135.5935, 34.837],
    '0466': [135.576, 34.8279],
    '0410': [135.5621, 34.815],
    '0411': [135.5515, 34.7913],
    '0412': [135.5417, 34.7768],
    '0413': [135.5239, 34.763],
    '0414': [135.504, 34.739],
    '0415': [135.5001, 34.7335],
    '0416': [135.4959, 34.7025],
    '0417': [135.4696, 34.7126],
  }[info.code],
])
const seq = (a, b) => tw.filter(([id]) => +id >= a && +id <= b).map((s) => s[0])
const lines = {
  縱貫線北段: [...seq(900, 1190), ...seq(1210, 1250)],
  山線: ['1250', ...seq(3140, 3360)],
  海線: ['1250', ...seq(2110, 2260), '3360'],
  縱貫線南段: [...seq(3360, 3430), ...seq(3450, 4270), ...seq(4290, 4400)],
  屏東線: seq(4400, 5120),
  南迴線: seq(5120, 6000),
  臺東線: seq(6000, 7000),
  北迴線: [...seq(7000, 7110), '7130'],
  宜蘭線: [...seq(7120, 7330), '7350', '7360', '7380', '7390', '0920'],
  六家線: seq(1190, 1194),
  內灣線: ['1193', ...seq(1201, 1208)],
  集集線: seq(3430, 3436),
  沙崙線: seq(4270, 4272),
  平溪線: seq(7330, 7336),
  深澳線: seq(7360, 7362),
  成追線: ['3350', '2260'],
  'JR 京都線': jp.map((s) => s[0]),
}
for (const [key, coords] of Object.entries(centers)) {
  const { stations } = await (
    await fetch('https://www.train-guide.westjr.co.jp/api/v3/' + key + '_st.json')
  ).json()
  if (stations.length !== coords.length) throw Error('Station list changed: ' + key)
  lines[corridors[key]] = stations.map(({ info }, i) => {
    const code = jpId(info.code)
    if (!jp.some((s) => s[0] === code)) jp.push([code, info.name, ...coords[i]])
    return code
  })
  if (key === 'osakaloop') lines[corridors[key]].push('0416')
}
const stops = Object.fromEntries([...tw, ...jp].map(([id, name, ...p]) => [id, { name, p }]))
const dist = (a, b) => Math.hypot((a[0] - b[0]) * 100000, (a[1] - b[1]) * 111000)
async function matchTracks(stops, lines, z, subway = false) {
  const tiles = new Set(),
    n = 2 ** z
  for (const {
    p: [lon, lat],
  } of Object.values(stops)) {
    const x = ((lon + 180) / 360) * n,
      y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) * n) / 2
    for (let i = Math.floor(x - (subway ? 0.15 : 0.45)); i <= x + (subway ? 0.15 : 0.45); i++)
      for (let j = Math.floor(y - (subway ? 0.15 : 0.45)); j <= y + (subway ? 0.15 : 0.45); j++)
        tiles.add(i + '-' + j)
  }
  if (lines['台灣高鐵']) {
    for (const [i, s] of hsrLine.entries()) {
      if (!i) continue
      const a = stops[hsrLine[i - 1]].p,
        b = stops[s].p
      for (let k = 1; k < 12; k++) {
        const [lon, lat] = a.map((v, j) => v + ((b[j] - v) * k) / 12)
        const x = ((lon + 180) / 360) * n,
          y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) * n) / 2
        for (let dx = -0.6; dx < 0.7; dx += 0.6)
          for (let dy = -0.6; dy < 0.7; dy += 0.6) tiles.add(Math.floor(x + dx) + '-' + Math.floor(y + dy))
      }
    }
  }
  const url = (await (await fetch('https://tiles.openfreemap.org/planet')).json()).tiles[0]
  const nodes = new Map(),
    graph = new Map()
  function point(p) {
    const k = p.map((x) => x.toFixed(4)).join()
    if (!nodes.has(k)) {
      nodes.set(
        k,
        p.map((x) => +x.toFixed(6)),
      )
      graph.set(nodes.get(k), new Map())
    }
    return nodes.get(k)
  }
  for (const key of tiles) {
    const [x, y] = key.split('-').map(Number),
      file = 'local/' + (subway ? 'metro-' : '') + key + '.pbf'
    if (!existsSync(file)) {
      const res = await fetch(url.replace('{z}', z).replace('{x}', x).replace('{y}', y))
      if (!res.ok) continue
      writeFileSync(file, new Uint8Array(await res.arrayBuffer()))
    }
    const layer = new VectorTile(new Pbf(readFileSync(file))).layers.transportation
    for (let i = 0; i < (layer?.length || 0); i++) {
      const f = layer.feature(i)
      if (
        subway
          ? !['subway', 'light_rail'].includes(f.properties.subclass)
          : f.properties.class !== 'rail' || f.properties.subclass !== 'rail'
      )
        continue
      const g = f.toGeoJSON(x, y, z).geometry
      for (const path of g.type === 'LineString' ? [g.coordinates] : g.coordinates) {
        let last
        for (const p of path) {
          const q = point(p)
          if (last) {
            const orig = last,
              m = Math.ceil(dist(last, q) / 125)
            for (let j = 1; j < m; j++) {
              const v = point(q.map((x, i) => orig[i] + ((x - orig[i]) * j) / m))
              graph.get(last).set(v, dist(last, v))
              graph.get(v).set(last, dist(last, v))
              last = v
            }
            graph.get(last).set(q, dist(last, q))
            graph.get(q).set(last, dist(last, q))
          }
          last = q
        }
      }
    }
  }
  console.log(tiles.size, graph.size)
  const points = [...graph.keys()]
  function nearby(p, r) {
    return points.filter((q) => Math.abs(p[0] - q[0]) < r / 100000 && dist(p, q) < r)
  }
  for (const [p, edges] of graph)
    if (edges.size === 1)
      for (const q of nearby(p, 140))
        if (p !== q && !edges.has(q)) {
          edges.set(q, dist(p, q) * 2)
          graph.get(q).set(p, dist(p, q) * 2)
        }
  // Use one shared rail vertex for arriving and departing trains, keeping
  // station entrances separately so the geometry does not turn towards a doorway.
  for (const stop of Object.values(stops)) {
    const closest = nearby(stop.p, 420).sort((p, q) => dist(stop.p, p) - dist(stop.p, q))[0]
    if (closest) {
      stop.entrance = stop.p
      stop.p = closest
    }
  }
  function smooth(points) {
    const result = [points[0]]
    for (let i = 1; i < points.length - 1; i++) {
      const a = points[i - 1],
        b = points[i],
        c = points[i + 1]
      const l = dist(a, b),
        r = dist(b, c),
        radius = Math.min(48, l * 0.45, r * 0.45)
      if (radius < 2 || dist(a, c) > 0.9998 * (l + r)) {
        result.push(b)
        continue
      }
      const start = b.map((v, k) => v + ((a[k] - v) * radius) / l)
      const end = b.map((v, k) => v + ((c[k] - v) * radius) / r)
      for (let j = 0; j <= 6; j++) {
        const t = j / 6
        result.push(
          b.map((v, k) => +(start[k] * (1 - t) ** 2 + 2 * (1 - t) * t * v + end[k] * t ** 2).toFixed(6)),
        )
      }
    }
    result.push(points.at(-1))
    return result
  }
  function path(a, b, radius = 20) {
    const todo = new Map(),
      done = new Set(),
      prev = new Map()
    for (const p of nearby(a, 550)) todo.set(p, dist(p, a) * 2)
    while (todo.size) {
      let best = Infinity,
        p
      for (const [q, d] of todo)
        if (d < best) {
          best = d
          p = q
        }
      if (best > dist(a, b) * 2 + 1400) break
      if (dist(p, b) < radius) {
        const out = [b]
        while (p) {
          out.unshift(p)
          p = prev.get(p)
        }
        return smooth([a, ...out].filter((q, i, arr) => !i || dist(q, arr[i - 1]) > 0.5))
      }
      done.add(p)
      todo.delete(p)
      for (const [q, d] of graph.get(p))
        if (!done.has(q) && best + d < (todo.get(q) ?? Infinity)) {
          todo.set(q, best + d)
          prev.set(q, p)
        }
    }
    return radius === 20 ? path(a, b, 450) : [a, b]
  }
  const edges = {}
  for (const line of Object.values(lines))
    line.slice(1).forEach((id, i) => (edges[line[i] + '-' + id] = path(stops[line[i]].p, stops[id].p)))
  console.log('straight', Object.values(edges).filter((p) => p.length === 2).length)
  return edges
}
const interchange = []
for (const [code, name, x, y, tra] of hsrStations) {
  const key = 'H' + code
  stops[key] = { name: '高鐵' + name, p: [x, y], hsr: true }
  if (tra) interchange.push([key, tra])
}
lines['台灣高鐵'] = hsrLine
const edges = await matchTracks(stops, lines, 11)
const metro = await metroNetwork()
Object.assign(edges, await matchTracks(metro.stops, metro.lines, 14, true))
Object.assign(stops, metro.stops)
Object.assign(lines, metro.lines)
const faresURL = 'https://www.thsrc.com.tw/ArticleContent/743c51ac-124d-4b1a-a57b-1fd820848032'
const html = await (await fetch(faresURL)).text()
const table = html.match(/<table[\s\S]*?<\/table>/i)[0]
const rows = [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) =>
  r[1]
    .replace(/<[^>]*>/g, ' ')
    .replaceAll(',', '')
    .trim()
    .split(/\s+/),
)
const fares = hsrStations.map(([, name], i) => {
  const row = rows.find((r) => r[0] === name)
  if (!row || row[i + 1] !== '-' || row.slice(1, i + 1).some((v) => !Number(v)))
    throw Error('Fare format changed at ' + name)
  return row.slice(1, i + 1).map(Number)
})
writeFileSync(
  'public/network.json',
  JSON.stringify({ stops, lines, edges, transfers: metro.transfers, interchange, fares }),
)
