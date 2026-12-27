import { trainPath } from './tracks.js'
import { applyStationSpan, stationMotion } from './jr-station.js'
import { motionTimes } from './toei.js'
import { metroLines } from './metro.js'
import { japanPath } from './japan.js'
import { patternCalls } from './jr-service.js'
import { interchanges } from './planner.js'
export { plans } from './planner.js'
import { profiles, inferCalls } from './quantized.js'
import { applyStart } from './tra-start.js'
import { scaledTraffic } from './tra-traffic.js'
import { applyBias, biasGroup } from './precision.js'
import { predictNext } from './model.js'
export const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
export const distance = (a, b) =>
  Math.hypot((a[0] - b[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 111320)
export const hh = (t) => new Date(((Math.floor(t) % 86400) + 86400) * 1000).toISOString().slice(11, 19)
export const localTime = (ms, jp) => (ms / 1000 + (jp ? 9 : 8) * 3600) % 86400
export function atlasEdge(net, a, b, line) {
  const key = a < b ? a + '-' + b : b + '-' + a
  return net.variants?.[net.families[line]]?.[key] ?? key
}
export function geometry(net) {
  const customVertices = new WeakSet()
  const adj = {},
    cache = new Map()
  for (const k in net.edges) {
    const [a, b] = k.split('-'),
      path = net.edges[k]
    if (net.structures?.[k]) for (const p of path.slice(1, -1)) customVertices.add(p)
    let len = 0
    path.slice(1).forEach((p, i) => (len += distance(p, path[i])))
    ;(adj[a] ??= []).push({ b, path, len, edge: k })
    ;(adj[b] ??= []).push({ b: a, path: path.slice().reverse(), len, edge: k })
  }
  function route(a, b, coast = false, line) {
    const edge = net.families && atlasEdge(net, a, b, line)
    const key = [a, b, coast, edge].join()
    if (cache.has(key)) return cache.get(key)
    // On nationwide station-to-station runs, use the actual direct
    // section even if a parallel line offers a shorter detour.
    const direct = net.families && (adj[a]?.find((e) => e.edge === edge) ?? adj[a]?.find((e) => e.b === b))
    const queue = new Map([[a, 0]]),
      prev = {},
      done = new Set()
    if (direct) prev[b] = { u: a, ...direct }
    while (!direct && queue.size) {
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
      sections = [],
      edgeKeys = []
    while (prev[p]) {
      const { path, u } = prev[p]
      // A shared station pin may be on a different line than this platform.
      points = sections.length ? path.slice(0, -1).concat(points) : path.slice()
      sections.unshift(u + '-' + p)
      edgeKeys.unshift(prev[p].edge)
      p = u
    }
    if (p !== a) points.unshift(net.stops[a].p)
    const arc = [0]
    for (let i = 1; i < points.length; i++) arc.push(arc[i - 1] + distance(points[i - 1], points[i]))
    const custom = sections.some(
      (k) => net.structures?.[k] || net.structures?.[k.split('-').reverse().join('-')],
    )
    const path = { points, arc, len: arc.at(-1), sections, edgeKeys, custom, customVertices }
    cache.set(key, path)
    return path
  }
  route.transfers = interchanges(net)
  route.fares = net.fares
  route.metroTimes = net.metroTimes
  route.metroTerminals = new Set()
  for (const line of metroLines) {
    const ids = net.lines?.[line]
    if (ids?.length > 1) {
      route.metroTerminals.add(ids[0] + '-' + ids[1])
      route.metroTerminals.add(ids.at(-1) + '-' + ids.at(-2))
    }
  }
  return route
}
export function point(path, d) {
  const { points, arc, len } = path
  if (len === 0) return points[0]
  d = clamp(d, 0, len)
  let i = 1
  let end = arc.length - 1
  while (i < end) {
    const mid = (i + end) >>> 1
    if (arc[mid] < d) i = mid + 1
    else end = mid
  }
  const f = (d - arc[i - 1]) / (arc[i] - arc[i - 1] || 1)
  return points[i].map((x, j) => points[i - 1][j] + (x - points[i - 1][j]) * f)
}
export function buildTrips(data, jp, net, route, core) {
  if (data.tokyo) {
    route.toeiFares = data.fares
    for (const t of data.trains) {
      t.motion = motionTimes(t, route, core)
      if (!data.bias) continue
      const offsets = { ...t.offsets }
      let changed = false
      for (const [s, , , seq] of t.calls) {
        const b = data.bias[biasGroup(t, s)]
        if (!b?.value || b.n < 3 || seq === t.atSequence) continue
        offsets[seq] = (offsets[seq] || 0) + b.value
        changed = true
      }
      if (changed) {
        // Reapply the physical constraints and learn only the effective shift.
        const corrected = motionTimes({ ...t, offsets }, route, core)
        t.adjustments = Object.fromEntries(t.calls.map((c, i) => [c[3], corrected[i][1] - t.motion[i][1]]))
        t.motion = corrected
      }
    }
    return data.trains
  }
  const runs = rawTrips(data, jp, net, route, core)
  return applyBias(jp ? runs : runs.concat(data.hsr || []), data.bias).concat(jp ? [] : data.metro || [])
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
        data.when >= (state.available ?? state.at) &&
        data.when - state.at < 5400000 &&
        (state.offset
          ? t.calls[state.index + 1]?.[1] > t.calls[state.index]?.[2] + state.offset
          : t.calls[state.index]?.[0] === state.station) &&
        (!live?.station || (live.station === state.station && live.delay === state.minute))
      ) {
        const { calls, bounds, rangeSamples, dwellCuts } = inferCalls(t, state, refs, core, data.when)
        return {
          ...t,
          calls,
          bounds,
          quantized: {
            firstAvailable: state.index + Number(!!state.offset),
            anchor: {
              index: state.index,
              at: localTime(state.at, false),
              available: localTime(state.available ?? state.at, false),
              phase: state.phase,
            },
            method: state.method,
            methodSamples: state.methodSamples,
            rangeSamples,
            dwellCuts,
            scheduledDepartures: Object.fromEntries(Object.keys(dwellCuts).map((i) => [i, t.calls[i][2]])),
            n: state.count,
            minute: state.minute,
            station: state.station,
            passing: !!state.offset,
          },
          sharedDelay: state.useTraffic ? scaledTraffic(state.traffic?.extra ?? 0, state.trafficFactor) : 0,
          trafficFactor: state.trafficFactor,
          delay: Math.round(state.center / 60),
          observed: live?.station,
          cars: t.kind === '新自強' ? 12 : 8,
        }
      }
      const calls = t.calls.map(([s, a, d]) => [s, a + Math.round(delay * 60), d + Math.round(delay * 60)])
      // TDX snapshot spacing reflects the download policy. Without a
      // usable delay state, retain scheduled running times.
      return {
        ...t,
        calls,
        delay: Math.round(delay),
        observed: live?.station,
        cars: t.kind === '新自強' ? 12 : 8,
      }
    })
    propagate(service, data.trains, core, data.calibrated ? localTime(data.calibrated, false) : 0)
    // A fleet prior alone is insufficient evidence to hold another train.
    if (data.startForecasts)
      service.forEach((t, i) => {
        const forecast = data.startForecasts[t.id]
        if ((forecast?.active || forecast?.reserve?.used > 90) && data.when >= forecast.available)
          applyStart(t, data.trains[i], forecast, localTime(data.when, false))
      })
    return service
  }
  return rows.flatMap((t) => {
    const itinerary = japanPath(t, net)
    if (!itinerary) return []
    const { path, start, previous } = itinerary
    const now = localTime(t.at || data.snap?.at || Date.now(), true)
    const duration = (a, b) => {
      const section = data.model.sections[t.kind + ':' + a + '-' + b]
      return core.forecast(
        Math.max(60, Math.round(route(a, b).len / 20)),
        section?.value || 0,
        Math.min(100, section?.n || 0),
        0,
      )
    }
    const runtime = t.station ? 0 : duration(start, path[1])
    const elapsed =
      t.entered == null
        ? runtime / 2
        : Math.max(0, (t.at - t.entered) / 1000) + (t.initial ? runtime / 2 : 0)
    let clock = now - (t.station ? 15 : Math.min(runtime * 0.95, elapsed) + 30)
    const calls = path.map((s, i, list) => {
      if (i) clock += duration(list[i - 1], s) + 30
      return [s, Math.round(clock), Math.round(clock) + 30]
    })
    const stationShift = applyStationSpan(t, calls, route, core)
    const w = t.window
    let windowShift = 0
    let directShift = 0
    let approachShift = 0
    if (!t.station && w?.applied && w.from === start && w.to === path[1] && Number.isFinite(t.at)) {
      const midnight = t.at - ((t.at + 32400000) % 86400000)
      if (w.clockStart && w.clockStart === t.stateSince && w.clockStart <= t.at) {
        const dep = Math.round((w.clockStart - midnight) / 1000)
        calls[0][1] = dep - 30
        calls[0][2] = dep
      }
      const metres = clamp(Math.ceil(route(start, path[1]).len), 1, 100000)
      const forecast = Math.round((w.expected - midnight) / 1000)
      let target = Math.max(forecast, Math.ceil(now) + 2, calls[0][2] + core.runFloor(metres, 360))
      if (w.directSamples && Number.isFinite(w.previous))
        directShift = Math.max(
          0,
          target - Math.max(Math.ceil(now) + 2, Math.round((w.previous - midnight) / 1000)),
        )
      if (
        w.recheck?.at <= t.at &&
        Number.isFinite(w.recheck.expected) &&
        (w.recheck.start == null || w.recheck.start === t.stateSince)
      ) {
        approachShift = Math.max(0, Math.round((w.recheck.expected - midnight) / 1000) - target)
        target += approachShift
      }
      windowShift = target - calls[1][1]
      for (let i = 1; i < calls.length; i++) {
        calls[i][1] += windowShift
        calls[i][2] += windowShift
      }
    }
    if (calls.length === 1) calls.unshift([previous, clock - 125, clock - 120])
    const prediction = predictNext(data.model, t, start, path.slice(1, 6))
    const express = path.length > 1 && patternCalls(t, calls, data.snap.patterns, route, core, now)
    return {
      ...t,
      cars: t.cars || 8,
      calls,
      observed: t.station,
      prediction,
      windowShift,
      directShift,
      approachShift,
      stationShift,
      motion: !express ? stationMotion(t, calls, route, core) : undefined,
      ...express,
    }
  })
}
export function locate(t, now, route, core) {
  const c = t.motion || t.calls
  // Do not draw a train behind its last reported stop or passing point.
  // This is a one-sided constraint, never a measured arrival or departure.
  const hint = t.quantized?.anchor
  const anchor = hint && now >= Math.max(hint.at, hint.available) ? hint : null
  if ((!anchor && now < c[0][1]) || now > c.at(-1)[2]) return
  let i = anchor ? Math.min(anchor.index, c.length - 2) : 0
  while (i < c.length - 2 && now >= c[i + 1][1]) i++
  const [a, , dep] = c[i],
    [b, arr] = c[i + 1],
    path = trainPath(t, route, i)
  if (anchor && anchor.index === c.length - 1 && now < arr)
    return { ...pose(t, route, i, path.len, 0), anchored: true }
  if (anchor && i === anchor.index) {
    if (!anchor.phase && now < c[i][1]) return { ...pose(t, route, i, 0, 0), anchored: true }
    const left = arr - anchor.at
    if (anchor.phase && left > 0 && now < arr && anchor.phase * (arr - dep) > (anchor.at - dep) * 10000) {
      const fraction = Math.min(10000, Math.floor((10000 * (now - anchor.at)) / left))
      const phase = core.remainingPhase(anchor.phase, fraction)
      const speed =
        (((path.len * (1 - anchor.phase / 10000)) / left) *
          Math.min(1, phase / 1500, (10000 - phase) / 1500)) /
        0.85
      return { ...pose(t, route, i, (path.len * core.motion(phase)) / 10000, speed), anchored: true }
    }
  }
  const dur = clamp(arr - dep, 1, 90000),
    elapsed = clamp(now - dep, 0, dur)

  if (t.hsr) {
    // With two symmetric ramps the distance is peak speed times (duration - ramp).
    const avg = path.len / dur
    const ramp = Math.max(0.01, Math.min(0.25, 140 / dur, 1 - avg / (300 / 3.6)))
    const phase = Math.round((elapsed * 1000000) / dur)
    const fraction = core.cruise(phase, Math.round(ramp * 1000000)) / 1000000
    const speed = (avg * Math.min(1, elapsed / dur / ramp, (dur - elapsed) / dur / ramp)) / (1 - ramp)
    return pose(t, route, i, path.len * fraction, speed)
  }
  const phase =
    dur <= 9000
      ? core.progress(Math.round(elapsed * 10), dur * 10)
      : core.progress(Math.round(elapsed), dur)
  const f = core.motion(phase) / 10000
  const speed = ((path.len / dur) * Math.min(1, elapsed / dur / 0.15, (dur - elapsed) / dur / 0.15)) / 0.85
  return pose(t, route, i, path.len * f, speed)
}
export function pose(t, route, i, d, speed, override) {
  const [a] = t.calls[i],
    [b] = t.calls[i + 1],
    path = override ?? trainPath(t, route, i)
  function sample(offset) {
    let j = i,
      p = path,
      x = d + offset
    while (x < 0 && j > 0) {
      j--
      p = trainPath(t, route, j)
      x += p.len
    }
    while (x > p.len && j < t.calls.length - 2) {
      x -= p.len
      j++
      p = trainPath(t, route, j)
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
