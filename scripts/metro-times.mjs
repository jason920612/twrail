import { parse } from 'csv-parse/sync'
import { metroLines } from '../src/metro.js'

export const timingURL =
  'https://data.taipei/api/frontstage/tpeod/dataset/resource.download?rid=c32998fa-c9b2-4324-9016-e19fbe0815f1'
export function metroTimes(network, csv) {
  const rows = parse(csv, { columns: true, skip_empty_lines: true, bom: true })
  const clean = (s) => s.replace(/^捷運/, '').replace(/站$/, '').replace(/臺/g, '台').trim()
  const names = new Map()
  for (const line of metroLines) {
    const ids = network.lines[line]
    for (let i = 1; i < ids.length; i++) {
      for (const [a, b] of [
        [ids[i - 1], ids[i]],
        [ids[i], ids[i - 1]],
      ]) {
        const pair = [a, b].map((k) => clean(network.stops[k].name)).join('|')
        names.set(pair, [a, b])
      }
    }
  }
  const times = {},
    dwell = {},
    lines = new Map()
  for (const x of rows) {
    const pair = names.get([x.stationA, x.stationB].map(clean).join('|'))
    if (!pair) continue
    const [a, b] = pair
    const travel = +x.traveltime,
      stop = +x.stoptime
    if (!(travel >= 30 && travel <= 600 && stop >= 0 && stop <= 120)) throw Error('Invalid station timing')
    const key = a + '-' + b
    times[key] ??= travel
    if (!lines.has(x.stationbus)) lines.set(x.stationbus, [])
    lines.get(x.stationbus).push({ a, b, stop })
  }
  for (const rows of lines.values()) {
    const stops = new Map(rows.map((x) => [x.a, x.stop]))
    for (const { a, b } of rows)
      for (const [from, to] of [
        [a, b],
        [b, a],
      ])
        if (stops.get(from)) dwell[from + '-' + to] ??= stops.get(from)
  }
  const directed = {}
  for (const [a, b] of names.values()) {
    const travel = times[a + '-' + b] ?? times[b + '-' + a]
    if (travel) directed[a + '-' + b] = travel
  }
  return { travel: directed, dwell }
}
export async function downloadTimes(net) {
  const res = await fetch(timingURL, { signal: AbortSignal.timeout(12000) })
  if (!res.ok) throw Error('Metro timing HTTP ' + res.status)
  const data = metroTimes(net, new TextDecoder('big5').decode(await res.arrayBuffer()))
  for (const line of metroLines) {
    const ids = net.lines[line]
    for (let i = 1; i < ids.length; i++)
      if (!data.travel[ids[i - 1] + '-' + ids[i]]) throw Error('Incomplete metro timing table')
  }
  return data
}
