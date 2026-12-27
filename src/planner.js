import { trainLabel } from './train-identity.js'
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
// Never promise a later boarding time. For an upcoming stop, allow
// additional time when a live motion estimate trails the published ETA.
export function passengerArrival(t, index) {
  const call = t.calls[index]
  const projected = t.motion?.[index]?.[1]
  return t.toei && call[3] > t.reportSequence && Number.isFinite(projected)
    ? Math.max(call[1], projected)
    : call[1]
}
// A later inferred movement never extends a passenger boarding deadline.
export function boardingDeadline(t, index) {
  const departure = t.calls[index][2]
  if (t.startForecast) return Math.min(departure, t.startForecast.deadlines[index])
  if (index > 0 && (t.directShift || t.approachShift))
    return departure - (t.directShift || 0) - (t.approachShift || 0)
  return index > 0 && t.stationShift > 0 ? departure - t.stationShift : departure
}
export function passedStop(t, call, index) {
  if (t.toei) return call[3] < t.reportSequence
  const first = t.quantized?.firstAvailable
  if (!first) return false
  const i = index ?? t.calls.indexOf(call)
  return i >= 0 && i < first
}
// These are scheduling buffers, not calibrated on-time probabilities.
export function timingBuffer(train, index, early = false) {
  const bounds = train?.bounds?.[index]
  const arrival = train?.calls?.[index]?.[1]
  const buffers = early && train?.departureMargins ? train.departureMargins : train?.margins
  const value = bounds ? (early ? arrival - bounds[0] : bounds[1] - arrival) : buffers?.[index]
  const base = Number.isFinite(value) ? Math.min(3600, Math.max(0, Math.ceil(value))) : 90
  if (!early && train?.startReserve?.[index]) return Math.max(base, train.startReserve[index])
  const learned = train?.metro && train.metroBuffers?.[index]
  if (learned) return Math.min(3600, Math.max(base, learned[early ? 'early' : 'late'] || 0))
  const call = train?.calls?.[index]
  if (!call || !train.toei || !(call[3] > train.reportSequence) || !train.transferProfile) return base
  const lead = (early ? call[2] : passengerArrival(train, index)) - train.sourceSecond
  if (!(lead > 0 && lead <= 300)) return base
  return Math.min(3600, Math.max(base, train.transferProfile[early ? 'early' : 'late'] || 0))
}
export function connection(core, gap, walk, late, early) {
  const slack = Math.floor(gap) - walk
  const margin = core.connectionMargin(
    Math.max(-86400, Math.min(86400, Math.floor(gap))),
    walk,
    late,
    early,
  )
  return { slack, margin, reserve: late + early }
}
function retain(labels, station, item, robust) {
  const list = labels.get(station) || []
  const dominates = (a, b) =>
    a.arrival <= b.arrival &&
    a.price <= b.price &&
    (!robust ||
      (a.exposure <= b.exposure && a.deficit <= b.deficit && a.arrival + a.late <= b.arrival + b.late))
  if (list.some((x) => dominates(x, item))) return
  labels.set(station, [...list.filter((x) => !dominates(item, x)), item])
}
// Search each boarding count separately. A later but cheaper train can be
// preferable for a connection and must survive into the following round.
export function plans(trains, from, to, now, route, core, walk = 300, robust = false, firstWalk = false) {
  const destinations = new Set([to, ...(route.transfers?.get(to) || [])])
  if (destinations.has(from)) return []
  const results = new Map(),
    distances = new Map()
  let state = new Map([[from, [{ arrival: now, legs: [], price: 0, deficit: 0, late: 0, exposure: 0 }]]])
  const better = (a, b) =>
    robust && a.exposure !== b.exposure
      ? a.exposure < b.exposure
      : robust && a.deficit !== b.deficit
        ? a.deficit < b.deficit
        : a.price < b.price
  for (let round = 0; round < 3; round++) {
    const next = new Map()
    for (const t of trains) {
      if (passengerArrival(t, t.calls.length - 1) < now) continue
      const info = route.notices?.forTrain(t)
      if (info?.cancelled) continue
      const boards = []
      let km = distances.get(t)
      if (!km) {
        km = [0]
        for (let i = 1; i < t.calls.length; i++)
          km.push(
            km[i - 1] + (t.hsr ? 0 : route(t.calls[i - 1][0], t.calls[i][0], t.coast, t.line).len / 1000),
          )
        distances.set(t, km)
      }
      for (const [index, [s, published]] of t.calls.entries()) {
        const dep = boardingDeadline(t, index)
        if (passedStop(t, t.calls[index], index)) continue
        const arr = passengerArrival(t, index)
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
            const deficit = board.deficit
            const notices = info?.segment(board.index, index)
            const exposure =
              notices?.reduce((level, item) => Math.max(level, item.level), prev.exposure) ?? prev.exposure
            if (best && !better({ price, deficit, exposure }, best)) continue
            const late = timingBuffer(t, index)
            const leg = {
              id: t.id,
              trainLabel: trainLabel(t),
              line: t.line,
              boardingSequence: board.sequence,
              arrivalSequence: t.toei ? t.calls[index][3] : undefined,
              via: t.calls.slice(board.index, index + 1).map((c) => c[0]),
              kind: t.jrService || t.kind,
              origin,
              walkFrom,
              s,
              start,
              arr,
              published,
              fare,
              subway,
              startZone,
              totalFare,
              late,
              startReserve: !t.metro && !!t.startReserve?.[index],
              notices,
              dwellCut: t.quantized?.dwellCuts?.[board.index],
              early: board.early,
              boarding: board.boarding,
              connection: board.connection,
              chance: round
                ? core.transfer(
                    Math.min(86400, Math.floor(start - prev.arrival)),
                    walk,
                    Math.max(1, Math.min(3600, board.connection.reserve)),
                  )
                : 100,
            }
            best = { arrival: arr, price, late, deficit, exposure, legs: [...prev.legs, leg] }
          }
          if (best) {
            if (destinations.has(s)) {
              const item = { ...best, arrival: arr + (s === to ? 0 : walk), walkTo: s === to ? null : to }
              const key = t.id + '-' + s + '-' + round
              const old = results.get(key)
              if (!old || better(item, old)) results.set(key, item)
            } else retain(next, s, best, robust)
          }
        }
        if (destinations.has(s) || (t.toei && t.calls[index][4] === 1)) continue
        const sources = [s, ...(route.transfers?.get(s) || [])]
        for (const source of sources) {
          const time = round || firstWalk || source !== s ? walk : 0
          for (const prev of state.get(source) || []) {
            if (dep < prev.arrival + time || prev.legs.some((l) => l.id === t.id)) continue
            const early = timingBuffer(t, index, true)
            const initial = !round && !firstWalk && source === s
            const link = connection(core, dep - prev.arrival, time, prev.late, early)
            boards.push({
              early,
              boarding: initial ? link : null,
              connection: initial ? null : link,
              deficit: Math.max(prev.deficit, -link.margin),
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
    (a, b) =>
      (robust ? a.exposure - b.exposure : 0) ||
      (robust ? a.deficit - b.deficit : 0) ||
      a.arrival - b.arrival ||
      a.legs.length - b.legs.length ||
      a.price - b.price,
  )
}
