import {
  runtimeModel,
  predictRuntime,
  updateRuntime,
  terminalRuntime,
  learnTerminal,
} from './interval-runtime.js'
import { condition } from './quantized.js'
import { metroTiming } from './metro.js'

// All inputs to this learner are minute bins. Score against a separate array
// only after every prediction, including next-station forecasts, is frozen.
export function predictMinutes(input, route, core) {
  const grids = new Map()
  const timedGrids = new Map()
  const terminals = {}
  const incoming = new Map(),
    sections = new Map(),
    pools = new Map(),
    results = new Map(),
    counts = new Map()
  const key = (r) => [r.day, r.dest, r.station, r.minute].join('/')
  for (const r of input) counts.set(key(r), (counts.get(key(r)) || 0) + 1)
  const sorted = input
    .slice()
    .sort(
      (a, b) =>
        String(a.day).localeCompare(String(b.day)) || a.minute - b.minute || key(a).localeCompare(key(b)),
    )
  for (const r of sorted) {
    if (!r.station || !r.dest || !r.next || counts.get(key(r)) !== 1) continue
    const origin = [r.day, r.dest, r.station].join('/')
    const options = incoming.get(origin) || []
    const candidates = options.filter(
      (p) => r.minute > p.minute && Math.abs(60 * (r.minute - p.minute) - p.base) <= 85,
    )
    let estimate = { center: r.minute * 60 + 30, sigma: 17.32 },
      departure = estimate,
      timedDeparture = estimate
    if (candidates.length === 1) {
      const p = candidates[0]
      incoming.set(
        origin,
        options.filter((o) => o !== p),
      )
      estimate = condition(r.minute, p.forecast, core, 1000, false)
      departure = updateRuntime(p, r.minute, core)
      if (p.timed.travel) {
        timedDeparture = condition(r.minute, p.timed.interval, core, 1000, false)
        learnTerminal(terminals, p.timed.key, p.timed.travel, p.timed.departure, r.minute)
      } else timedDeparture = updateRuntime(p.timed, r.minute, core)
      results.set(r.id, {
        timedCurrent: timedDeparture.center,
        timedNext: Math.round(p.timed.interval.center),
        intervalCurrent: departure.center,
        intervalNext: Math.round(p.interval.center),
        current: estimate.center,
        next: Math.round(p.forecast.center),
        low: estimate.low,
        high: estimate.high,
      })
      // Update travel times with quantized observations only. Shrink small
      // samples toward a pooled mean for sections of similar length.
      const elapsed = (r.minute - p.minute) * 60
      for (const bucket of [p.section, p.pool]) {
        bucket.push(elapsed)
        if (bucket.length > (bucket === p.section ? 50 : 100)) bucket.shift()
      }
    }
    const metres = route(r.station, r.next).len,
      base = Math.min(3500, 54 + metres / 16)
    const get = (map, k) => {
      if (!map.has(k)) map.set(k, [])
      return map.get(k)
    }
    const section = get(sections, r.station + '-' + r.next),
      pool = get(pools, Math.round(metres / 500))
    const sum = (xs) => xs.reduce((a, b) => a + b, 0)
    const ms = (seconds) => Math.round(1000 * seconds)
    const transit =
      core.sectionPrior(
        ms(base),
        ms(pool.length ? sum(pool) / pool.length : base),
        ms(sum(section)),
        section.length,
      ) / 1000
    const forecast = { center: estimate.center + transit, sigma: Math.hypot(estimate.sigma, 18) }
    const k = r.station + '-' + r.next
    if (!grids.has(k)) grids.set(k, runtimeModel(base))
    const grid = grids.get(k)
    const interval = predictRuntime(grid, departure)
    const timing = metroTiming(route, r.station, r.next)
    const travel = timing?.terminal ? timing.travel : undefined
    if (!travel && !timedGrids.has(k)) timedGrids.set(k, runtimeModel(timing?.total ?? base, 10))
    const timedGrid = timedGrids.get(k)
    const timed = {
      key: k,
      travel,
      departure: timedDeparture,
      grid: timedGrid,
      interval: travel
        ? terminalRuntime(terminals, k, travel, timedDeparture)
        : predictRuntime(timedGrid, timedDeparture),
    }
    const dest = [r.day, r.dest, r.next].join('/')
    incoming.set(dest, [
      ...(incoming.get(dest) || []).filter((o) => r.minute - o.minute <= 6),
      { timed, interval, departure, grid, forecast, section, pool, minute: r.minute, base },
    ])
  }
  return results
}
// A backend restart can repeat an entire batch. Drop only identical
// source updates before masking. Distinct reports within a minute remain
// ambiguous and the predictor cannot use their within-minute ordering.
export function distinctUpdates(rows) {
  const seen = new Set()
  return rows.filter((r) => {
    if (!r.station) return true
    const key = [r.day, r.at, r.station, r.next, r.dest].join('/')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
export function study(rows, route, core) {
  const masked = rows.map(({ station, next, dest, at, day }, id) => ({
    station,
    next,
    dest,
    minute: Math.floor(at / 60),
    day,
    id,
  }))
  const estimates = predictMinutes(masked, route, core)
  const errors = {
    timedCurrent: [],
    timedNext: [],
    intervalCurrent: [],
    intervalNext: [],
    zero: [],
    midpoint: [],
    current: [],
    next: [],
  }
  let covered = 0
  for (const [id, p] of estimates) {
    const at = rows[id].at
    errors.timedCurrent.push(Math.abs(at - p.timedCurrent))
    errors.timedNext.push(Math.abs(at - p.timedNext))
    errors.intervalCurrent.push(Math.abs(at - p.intervalCurrent))
    errors.intervalNext.push(Math.abs(at - p.intervalNext))
    errors.zero.push(at % 60)
    errors.midpoint.push(Math.abs((at % 60) - 30))
    errors.current.push(Math.abs(at - p.current))
    errors.next.push(Math.abs(at - p.next))
    if (p.low <= at && at <= p.high) covered++
  }
  return {
    reports: rows.length,
    resolved: masked.filter((r) => r.station).length,
    matched: estimates.size,
    covered,
    errors,
  }
}
