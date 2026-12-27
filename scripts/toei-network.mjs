import { mlit, trace } from './japan-network.mjs'
import { readFeed, url, sid } from './toei-static.mjs'
import fs from 'node:fs'
export async function toeiNetwork() {
  const download = await fetch(url)
  if (!download.ok) throw Error('Toei timetable ' + download.status)
  const bytes = new Uint8Array(await download.arrayBuffer())
  const feed = readFeed(bytes)
  fs.writeFileSync('local/toei.zip', bytes)
  const [stationData, tracks] = await mlit('東京都')
  const families = [
    '',
    '1号線浅草線',
    '6号線三田線',
    '10号線新宿線',
    '12号線大江戸線',
    '日暮里・舎人ライナー',
    '荒川線',
  ]
  const stops = {},
    lines = {},
    interchange = [],
    names = new Map()
  for (const r of feed.stations) {
    const id = sid(r.stop_id),
      line = r.stop_id[0],
      name = r.stop_name
    const platforms = stationData.filter((s) => s.line === families[line] && s.name === name)
    if (!platforms.length) throw Error('No alignment for ' + name)
    const path = platforms[0].path
    const p = path[0].map((x, i) => (x + path.at(-1)[i]) / 2)
    stops[id] = { name, p, code: r.stop_code, zone: r.zone_id, platforms }
    ;(lines[feed.routes[line].line] ??= []).push(id)
    if (names.has(name)) interchange.push([names.get(name), id])
    names.set(name, id)
  }
  for (const ids of Object.values(lines)) ids.sort()
  lines[feed.routes[4].line].unshift('JT429')
  interchange.push(['JT115', 'JT309'])
  const edges = trace(tracks, lines, stops)
  for (const s of Object.values(stops)) delete s.platforms
  return { stops, lines, edges, interchange }
}
