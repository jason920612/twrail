const corridors = {
  西部幹線: ['縱貫線北段', '山線', '縱貫線南段', '屏東線'],
  '西部幹線(海線)': ['海線'],
  東部幹線: ['宜蘭線', '北迴線', '臺東線'],
  '蘇澳新-蘇澳': ['宜蘭線'],
}
const normal = (s) => s.replace(/台/g, '臺').replace(/[\s站]/g, '')
const key = (a, b) => (a < b ? a + '-' + b : b + '-' + a)
const edges = (ids) => ids.slice(1).map((s, i) => key(ids[i], s))
function corridorEdges(item, net) {
  const name = item.corridor.replace(/\s/g, '')
  const lines = corridors[name] || [name]
  const ids = lines.flatMap((l) => net.lines[l] || [])
  const all = lines.flatMap((l) => edges(net.lines[l] || []))
  if (name === '蘇澳新-蘇澳') return [key('7120', '7130')]
  const pair = normal(item.range || '').split(/[-－~～至—→↔]/)
  if (pair.length !== 2 || !pair[0] || !pair[1]) return all
  const [a, b] = pair.map((n) => ids.find((s) => normal(net.stops[s].name) === n))
  if (!a || !b || a === b) return all
  // Corridor lists are not always in the same direction. Trace only
  // within the declared corridor to avoid jumping to the coast branch.
  const queue = [[a, []]],
    seen = new Set([a])
  for (const [s, path] of queue) {
    for (const k of all) {
      const [l, r] = k.split('-')
      const next = s === l ? r : s === r ? l : null
      if (!next || seen.has(next)) continue
      if (next === b) return [...path, k]
      seen.add(next)
      queue.push([next, [...path, k]])
    }
  }
  return all
}
function matches(sel, t) {
  return (
    (!sel.agency || sel.agency === 'toei') &&
    (!sel.route || String(t.number) === String(sel.route)) &&
    (!sel.trip || t.id.replace('⁻', '') === sel.trip) &&
    (!sel.day || sel.day === t.day) &&
    (sel.direction == null || +sel.direction === t.direction) &&
    (sel.type == null || +sel.type === t.routeType)
  )
}
export function noticeIndex(items, net, route, trips) {
  if (!items?.length) return null
  const tracks = new Map(),
    stops = new Map(),
    cache = new WeakMap()
  const sources = items.map((item) => ({
    item,
    edges: item.corridor ? new Set(corridorEdges(item, net)) : null,
  }))
  const add = (map, k, n) => map.set(k, Math.max(map.get(k) || 0, n))
  for (const { item, edges } of sources) if (edges) for (const k of edges) add(tracks, k, item.level)
  function forTrain(t) {
    if (cache.has(t)) return cache.get(t)
    const hits = []
    let cancelled = false
    for (const { item, edges } of sources) {
      if (edges) {
        if (t.hsr || t.metro || t.toei) continue
        for (let i = 1; i < t.calls.length; i++) {
          if (
            route(t.calls[i - 1][0], t.calls[i][0], t.coast).sections.some((s) =>
              edges.has(key(...s.split('-'))),
            )
          )
            hits.push({ from: i - 1, to: i, item })
        }
      } else if (t.toei) {
        for (const sel of item.selectors || []) {
          if (!matches(sel, t)) continue
          if (sel.stop) {
            t.calls.forEach(([s], i) => {
              if (s === sel.stop) {
                hits.push({ from: i, to: i, item })
                add(stops, s, item.level)
              }
            })
          } else {
            hits.push({ from: 0, to: t.calls.length - 1, item })
            if (sel.trip && item.effect === 'NO_SERVICE') cancelled = true
            if (sel.route || sel.trip)
              for (let i = 1; i < t.calls.length; i++) {
                for (const k of route(t.calls[i - 1][0], t.calls[i][0]).sections)
                  add(tracks, key(...k.split('-')), item.level)
              }
          }
        }
      }
    }
    const segment = (a, b) => [
      ...new Set(
        hits
          .filter((h) => (h.from === h.to ? h.from >= a && h.from <= b : h.from < b && h.to > a))
          .map((h) => h.item),
      ),
    ]
    const info = { cancelled, segment, all: segment(0, t.calls.length - 1) }
    cache.set(t, info)
    return info
  }
  for (const t of trips) forTrain(t)
  const paths = []
  for (const [edge, level] of tracks) {
    const [a, b] = edge.split('-')
    const points = net.edges[edge] || net.edges[b + '-' + a]
    if (points) paths.push({ points, level })
  }
  return {
    forTrain,
    paths,
    stations: [...stops].map(([s, level]) => ({ point: net.stops[s].p, level })),
    items,
  }
}
