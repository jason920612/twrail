import { profiles, inferCalls } from './quantized.js'
import { applyBias } from './precision.js'
import { predictNext } from './model.js'
export const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
export const distance = (a, b) =>
  Math.hypot((a[0] - b[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 111320)
export const hh = (t) => new Date(((Math.floor(t) % 86400) + 86400) * 1000).toISOString().slice(11, 19)
export const localTime = (ms, jp) => (ms / 1000 + (jp ? 9 : 8) * 3600) % 86400
export function geometry(net) {
  const adj = {},
    cache = new Map()
  for (const k in net.edges) {
    const [a, b] = k.split('-'),
      path = net.edges[k]
    let len = 0
    path.slice(1).forEach((p, i) => (len += distance(p, path[i])))
    ;(adj[a] ??= []).push({ b, path, len })
    ;(adj[b] ??= []).push({ b: a, path: path.slice().reverse(), len })
  }
  function route(a, b, coast = false) {
    const key = [a, b, coast].join()
    if (cache.has(key)) return cache.get(key)
    const queue = new Map([[a, 0]]),
      prev = {},
      done = new Set()
    while (queue.size) {
      let u,
        min = Infinity
      for (const [k, d] of queue)
        if (d < min) {
          u = k
          min = d
        }
      if (u === b) break
      queue.delete(u)
      done.add(u)
      for (const e of adj[u] || []) {
        const cost = min + e.len * ((coast && e.b === '3140') || (!coast && e.b === '2110') ? 4 : 1)
        if (!done.has(e.b) && cost < (queue.get(e.b) ?? Infinity)) {
          queue.set(e.b, cost)
          prev[e.b] = { u, ...e }
        }
      }
    }
    let p = b,
      points = [net.stops[b].p],
      sections = []
    while (prev[p]) {
      const { path, u } = prev[p]
      points = path.slice(0, -1).concat(points)
      sections.unshift(u + '-' + p)
      p = u
    }
    if (p !== a) points.unshift(net.stops[a].p)
    const arc = [0]
    for (let i = 1; i < points.length; i++) arc.push(arc[i - 1] + distance(points[i - 1], points[i]))
    const path = { points, arc, len: arc.at(-1), sections }
    cache.set(key, path)
    return path
  }
  route.transfers = new Map()
  for (const [a, b] of Object.entries(net.transfers || {})) {
    if (!net.stops[a] || !net.stops[b]) continue
    route.transfers.set(a, b)
    route.transfers.set(b, a)
  }
  return route
}
export function point(path, d) {
  const { points, arc, len } = path
  if (len === 0) return points[0]
  d = clamp(d, 0, len)
  let i = 1
  while (i < arc.length - 1 && arc[i] < d) i++
  const f = (d - arc[i - 1]) / (arc[i] - arc[i - 1] || 1)
  return points[i].map((x, j) => points[i - 1][j] + (x - points[i - 1][j]) * f)
}
export function buildTrips(data, jp, net, route, core) {
  return applyBias(rawTrips(data, jp, net, route, core), data.bias).concat(jp ? [] : data.metro || [])
}
function rawTrips(data, jp, net, route, core) {
  const rows = data.snap?.rows || data.snap?.prior || [],
    byId = new Map(rows.map((t) => [t.id, t]))
  if (!jp) {
    const refs = profiles(data.trains)
    const service = data.trains.map((t) => {
      const live = byId.get(t.id),
        delay = clamp(+live?.delay || 0, 0, 240)
      const state = data.delayState?.[t.id]
      if (
        state &&
        data.when >= state.at &&
        data.when - state.at < 5400000 &&
        t.calls[state.index]?.[0] === state.station &&
        (!live?.station || (live.station === state.station && live.delay === state.minute))
      ) {
        const { calls, bounds } = inferCalls(t, state, refs, core, data.when)
        return {
          ...t,
          calls,
          bounds,
          quantized: { n: state.count, minute: state.minute, station: state.station },
          delay: Math.round(state.center / 60),
          observed: live?.station,
          cars: t.kind === '新自強' ? 12 : 8,
        }
      }
      const calls = t.calls.map(([s, a, d]) => [s, a + Math.round(delay * 60), d + Math.round(delay * 60)])
      for (let i = 1; i < calls.length; i++) {
        const [s, a, d] = calls[i],
          [u, , depart] = calls[i - 1]
        const m = data.model.sections['TRA:' + u + '-' + s]
        if (m && a > depart && a - depart <= 14400) {
          const diff = core.forecast(a - depart, m.value, Math.min(100, m.n), 0) - (a - depart)
          for (let j = i; j < calls.length; j++) {
            calls[j][1] += diff
            calls[j][2] += diff
          }
        }
      }
      return {
        ...t,
        calls,
        delay: Math.round(delay),
        observed: live?.station,
        cars: t.kind === '新自強' ? 12 : 8,
      }
    })
    return propagate(service, data.trains, core, data.calibrated ? localTime(data.calibrated, false) : 0)
  }
  const now = localTime(data.snap?.at || Date.now(), true)
  return rows.map((t) => {
    const line = net.lines[t.line || 'JR 京都線']
    let order = t.dir === 1 ? line : line.slice().reverse()
    if (line[0] === line.at(-1)) order = order.slice(0, -1).concat(order)
    const start = t.station || (order[order.indexOf(t.a) + 1] === t.b ? t.a : t.b),
      idx = order.indexOf(start)
    const duration = (a, b) => {
      const section = data.model.sections[t.kind + ':' + a + '-' + b]
      return core.forecast(
        Math.max(60, Math.round(route(a, b).len / 20)),
        section?.value || 0,
        Math.min(100, section?.n || 0),
        0,
      )
    }
    let clock = now - (t.station ? 15 : duration(start, order[idx + 1]) / 2 + 30)
    const calls = order.slice(idx, idx + line.length).map((s, i, list) => {
      if (i) clock += duration(list[i - 1], s) + 30
      return [s, Math.round(clock), Math.round(clock) + 30]
    })
    if (calls.length === 1) calls.unshift([order[idx - 1], clock - 125, clock - 120])
    const prediction = predictNext(data.model, t, start, order.slice(idx + 1, idx + 6))
    return { ...t, cars: t.cars || 8, calls, observed: t.station, prediction }
  })
}
export function locate(t, now, route, core) {
  const c = t.calls
  if (now < c[0][1] || now > c.at(-1)[2]) return
  let i = 0
  while (i < c.length - 2 && now >= c[i + 1][1]) i++
  const [a, , dep] = c[i],
    [b, arr] = c[i + 1],
    path = route(a, b, t.coast)
  const dur = clamp(arr - dep, 1, 90000),
    elapsed = clamp(now - dep, 0, dur)

  const phase =
    dur <= 9000
      ? core.progress(Math.round(elapsed * 10), dur * 10)
      : core.progress(Math.round(elapsed), dur)
  const f = core.motion(phase) / 10000
  const speed = ((path.len / dur) * Math.min(1, elapsed / dur / 0.15, (dur - elapsed) / dur / 0.15)) / 0.85
  return pose(t, route, i, path.len * f, speed)
}
export function pose(t, route, i, d, speed) {
  const [a] = t.calls[i],
    [b] = t.calls[i + 1],
    path = route(a, b, t.coast)
  function sample(offset) {
    let j = i,
      p = path,
      x = d + offset
    while (x < 0 && j > 0) {
      j--
      p = route(t.calls[j][0], t.calls[j + 1][0], t.coast)
      x += p.len
    }
    while (x > p.len && j < t.calls.length - 2) {
      x -= p.len
      j++
      p = route(t.calls[j][0], t.calls[j + 1][0], t.coast)
    }
    if (x < 0 && p.len > 0) {
      const near = point(p, Math.min(20, p.len))
      return p.points[0].map((v, k) => v + ((near[k] - v) * x) / Math.min(20, p.len))
    }
    return point(p, x)
  }
  const p = sample(0),
    q = sample(10),
    r = sample(-10)
  return {
    t,
    i,
    a,
    b,
    d,
    path,
    speed,
    p,
    sample,
    bearing: (Math.atan2((q[0] - r[0]) * Math.cos((p[1] * Math.PI) / 180), q[1] - r[1]) * 180) / Math.PI,
  }
}
// Timetable scan with up to two changes, maintaining attainable arrivals per station.
export function plans(trains, from, to, now, route, core, walk = 300) {
  const results = [],
    seen = new Set()
  let state = new Map([[from, { arrival: now, legs: [], price: 0 }]])
  for (let round = 0; round < 3; round++) {
    const next = new Map()
    for (const t of trains) {
      let boarded
      for (const [s, arr, dep] of t.calls) {
        if (boarded) {
          const { origin, start, prev } = boarded
          if (arr > start) {
            const price =
              prev.price +
              Math.max(
                15,
                Math.round((route(origin, s, t.coast).len / 1000) * (t.kind.startsWith('區') ? 1.72 : 2.8)),
              )
            const item = {
              arrival: arr,
              price,
              legs: [
                ...prev.legs,
                {
                  id: t.id,
                  kind: t.kind,
                  origin,
                  walkFrom: prev.legs.length && prev.legs.at(-1).s !== origin ? prev.legs.at(-1).s : null,
                  s,
                  start,
                  arr,
                  chance: round
                    ? core.transfer(clamp(Math.floor(start - prev.arrival), 0, 86400), walk, 180)
                    : 100,
                },
              ],
            }
            if (s === to && !seen.has(t.id)) {
              results.push(item)
              seen.add(t.id)
            }
            if (!next.has(s) || next.get(s).arrival > arr) next.set(s, item)
          }
        }
        const other = route.transfers?.get(s)
        const candidates = [state.get(s), round && other ? state.get(other) : null]
          .filter(Boolean)
          .sort((a, b) => a.arrival - b.arrival)
        const prev = candidates.find((v) => !v.legs.some((l) => l.id === t.id))
        if (
          !boarded &&
          prev &&
          dep >= prev.arrival + (round ? walk : 0) &&
          !prev.legs.some((l) => l.id === t.id)
        )
          boarded = { origin: s, start: dep, prev }
      }
    }
    state = next
  }
  return results.sort((a, b) => a.arrival - b.arrival)
}

// Retain the scheduled order for consecutive stops with no planned overtake.
// A late leading service may hold the following train. A direct report wins.
export function propagate(service, baseline, core, since = 0) {
  const events = []
  service.forEach((t, k) =>
    t.calls.slice(1).forEach(([s], i) => {
      const [u, , start] = baseline[k].calls[i],
        end = baseline[k].calls[i + 1][1]
      if (start >= 0 && t.calls[i + 1][1] >= since && (!since || start < since + 5400))
        events.push({ t, i, key: u + '-' + s, start, end })
    }),
  )
  const ahead = new Map()
  for (const event of events.sort((a, b) => a.start - b.start)) {
    const { t, i, key, start, end } = event,
      prev = ahead.get(key)
    if (prev && prev.end < end && start - prev.start < 1200 && !t.observed && prev.actual > prev.end) {
      const arrival = t.calls[i + 1][1]
      const hold = core.headway(arrival, prev.actual, Math.min(75, end - prev.end)) - arrival
      if (hold > 0 && hold <= 900) {
        for (let j = i + 1; j < t.calls.length; j++) {
          t.calls[j][1] += hold
          t.calls[j][2] += hold
          if (t.bounds) t.bounds[j] = t.bounds[j].map((x) => x + hold)
        }
        t.constraint = { leader: prev.id, seconds: (t.constraint?.seconds || 0) + hold }
      }
    }
    ahead.set(key, { start, end, actual: t.calls[i + 1][1], id: t.id })
  }
  return service
}
