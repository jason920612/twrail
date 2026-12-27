import { standardFare } from './hsr.js'

// Interchange links are for passengers only, never for rolling stock.
export function interchanges(net) {
  const groups = new Map()
  for (const [a, b] of [...Object.entries(net.transfers || {}), ...(net.interchange || [])]) {
    if (!net.stops[a] || !net.stops[b]) continue
    const members = new Set([a, b, ...(groups.get(a) || []), ...(groups.get(b) || [])])
    for (const s of members)
      groups.set(
        s,
        [...members].filter((x) => x !== s),
      )
  }
  return groups
}
function tokyoFare(route, a, b) {
  const zone = (s) => (s.startsWith('JT6') ? '600' : s.slice(2))
  return route.toeiFares?.[zone(a) + '-' + zone(b)]
}
function priceFor(t, a, b, route, km) {
  if (t.toei) return tokyoFare(route, a, b)
  if (t.hsr) return standardFare(route.fares, a, b)

  if (t.metro) return Math.min(65, Math.max(20, Math.ceil(km / 3) * 5 + 10))
  return Math.max(15, Math.round(km * (t.kind.startsWith('區') ? 1.72 : 2.8)))
}
function retain(labels, station, item) {
  const list = labels.get(station) || []
  if (list.some((x) => x.arrival <= item.arrival && x.price <= item.price)) return
  labels.set(station, [...list.filter((x) => x.arrival < item.arrival || x.price < item.price), item])
}
// Search each boarding count separately. A later but cheaper train can be
// preferable for a connection and must survive into the following round.
export function plans(trains, from, to, now, route, core, walk = 300) {
  const destinations = new Set([to, ...(route.transfers?.get(to) || [])])
  if (destinations.has(from)) return []
  const results = new Map(),
    distances = new Map()
  let state = new Map([[from, [{ arrival: now, legs: [], price: 0 }]]])
  for (let round = 0; round < 3; round++) {
    const next = new Map()
    for (const t of trains) {
      if (t.calls.at(-1)[1] < now) continue
      const boards = []
      let km = distances.get(t)
      if (!km) {
        km = [0]
        for (let i = 1; i < t.calls.length; i++)
          km.push(km[i - 1] + (t.hsr ? 0 : route(t.calls[i - 1][0], t.calls[i][0], t.coast).len / 1000))
        distances.set(t, km)
      }
      for (const [index, [s, arr, dep]] of t.calls.entries()) {
        if (boards.length && (!t.toei || t.calls[index][5] !== 1)) {
          let best
          for (const board of boards) {
            const { origin, start, prev, walkFrom } = board
            if (arr <= start || prev.legs.some((l) => l.origin === s || l.s === s)) continue
            const prior = prev.legs.at(-1)
            const subway = t.toei && t.number <= 4
            const startZone = subway && prior?.subway ? prior.startZone : origin
            const totalFare = subway ? tokyoFare(route, startZone, s) : null
            const fare =
              totalFare != null
                ? totalFare - (prior?.subway ? prior.totalFare || 0 : 0)
                : priceFor(t, origin, s, route, km[index] - board.km)
            const price = prev.price + (fare || 0)
            if (best && best.price <= price) continue
            const leg = {
              id: t.id,
              line: t.line,
              boardingSequence: board.sequence,
              arrivalSequence: t.toei ? t.calls[index][3] : undefined,
              via: t.calls.slice(board.index, index + 1).map((c) => c[0]),
              kind: t.kind,
              origin,
              walkFrom,
              s,
              start,
              arr,
              fare,
              subway,
              startZone,
              totalFare,
              chance: round
                ? core.transfer(Math.min(86400, Math.floor(start - prev.arrival)), walk, 180)
                : 100,
            }
            best = { arrival: arr, price, legs: [...prev.legs, leg] }
          }
          if (best) {
            if (destinations.has(s)) {
              const item = { ...best, arrival: arr + (s === to ? 0 : walk), walkTo: s === to ? null : to }
              const key = t.id + '-' + s + '-' + round
              const old = results.get(key)
              if (!old || old.price > item.price) results.set(key, item)
            } else retain(next, s, best)
          }
        }
        if (destinations.has(s) || (t.toei && t.calls[index][4] === 1)) continue
        const sources = [s, ...(route.transfers?.get(s) || [])]
        for (const source of sources) {
          const time = round || source !== s ? walk : 0
          for (const prev of state.get(source) || []) {
            if (dep < prev.arrival + time || prev.legs.some((l) => l.id === t.id)) continue
            boards.push({
              km: km[index],
              index,
              sequence: t.toei ? t.calls[index][3] : undefined,
              origin: s,
              start: dep,
              prev,
              walkFrom: s === source ? null : source,
            })
          }
        }
      }
    }
    state = next
  }
  const unique = new Map()
  for (const item of results.values()) {
    const key = item.legs.map((l) => [l.id, l.origin, l.s].join(':')).join('/')
    unique.set(key, item)
  }
  return [...unique.values()].sort(
    (a, b) => a.arrival - b.arrival || a.legs.length - b.legs.length || a.price - b.price,
  )
}
