import { freezeCohort, syncEvidence, scoreCohort } from './tra-sync.js'
import { updateStarts } from './tra-start.js'
import {
  trafficAhead,
  trafficDelay,
  trafficSample,
  useTraffic,
  scaledTraffic,
  learnTrafficScale,
} from './tra-traffic.js'
import { activeAt, historyGroup, learnDrift, fleetDecision } from './tra-drift.js'
import { recordMethods, serviceBand } from './tra-method.js'
import { delayBand, horizonBand, intervalLimits, intervalTrial, learnIntervals } from './tra-intervals.js'
// Bayes update over seconds. Bin semantics must be explicit: timestamp
// truncation is known for masked benchmarks, unknown for TDX delay reports.
export function condition(minute, prior, core, truncateWeight = 500, nonnegative = true) {
  const base = minute * 60,
    grid = []
  let total = 0
  for (let delta = -30; delta < 60; delta++) {
    const x = base + delta
    if (nonnegative && x < 0) continue
    let weight = core.minuteWeight(delta, truncateWeight)
    if (!weight) continue
    if (prior) {
      const z = (x - prior.center) / Math.max(1, prior.sigma)
      // A small contamination component permits sudden operational changes.
      weight *= 0.02 + 0.98 * Math.exp(-0.5 * z * z)
    }
    if (nonnegative && minute === 0 && x === 0) weight *= 60
    total += weight
    grid.push([x, weight])
  }
  if (!total) throw Error('No possible seconds in observation')
  const quantile = (q) => {
    let sum = 0
    for (const [x, w] of grid) if ((sum += w) >= total * q) return x
    return grid.at(-1)[0]
  }
  const center = quantile(0.5)
  return {
    center,
    low: quantile(0.05),
    high: quantile(0.95),
    sigma: Math.sqrt(grid.reduce((s, [x, w]) => s + w * (x - center) ** 2, 0) / total),
  }
}
export function profiles(trips) {
  const samples = new Map()
  for (const t of trips)
    for (let i = 1; i < t.calls.length; i++) {
      const [a, , dep] = t.calls[i - 1],
        [b, arr] = t.calls[i]
      const key = [t.kind, a, b].join('|')
      if (arr <= dep || arr - dep > 14400) continue
      if (!samples.has(key)) samples.set(key, [])
      samples.get(key).push(arr - dep)
    }
  const refs = new Map()
  for (const [k, arr] of samples)
    if (arr.length >= 5) refs.set(k, arr.sort((a, b) => a - b)[Math.floor(arr.length * 0.25)])
  return refs
}
// Locate a reported station on the physical route without inserting a
// passenger call. The inverse uses the same acceleration curve as the map.
export function reportPoint(t, station, route, core) {
  const index = t.calls.findIndex((c) => c[0] === station)
  if (index >= 0) {
    const [, arr, dep] = t.calls[index]
    return { index, arr, dep, offset: 0 }
  }
  if (!route) return null
  let point = null
  for (let i = 0; i < t.calls.length - 1; i++) {
    const [from, , start] = t.calls[i],
      [to, end] = t.calls[i + 1]
    if (end - start < 2) continue
    const path = route(from, to, t.coast)
    const k = path.sections.findIndex((s) => s.endsWith('-' + station))
    if (k < 0 || k === path.sections.length - 1 || !path.len) continue
    if (point) return null
    let metres = 0
    for (const edge of path.sections.slice(0, k + 1)) {
      const [a, b] = edge.split('-')
      metres += route(a, b, t.coast).len
    }
    if (!(metres > 0 && metres < path.len)) continue
    let lo = 0,
      hi = 10000
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (core.motion(mid) * path.len < metres * 10000) lo = mid + 1
      else hi = mid
    }
    const offset = Math.max(1, Math.min(end - start - 1, Math.round(((end - start) * lo) / 10000)))
    point = { index: i, phase: lo, offset, arr: start + offset, dep: start + offset }
  }
  return point
}
const recoverableDwell = (arr, dep) => Math.min(180, Math.max(0, dep - arr))
export function advance(t, state, index, refs, core, offset = 0) {
  let delay = state.center,
    spread = state.sigma
  for (let j = state.index + 1; j <= index + (offset ? 1 : 0); j++) {
    const [a, arr, dep] = t.calls[j - 1],
      [b, end] = t.calls[j]
    const full = Math.min(86400, Math.max(0, end - dep))
    const skip = j === state.index + 1 ? state.offset || 0 : 0
    const duration = Math.max(0, (j > index ? offset : full) - skip)
    const typical = refs.get([t.kind, a, b].join('|')) ?? full
    const slack = Math.round((Math.max(0, Math.min(60, full - typical)) * duration) / Math.max(1, full))
    const dwell = skip ? 0 : recoverableDwell(arr, dep)
    delay -= core.recovery(Math.min(86400, delay), duration, duration - slack, dwell)
    spread = Math.hypot(spread, Math.sqrt(duration * 0.85 + 36))
  }
  return { center: delay, sigma: spread }
}
// Minimum disagreement compatible with either published-minute convention.
// A zero score means compatible, not correct to within any particular second.
export function gap(seconds, minute) {
  const dx = seconds - minute * 60
  return Math.max(0, -30 - dx, dx - 60)
}
export function strategy(stats) {
  if (!stats || stats.n < 20) return 'blend'
  return stats.filtered < stats.carry ? 'filter' : 'carry'
}
export function selectDelay(filtered, minute, method) {
  const baseline = minute * 60
  return method === 'carry'
    ? baseline
    : method === 'filter'
      ? filtered
      : Math.round((baseline + filtered) / 2)
}
export function distinctReports(rows) {
  const byId = new Map()
  for (const row of rows) {
    if (!byId.has(row.id)) {
      byId.set(row.id, row)
      continue
    }
    const a = byId.get(row.id)
    if (a && (a.station !== row.station || a.delay !== row.delay)) byId.set(row.id, null)
  }
  return [...byId.values()].filter(Boolean)
}
export function growingDelay(t, state, index, core, offset = 0) {
  if (!state.growth || index < state.index || (index === state.index && offset <= (state.offset || 0)))
    return state.minute * 60
  const target = offset ? t.calls[index][2] + offset : t.calls[index][1]
  const horizon = Math.min(600, Math.max(0, target - t.calls[state.index][2] - (state.offset || 0)))
  return state.minute * 60 + core.growth(state.growth, state.elapsed, horizon)
}
export function useGrowth(stats) {
  return (
    !!stats &&
    stats.n >= 30 &&
    stats.misses <= Math.min(stats.carryMiss, stats.filterMiss) &&
    stats.wins > stats.losses &&
    stats.trend < 0.95 * Math.min(stats.carry, stats.filter)
  )
}
export function updateFilter(filter, trips, snap, core, route) {
  if (!snap?.at || filter.at >= snap.at) return
  const refs = profiles(trips),
    byId = new Map(trips.map((t) => [t.id, t]))
  const losses = (filter.losses ??= { n: 0, carry: 0, filtered: 0, selected: 0 })
  // Use only the pre-download model to reconstruct older archives.
  const when = snap.decisionAt ?? snap.at
  const vote =
    snap.syncCohort ??
    (filter.at && route
      ? freezeCohort(
          fleetDecision(
            { used: 0, age: (when - filter.at) / 60000, due: false },
            filter,
            trips,
            when,
            core,
          ),
        )
      : null)
  const voters = vote && vote.at === filter.at ? vote.ids : []
  const evidence = (losses.cohort ??= { live: syncEvidence(), replay: syncEvidence() })
  const batch = filter.shadowCohort
  const previousVoters = new Set(batch?.ids)
  const bucket = batch?.live ? evidence.live : evidence.replay
  const before = bucket.n
  const pairs = []
  const impacts = []
  const comparison = (losses.growth ??= {
    n: 0,
    misses: 0,
    carryMiss: 0,
    filterMiss: 0,
    wins: 0,
    losses: 0,
    carry: 0,
    filter: 0,
    trend: 0,
  })
  const tod = (snap.at / 1000 + 28800) % 86400
  const latest = (filter.latest = {
    at: snap.at,
    received: snap.rows.length,
    unconfirmed: [],
    accepted: 0,
    passing: 0,
    n: 0,
    miss: 0,
    selected: 0,
    carry: 0,
  })
  const sync = (losses.sync ??= {
    n: 0,
    baseline: 0,
    updated: 0,
    better: 0,
    worse: 0,
    baselineMiss: 0,
    updatedMiss: 0,
  })
  // Preserve the model as it stood immediately before this download.
  // At the next distinct observation we can test skipping this batch.
  const shadow = {}
  const samples = []
  const outcomes = []
  const intervals = []
  const traffic = (losses.traffic ??= {
    n: 0,
    raw: 0,
    candidate: 0,
    miss: 0,
    rawMiss: 0,
    better: 0,
    worse: 0,
  })
  const reports = distinctReports(snap.rows)
  for (const row of reports) {
    const t = byId.get(row.id)
    if (!t || !Number.isInteger(row.delay) || row.delay < 0 || row.delay > 240) continue
    const point = reportPoint(t, row.station, route, core)
    if (!point) continue
    // A repeated upstream station may survive several downloads after
    // scheduled service. Keep it searchable without asserting an arrival.
    const end = t.calls.at(-1)[2] + row.delay * 60
    if (point.index < t.calls.length - 1 && end < tod)
      latest.unconfirmed.push({ id: row.id, station: row.station, end, minute: row.delay })
    const { index, arr, dep, offset } = point
    const s = row.station
    if (tod < arr + row.delay * 60 - 180 || tod > dep + row.delay * 60 + 1800) continue
    const old = filter.trains[row.id]
    const moved = old && (index > old.index || (index === old.index && offset > (old.offset || 0)))
    if (old && !moved && (old.station !== s || old.minute === row.delay)) continue
    latest.accepted++
    if (offset) latest.passing++
    if (old) shadow[row.id] = { ...old }
    let prior = null,
      growth = 0,
      elapsed = 1
    if (old && snap.at - old.at < 5400000) {
      prior = advance(t, old, index, refs, core, offset)
      if (moved && Math.abs(tod - arr - row.delay * 60) <= 900) {
        losses.n++
        losses.carry += gap(old.minute * 60, row.delay)
        losses.filtered += gap(prior.center, row.delay)
        const trend = growingDelay(t, old, index, core, offset)
        if (old.growth) {
          comparison.n++
          const err = gap(trend, row.delay),
            carry = gap(old.minute * 60, row.delay)
          if (err > 15) comparison.misses++
          if (carry > 15) comparison.carryMiss++
          if (gap(prior.center, row.delay) > 15) comparison.filterMiss++
          comparison.trend += err
          comparison.carry += carry
          comparison.filter += gap(prior.center, row.delay)
          if (err < carry) comparison.wins++
          if (err > carry) comparison.losses++
        }
        const predict = (method) =>
          method === 'growth' ? trend : selectDelay(prior.center, old.minute, method)
        const base = predict(old.method)
        const extra = trafficDelay(old, index, s)
        const shared = old.useTraffic ? scaledTraffic(extra, old.trafficFactor) : 0
        if (extra) {
          impacts.push({
            key: serviceBand(t, old.minute),
            delta: base - row.delay * 60,
            extra,
            used: old.useTraffic ? shared : null,
          })
          const raw = gap(base, row.delay),
            candidate = gap(base + extra, row.delay)
          traffic.n++
          traffic.raw += raw
          traffic.candidate += candidate
          traffic.miss += Number(candidate > 15)
          traffic.rawMiss += Number(raw > 15)
          traffic.better += Number(candidate < raw)
          traffic.worse += Number(candidate > raw)
        }
        const selected = gap(base + shared, row.delay)
        // Replay the exact choice saved before the current batch, including
        // the old traffic gate. Do not train on this batch until it is scored.
        const horizon = arr - t.calls[old.index][2] - (old.offset || 0)
        const frozen = base + shared
        const reference = row.delay * 60 - shared
        pairs.push({
          key: serviceBand(t, old.minute),
          carry: old.minute * 60 - reference,
          filter: prior.center - reference,
          original: predict(old.defaultMethod ?? old.method) - reference,
          chosen: base - reference,
        })
        intervals.push(
          intervalTrial(prior, frozen, row.delay, (snap.at - old.at) / 1000, horizon, old, core),
        )
        const decisionAt = snap.decisionAt ?? snap.at
        outcomes.push({
          group: historyGroup(old, filter.shadow?.[row.id]),
          id: row.id,
          minute: old.minute,
          age: (snap.at - old.at) / 60000,
          decisionAge: (decisionAt - old.at) / 60000,
          eligible: old.at === filter.at && activeAt(t, decisionAt, old.center),
          miss: Number(selected > 15),
        })
        losses.selected += selected
        latest.n++
        latest.miss += Number(selected > 15)
        latest.selected += selected
        latest.carry += gap(old.minute * 60, row.delay)
        const previous = filter.shadow?.[row.id]
        if (previous && old.at === filter.at && snap.at - previous.at < 5400000) {
          const skipped =
            previous.method === 'growth'
              ? growingDelay(t, previous, index, core, offset)
              : selectDelay(
                  advance(t, previous, index, refs, core, offset).center,
                  previous.minute,
                  previous.method,
                )
          const other = gap(
            skipped +
              (previous.useTraffic
                ? scaledTraffic(trafficDelay(previous, index, s), previous.trafficFactor)
                : 0),
            row.delay,
          )
          if (previousVoters.has(row.id) && previous.at === batch.at) scoreCohort(bucket, other, selected)
          sync.n++
          sync.baseline += other
          sync.updated += selected
          sync.better += Number(selected < other)
          sync.worse += Number(selected > other)
          sync.baselineMiss += Number(other > 15)
          sync.updatedMiss += Number(selected > 15)
        }
        elapsed = Math.max(1, Math.floor((snap.at - old.at) / 1000))
        if (route && elapsed >= 60 && elapsed <= 1800)
          samples.push(trafficSample(t, old, { station: s, index, minute: row.delay }, route))
        if (elapsed >= 60 && row.delay - old.minute >= 2) growth = (row.delay - old.minute) * 60
      }
      prior.sigma = Math.hypot(prior.sigma, Math.sqrt((snap.at - old.at) / 1000) * 0.6)
    }
    const posterior = condition(row.delay, prior, core)
    filter.trains[row.id] = {
      ...posterior,
      growth,
      elapsed,
      index,
      offset,
      phase: point.phase,
      available: Math.max(snap.at, snap.received ?? snap.at),
      station: s,
      minute: row.delay,
      at: snap.at,
      count: (old?.count || 0) + 1,
    }
  }
  updateStarts(filter, trips, reports, snap, core)
  learnDrift(filter, outcomes, core)
  const groups = recordMethods(losses, pairs, core)
  const scales = learnTrafficScale(losses, impacts, core)
  const ranges = learnIntervals(filter, intervals)
  filter.outcomes = outcomes
  filter.at = snap.at
  if (bucket.n > before) bucket.batches++
  filter.shadowCohort = vote ? { at: vote.at, ids: voters.slice(), live: !!snap.syncCohort } : undefined
  filter.shadow = shadow
  for (const [id, state] of Object.entries(filter.trains)) {
    state.intervals = ranges[delayBand(state.minute)]
    state.defaultMethod = state.growth && useGrowth(comparison) ? 'growth' : strategy(losses)
    const group = groups[serviceBand(byId.get(id), state.minute)]
    state.method = state.defaultMethod === 'growth' ? 'growth' : (group?.preferred ?? state.defaultMethod)
    state.methodSamples = state.method !== state.defaultMethod ? group.n : 0
    state.traffic =
      route && samples.length && state.at === snap.at
        ? trafficAhead(byId.get(id), state, samples, route, core)
        : null
    state.useTraffic = useTraffic(traffic)
    state.trafficFactor = scales[serviceBand(byId.get(id), state.minute)]?.factor ?? 1
  }
}
export const blankFilter = () => ({ at: 0, trains: {} })
export function inferCalls(t, state, refs, core, now) {
  const rangeSamples = [],
    dwellCuts = {}
  const calls = [],
    bounds = []
  let est = state
  for (let i = 0; i < t.calls.length; i++) {
    const [s, a, d] = t.calls[i]
    if (i > state.index) est = advance(t, { ...est, index: i - 1 }, i, refs, core)
    const age = Math.max(0, (now - state.at) / 1000)
    const selected =
      (state.useTraffic ? scaledTraffic(trafficDelay(state, i, s), state.trafficFactor) : 0) +
      (state.method === 'growth'
        ? growingDelay(t, state, i, core)
        : selectDelay(est.center, state.minute, state.method))
    const horizon = a - t.calls[state.index][2] - (state.offset || 0)
    const limits = state.intervals?.[horizonBand(horizon)]
    rangeSamples.push(limits?.active ? limits.n : 0)
    let [lo, hi] = intervalLimits(est, selected, age, limits?.active ? limits : null)
    if (i === state.index) {
      lo = Math.max(0, Math.min(state.low, lo))
      hi = Math.max(state.high, hi)
    }
    bounds.push([lo + a, hi + a])
    // advance already recovers dwell in the following arrival. Allocate
    // that part at departure, without applying it a second time in motion.
    let cut = 0
    if (
      i >= state.index &&
      i + 1 < t.calls.length &&
      d - a > 30 &&
      !(i === state.index && state.offset) &&
      state.method !== 'growth' &&
      state.method !== 'carry'
    ) {
      const saved = core.recovery(Math.min(86400, est.center), 0, 0, recoverableDwell(a, d))
      const estimate = (x) => selectDelay(x, state.minute, state.method)
      cut = estimate(est.center) - estimate(est.center - saved)
      if (cut) dwellCuts[i] = cut
    }
    calls.push([s, a + selected, d + selected - cut])
  }
  return { calls, bounds, rangeSamples, dwellCuts }
}
