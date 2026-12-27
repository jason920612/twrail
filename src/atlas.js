import { atlasEdge, distance } from './engine.js'

const hubs =
  '札幌 青森 盛岡 仙台 秋田 山形 福島 水戸 宇都宮 高崎 大宮 千葉 東京 横浜 新潟 富山 金沢 福井 甲府 長野 岐阜 静岡 名古屋 津 米原 京都 大阪 姫路 奈良 和歌山 鳥取 松江 岡山 広島 新山口 徳島 高松 松山 高知 博多 佐賀 長崎 熊本 大分 宮崎 鹿児島中央 那覇空港'.split(
    ' ',
  )
export function atlasIndex(net, core) {
  const stations = {},
    areas = {},
    adj = {},
    lengths = {}
  for (const [id, s] of Object.entries(net.stops)) (stations[s.pref] ??= []).push(id)
  for (const [key, p] of Object.entries(net.edges)) {
    let m = 0
    for (let i = 1; i < p.length; i++) m += distance(p[i - 1], p[i])
    lengths[key] = Math.max(1, Math.round(m))
  }
  for (const [line, ids] of Object.entries(net.lines)) {
    const family = net.families[line],
      fast = family.includes('新幹線')
    for (const pref of new Set(ids.map((s) => net.stops[s].pref))) (areas[pref] ??= []).push(line)
    for (let i = 1; i < ids.length; i++) {
      const a = ids[i - 1],
        b = ids[i],
        key = atlasEdge(net, a, b, line),
        metres = lengths[key]
      const seconds = core.atlasRun(metres, +fast)
      ;(adj[a] ??= []).push({ b, line, family, seconds, metres, key })
      ;(adj[b] ??= []).push({ b: a, line, family, seconds, metres, key })
    }
  }
  const hub = {}
  for (const [pref, ids] of Object.entries(stations)) {
    ids.sort((a, b) => adj[b].length - adj[a].length)
    hub[pref] = ids.find((s) => net.stops[s].name === hubs[pref - 1]) ?? ids[0]
    ids.sort((a, b) => net.stops[a].name.localeCompare(net.stops[b].name, 'ja'))
  }
  return { stations, areas, adj, hub }
}

// The state includes the incoming railway so a transfer penalty never
// discards a slightly later arrival that can stay on the same line.
export function atlasPlan(index, from, to, transfer = 300, fewest = false) {
  if (!index.adj[from] || !index.adj[to] || from === to) return
  const heap = [],
    best = new Map()
  function push(x) {
    const k = x.id + '|' + x.family
    if ((best.get(k) ?? Infinity) <= x.cost) return
    best.set(k, x.cost)
    let i = heap.length
    while (i && heap[(i - 1) >> 1].cost > x.cost) {
      heap[i] = heap[(i - 1) >> 1]
      i = (i - 1) >> 1
    }
    heap[i] = x
  }
  function pop() {
    const x = heap[0],
      last = heap.pop()
    if (heap.length) {
      let i = 0,
        j = 1
      while (j < heap.length) {
        if (heap[j + 1]?.cost < heap[j].cost) j++
        if (heap[j].cost >= last.cost) break
        heap[i] = heap[j]
        i = j
        j = 2 * i + 1
      }
      heap[i] = last
    }
    return x
  }
  push({ id: from, family: '', cost: 0 })
  while (heap.length) {
    let x = pop()
    if (x.cost > best.get(x.id + '|' + x.family)) continue
    if (x.id === to) {
      const steps = []
      while (x.prev) {
        steps.unshift({ ...x.edge, a: x.prev.id })
        x = x.prev
      }
      const legs = []
      let metres = 0,
        seconds = 0
      for (const e of steps) {
        const last = legs.at(-1)
        if (last?.family !== e.family) {
          if (last) seconds += transfer
          legs.push({ family: e.family, ids: [e.a] })
        } else seconds += 30
        legs.at(-1).ids.push(e.b)
        metres += e.metres
        seconds += e.seconds
      }
      return { steps, legs, metres, seconds }
    }
    for (const e of index.adj[x.id]) {
      const change = x.family && x.family !== e.family
      const extra = change ? transfer + (fewest ? 1e8 : 0) : x.family ? 30 : 0
      push({ id: e.b, family: e.family, cost: x.cost + e.seconds + extra, prev: x, edge: e })
    }
  }
}

// Deterministic demonstration services. Anchor one train per direction
// near each prefecture without inventing a public timetable or live feed.
export function atlasTrips(net, index, pref, now, selected) {
  const trips = []
  const lines = selected ? [selected] : index.areas[pref]
  for (const line of lines) {
    const ids = net.lines[line],
      fast = line.includes('新幹線')
    if (!ids) continue
    for (const reverse of [false, true]) {
      const path = reverse ? ids.slice().reverse() : ids
      const local = path.map((s, i) => (net.stops[s].pref == pref ? i : -1)).filter((i) => i >= 0)
      const n = index.areas[pref].indexOf(line) + 1
      const hub = path.indexOf(index.hub[pref])
      const anchor = hub >= 0 ? hub : (local[Math.floor(local.length / 2)] ?? Math.floor(path.length / 2))
      let clock = 0
      const calls = path.map((s, i) => {
        if (i) clock += index.adj[path[i - 1]].find((e) => e.line === line && e.b === s).seconds
        const arrival = clock
        clock += 30
        return [s, arrival, clock]
      })
      const i = Math.min(anchor, path.length - 2)
      const duration = calls[i + 1][1] - calls[i][2]
      const offset = Math.min(35, Math.floor(duration * (0.2 + ((n * 31 + (reverse ? 19 : 0)) % 60) / 100)))
      const elapsed = anchor === path.length - 1 ? duration - offset : offset
      const shift = Math.floor(now) - calls[i][2] - elapsed
      for (const c of calls) {
        c[1] += shift
        c[2] += shift
      }
      trips.push({
        id: '模' + pref + '·' + n + (reverse ? 'B' : 'A'),
        line,
        kind: fast ? '模擬新幹線' : '模擬普通',
        calls,
        delay: 0,
        cars: line.includes('沖縄都市モノレール') ? 2 : fast ? 12 : 4,
        simulation: true,
        dest: net.stops[path.at(-1)].name,
      })
    }
  }
  return trips
}
