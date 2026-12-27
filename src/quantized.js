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
export function advance(t, state, index, refs, core) {
  let delay = state.center,
    spread = state.sigma
  for (let j = state.index + 1; j <= index; j++) {
    const [a, arr, dep] = t.calls[j - 1],
      [b, end] = t.calls[j]
    const duration = Math.min(86400, Math.max(0, end - dep))
    const typical = refs.get([t.kind, a, b].join('|')) ?? duration
    const dwell = Math.min(180, Math.max(0, dep - arr))
    delay -= core.recovery(Math.min(86400, delay), duration, Math.max(typical, duration - 60), dwell)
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
export function growingDelay(t, state, index, core) {
  if (!state.growth || index <= state.index) return state.minute * 60
  const horizon = Math.min(600, Math.max(0, t.calls[index][1] - t.calls[state.index][2]))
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
export function updateFilter(filter, trips, snap, core) {
  if (!snap?.at || filter.at >= snap.at) return
  const refs = profiles(trips),
    byId = new Map(trips.map((t) => [t.id, t]))
  const losses = (filter.losses ??= { n: 0, carry: 0, filtered: 0, selected: 0 })
  const method = strategy(losses)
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
  const enabled = useGrowth(comparison)
  const tod = (snap.at / 1000 + 28800) % 86400
  for (const row of distinctReports(snap.rows)) {
    const t = byId.get(row.id)
    if (!t || !Number.isInteger(row.delay) || row.delay < 0 || row.delay > 240) continue
    const index = t.calls.findIndex(([s]) => s === row.station)
    if (index < 0) continue
    const [s, arr, dep] = t.calls[index]
    if (tod < arr + row.delay * 60 - 180 || tod > dep + row.delay * 60 + 1800) continue
    const old = filter.trains[row.id]
    if (old && old.index === index && old.minute === row.delay) continue
    if (old && index < old.index) continue
    let prior = null,
      growth = 0,
      elapsed = 1
    if (old && snap.at - old.at < 5400000) {
      prior = advance(t, old, index, refs, core)
      if (index > old.index && Math.abs(tod - arr - row.delay * 60) <= 900) {
        losses.n++
        losses.carry += gap(old.minute * 60, row.delay)
        losses.filtered += gap(prior.center, row.delay)
        const baseline = selectDelay(prior.center, old.minute, method)
        const trend = growingDelay(t, old, index, core)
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
        losses.selected += gap(enabled && old.growth ? trend : baseline, row.delay)
        elapsed = Math.max(1, Math.floor((snap.at - old.at) / 1000))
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
      station: s,
      minute: row.delay,
      at: snap.at,
      count: (old?.count || 0) + 1,
    }
  }
  filter.at = snap.at
  for (const state of Object.values(filter.trains))
    state.method = state.growth && useGrowth(comparison) ? 'growth' : strategy(losses)
}
export const blankFilter = () => ({ at: 0, trains: {} })
export function inferCalls(t, state, refs, core, now) {
  const calls = [],
    bounds = []
  let est = state
  for (let i = 0; i < t.calls.length; i++) {
    const [s, a, d] = t.calls[i]
    if (i > state.index) est = advance(t, { ...est, index: i - 1 }, i, refs, core)
    const age = Math.max(0, (now - state.at) / 1000)
    const width = Math.ceil(1.645 * Math.hypot(est.sigma, Math.sqrt(age) * 0.55))
    const lo = i === state.index ? Math.min(state.low, est.center - width) : est.center - width
    const hi = i === state.index ? Math.max(state.high, est.center + width) : est.center + width
    const selected =
      state.method === 'growth'
        ? growingDelay(t, state, i, core)
        : selectDelay(est.center, state.minute, state.method)
    bounds.push([Math.max(0, Math.min(selected - width, lo)) + a, Math.max(selected + width, hi) + a])
    calls.push([s, a + selected, d + selected])
  }
  return { calls, bounds }
}
