import { distinctReports, reportPoint } from '../src/quantized.js'

// Read-only comparison against the first frozen forecast. These labels
// must never consume a pending independent arrival or update its bias.
function stats() {
  return { gap: 0, miss: 0, early: 0, late: 0, round: 0, truncate: 0, point: 0 }
}
function add(s, d, core) {
  const gap = core.minuteLoss(d, 30, 60)
  s.gap += gap
  s.point += Math.abs(d)
  s.round += core.minuteLoss(d, 30, 30)
  s.truncate += core.minuteLoss(d, 0, 60)
  s.miss += +(gap > 15)
  s.early += +(d < -45)
  s.late += +(d > 75)
}
const steps = [0, 15, -15, 30, -30]
const boundedSteps = [0, 15, 30]
const band = (seconds) => (seconds < 60 ? 'normal' : seconds < 600 ? 'minor' : 'major')
export function shadowFor(trips, summary, core) {
  if (!summary?.shifts) return
  const by = new Map(trips.map((t) => [t.id, t]))
  return (t, i, arrival) => {
    const original = by.get(t.id)?.calls[i]
    if (!original || original[0] !== t.calls[i][0] || t.hsr || t.day) return
    const predicted = arrival - original[1]
    const shift = summary.shifts[band(predicted)] ?? 0
    if (summary.boundedStep == null || !Number.isInteger(predicted) || Math.abs(predicted) > 20000)
      return shift
    return { shift, bounded: core.boundedOffset(predicted, summary.boundedStep) }
  }
}
function select(g, choices = steps) {
  if (!g || g.n < 50 || g.batches.size < 3) return 0
  const base = g.scores[0]
  let best = base,
    shift = 0
  for (const [i, s] of g.scores.entries()) {
    if (choices === boundedSteps && s.point > base.point) continue
    if (s.gap < best.gap && s.miss <= base.miss && s.round <= base.round && s.truncate <= base.truncate) {
      shift = choices[i]
      best = s
    }
  }
  return shift
}
export function lockedMinutes(audit, day, trips, snaps, core, route) {
  const midnight = Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6)) - 28800000
  const by = new Map(trips.map((t) => [t.id, t]))
  const locks = new Map()
  const until = snaps.reduce((ms, s) => Math.max(ms, s.at, s.received ?? 0), 0)
  for (const [id, lock] of [...Object.entries(audit.pending), ...audit.history.map((h) => [h.id, h])]) {
    const [date, train, station] = id.split('|')
    if (
      date !== day ||
      !by.has(train) ||
      lock.issued > until ||
      lock.expected - lock.issued < 60000 ||
      lock.expected - lock.issued > 300000
    )
      continue
    const t = by.get(train)
    const i = t.calls.findIndex((c) => c[0] === station)
    if (i < 1 || t.calls.some((c, j) => j !== i && c[0] === station)) continue
    locks.set(id, lock)
  }
  const pairs = [],
    progress = new Map()
  for (const snap of snaps) {
    const available = Math.max(snap.at, snap.received ?? 0)
    for (const row of distinctReports(snap.rows)) {
      const t = by.get(row.id)
      if (!t || !Number.isInteger(row.delay) || row.delay < 0 || row.delay > 240) continue
      const point = reportPoint(t, row.station, route, core)
      if (!point) continue
      const previous = progress.get(row.id) ?? -1
      if (point.index <= previous) continue
      // A through report confirms all scheduled calls up to its preceding stop.
      progress.set(row.id, point.index)
      if (point.offset || !point.index) continue
      const key = [day, row.id, row.station].join('|')
      const lock = locks.get(key)
      if (!lock || lock.issued >= snap.at) continue
      const scheduled = midnight + point.arr * 1000
      const label = scheduled + row.delay * 60000
      // Only the forecast has a 60s minimum lead. Imposing it again on
      // the outcome would preferentially remove overly late forecasts.
      if (label - 30000 <= lock.issued || label > snap.at + 180000 || label < snap.at - 900000) continue
      const predicted = (lock.expected - scheduled) / 1000
      if (
        !Number.isInteger(predicted) ||
        Math.abs(predicted) > 20000 ||
        Math.abs(predicted - row.delay * 60) > 19970
      )
        continue
      const near = lock.near
      const revised = (near?.expected - label) / 1000
      const valid =
        near?.issued > lock.issued &&
        near.issued < Math.min(snap.at, label - 30000) &&
        Number.isInteger(revised) &&
        Math.abs(revised) <= 20000
      pairs.push({
        revised: valid ? revised : undefined,
        issued: lock.issued,
        short: label - 30000 < lock.issued + 60000,
        available,
        at: snap.at,
        delta: predicted - row.delay * 60,
        delay: row.delay,
        predicted,
        bounded: lock.traBound,
        shadow: lock.traShadow,
        band: band(predicted),
      })
    }
  }
  const groups = {},
    received = pairs.slice().sort((a, b) => a.available - b.available)
  const forward = { n: 0, changed: 0, frozen: stats(), trial: stats() }
  const small = { n: 0, batches: new Set(), scores: boundedSteps.map(stats) }
  const bounded = {
    changed: 0,
    trial: stats(),
    forward: { n: 0, changed: 0, frozen: stats(), trial: stats() },
  }
  const result = {
    near: { n: 0, changed: 0, frozen: stats(), trial: stats() },
    until,
    n: pairs.length,
    short: pairs.filter((x) => x.short).length,
    locks: locks.size,
    base: stats(),
    frozen: stats(),
    trial: stats(),
    changed: 0,
    forward,
    bounded,
  }
  let cursor = 0
  function learnBefore(issued) {
    // Cross-check a shadow correction on later forecasts only, including
    // when several batches arrive between forecast and outcome.
    while (cursor < received.length && received[cursor].available < issued) {
      const y = received[cursor++]
      const g = (groups[y.band] ??= { n: 0, batches: new Set(), scores: steps.map(stats) })
      g.n++
      g.batches.add(y.at)
      steps.forEach((step, i) => add(g.scores[i], y.delta + step, core))
      if (y.predicted < 30) {
        small.n++
        small.batches.add(y.at)
        boundedSteps.forEach((step, i) =>
          add(small.scores[i], y.delta + core.boundedOffset(y.predicted, step), core),
        )
      }
    }
  }
  for (const x of pairs.sort((a, b) => a.issued - b.issued)) {
    if (x.revised != null) {
      result.near.n++
      result.near.changed += +(x.revised !== x.delta)
      add(result.near.frozen, x.delta, core)
      add(result.near.trial, x.revised, core)
    }
    learnBefore(x.issued)
    const shift = select(groups[x.band])
    result.changed += +(shift !== 0)
    add(result.base, -x.delay * 60, core)
    add(result.frozen, x.delta, core)
    add(result.trial, x.delta + shift, core)
    const correction = core.boundedOffset(x.predicted, select(small, boundedSteps))
    bounded.changed += +(correction !== 0)
    add(bounded.trial, x.delta + correction, core)
    if (Number.isInteger(x.bounded) && x.bounded >= 0 && x.bounded <= 30) {
      const f = bounded.forward
      f.n++
      f.changed += +(x.bounded > 0)
      add(f.frozen, x.delta, core)
      add(f.trial, x.delta + x.bounded, core)
    }
    if (steps.includes(x.shadow)) {
      forward.n++
      forward.changed += +(x.shadow !== 0)
      add(forward.frozen, x.delta, core)
      add(forward.trial, x.delta + x.shadow, core)
    }
  }
  learnBefore(until + 1)
  result.boundedStep = select(small, boundedSteps)
  result.shifts = Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, select(g)]))
  return result
}
