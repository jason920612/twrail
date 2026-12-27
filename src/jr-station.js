// JR's station status can precede a long stop. Estimate the next station
// status directly, without treating either status as a door event.
const median = (xs) => {
  const sorted = xs.slice().sort((a, b) => a - b)
  return (sorted[(xs.length - 1) >> 1] + sorted[xs.length >> 1]) / 2
}
const dayStart = (at) => at - ((at + 32400000) % 86400000)
export function newStationSpans() {
  return { version: 1, pending: {}, paths: {}, history: [] }
}
function forecast(row, trip, route, core, issued, paths) {
  const { at, station: from, stateSince: start, line, kind, dir, dest } = row
  if (
    !from ||
    !line ||
    !Number.isSafeInteger(start) ||
    start > at ||
    at - start > 300000 ||
    at > issued + 5000 ||
    issued - at > 90000 ||
    trip?.calls[0]?.[0] !== from ||
    trip.skipped ||
    trip.calls.length < 2
  )
    return
  const [to, arrival] = trip.calls[1]
  const key = JSON.stringify([line, dir, kind, from, to])
  const baseline = dayStart(at) + 1000 * arrival
  if (baseline <= issued || baseline - at > 1200000) return
  const p = { from, to, line, dir, kind, dest, key, start, last: at, issued, baseline }
  const xs = paths[key]
  if (!xs || xs.length < 3) return p
  const durations = xs.map((x) => x.total)
  const typical = median(durations)
  const spread = Math.round(median(durations.map((x) => Math.abs(x - typical))))
  const metres = Math.min(100000, Math.max(1, Math.ceil(route(from, to).len)))
  const floor = dayStart(at) + 1000 * (trip.calls[0][2] + core.runFloor(metres, 360))
  const target = Math.round((start + typical) / 1000) * 1000
  if (
    target < floor ||
    target <= issued ||
    !core.stationEvidence(
      xs.length,
      Math.min(1800000, spread),
      Math.min(1800, Math.abs(target - baseline) / 1000),
    )
  )
    return p
  const holds = xs.filter((x) => Number.isFinite(x.hold)).map((x) => x.hold)
  // For motion only, split a long wait from the following run. With sparse
  // transitions preserve the baseline running duration for positive shifts.
  const fallback = dayStart(at) + 1000 * trip.calls[0][2] + Math.max(0, target - baseline)
  const movingAt = holds.length >= 3 ? start + median(holds) : fallback
  p.estimate = { from, to, start, expected: target, samples: xs.length, movingAt }
  return p
}
// A batch may complete older predictions but cannot train its own forecasts.
export function updateStationSpans(state, snap, indexed, route, core, issued) {
  const updates = []
  for (const row of snap.rows) {
    delete row.stationSpan
    const { id, at, station, stateSince } = row
    if (!Number.isSafeInteger(at)) continue
    const p = state.pending[id]
    if (p) {
      const same = p.kind === row.kind && p.dir === row.dir && p.line === row.line && p.dest === row.dest
      const held = same && !p.moving && station === p.from && stateSince === p.start
      if (at <= p.last) {
        if (at === p.last && held && p.estimate) row.stationSpan = p.estimate
        continue
      }
      if (same && at - p.last <= 90000 && at - p.issued <= 1200000) {
        if (held) {
          p.last = at
          if (p.estimate) row.stationSpan = p.estimate
          continue
        }
        if (!station && [row.a, row.b].includes(p.from) && [row.a, row.b].includes(p.to)) {
          if (!p.moving && Number.isSafeInteger(stateSince) && stateSince > p.last && stateSince <= at)
            p.hold = stateSince - p.start
          else if (p.moving && p.hold !== stateSince - p.start) delete p.hold
          p.last = at
          p.moving = true
          continue
        }
        if (
          station === p.to &&
          Number.isSafeInteger(stateSince) &&
          stateSince > Math.max(p.last, p.issued) &&
          stateSince <= at
        )
          updates.push([p, stateSince])
      }
      delete state.pending[id]
      // A revised timestamp at the same stop cannot create a second trial.
      if (same && station === p.from) continue
    }
    const next = forecast(row, indexed.get(id), route, core, issued, state.paths)
    if (next) {
      state.pending[id] = next
      if (next.estimate) row.stationSpan = next.estimate
    }
  }
  for (const [p, end] of updates) {
    const xs = (state.paths[p.key] ??= [])
    xs.push({ total: end - p.start, hold: p.hold })
    if (xs.length > 31) xs.shift()
    state.history.push({
      base: Math.abs(p.baseline - end),
      selected: Math.abs((p.estimate?.expected ?? p.baseline) - end),
      used: !!p.estimate,
      lead: end - p.issued,
    })
  }
  for (const [id, p] of Object.entries(state.pending))
    if (snap.at - p.last > 90000) delete state.pending[id]
  if (state.history.length > 5000) state.history = state.history.slice(-5000)
}
export function stationStats(state) {
  if (!state) return
  const summarize = (xs) => {
    if (!xs.length) return
    const score = (k) => {
      const v = xs.map((x) => x[k]).sort((a, b) => a - b)
      return {
        mae: +(v.reduce((s, x) => s + x, 0) / v.length / 1000).toFixed(2),
        hits: v.filter((x) => x <= 15000).length,
        p95: v[Math.ceil(0.95 * v.length) - 1] / 1000,
      }
    }
    return { n: xs.length, base: score('base'), selected: score('selected') }
  }
  const rows = state.history,
    used = rows.filter((x) => x.used)
  return {
    paths: Object.values(state.paths).filter((x) => x.length >= 3).length,
    all: summarize(rows),
    used: summarize(used),
    ahead: summarize(used.filter((x) => x.lead >= 60000)),
  }
}
export function applyStationSpan(t, calls, route, core) {
  const w = t.stationSpan
  if (
    !w ||
    !t.station ||
    w.start !== t.stateSince ||
    w.from !== t.station ||
    w.from !== calls[0][0] ||
    w.to !== calls[1]?.[0] ||
    !Number.isFinite(w.expected)
  )
    return 0
  const metres = Math.min(100000, Math.max(1, Math.ceil(route(w.from, w.to).len)))
  const arrival = (w.expected - dayStart(t.at)) / 1000
  if (arrival < calls[0][2] + core.runFloor(metres, 360)) return 0
  const delta = arrival - calls[1][1]
  if (Math.abs(delta) > 600) return 0
  for (let i = 1; i < calls.length; i++) {
    calls[i][1] += delta
    calls[i][2] += delta
  }
  return delta
}

export function stationMotion(t, calls, route, core) {
  const w = t.stationSpan
  if (
    !Number.isFinite(w?.movingAt) ||
    !t.station ||
    w.start !== t.stateSince ||
    w.from !== calls[0][0] ||
    w.to !== calls[1]?.[0] ||
    w.expected !== dayStart(t.at) + 1000 * calls[1][1]
  )
    return
  const metres = Math.min(100000, Math.max(1, Math.ceil(route(w.from, w.to).len)))
  const moving = Math.min(
    Math.round((w.movingAt - dayStart(t.at)) / 1000),
    calls[1][1] - core.runFloor(metres, 360),
  )
  if (moving <= calls[0][2]) return
  return [[calls[0][0], calls[0][1], moving], ...calls.slice(1)]
}
