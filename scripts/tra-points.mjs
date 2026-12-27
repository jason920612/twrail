import { profiles, inferCalls, distinctReports } from '../src/quantized.js'

// Compare only changed stop forecasts, frozen before any new TDX snapshot.
// The later label is a reported minute of delay, not an arrival timestamp.
export function lockMethods(audit, day, trips, filter, snap, now, core, scale = false) {
  if (
    !snap?.at ||
    filter?.at !== snap.at ||
    snap.at <= (audit.at || 0) ||
    snap.at > now ||
    (snap.received ?? 0) > now
  )
    return false
  const midnight = Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000
  if (snap.at < midnight || now - snap.at >= 5400000) return false
  const pending = (audit.pending ??= {})
  audit.history ??= []
  audit.expired ??= 0
  for (const row of distinctReports(snap.rows)) {
    const key = [day, row.id, row.station].join('|'),
      p = pending[key]
    if (
      !p ||
      p.issued >= snap.at ||
      snap.at - p.issued > 5400000 ||
      !Number.isInteger(row.delay) ||
      row.delay < 0 ||
      row.delay > 240
    )
      continue
    const label = p.scheduled + row.delay * 60
    if (label - 30 < p.issued / 1000 + 60 || label - 180 > snap.at / 1000 || label + 900 < snap.at / 1000)
      continue
    audit.history.push({
      key,
      issued: p.issued,
      at: snap.at,
      original: core.minuteLoss(p.original - row.delay * 60, 30, 60),
      chosen: core.minuteLoss(p.chosen - row.delay * 60, 30, 60),
    })
    delete pending[key]
  }
  for (const [key, p] of Object.entries(pending))
    if (!key.startsWith(day + '|') || now - p.issued > 5400000) {
      delete pending[key]
      audit.expired++
    }
  audit.history = audit.history.slice(-5000)
  const seen = new Set(audit.history.map((x) => x.key))
  const refs = profiles(trips)
  for (const t of trips) {
    const state = filter.trains[t.id]
    if (!state || state.at !== snap.at) continue
    if (
      scale ? !state.useTraffic || !state.traffic || (state.trafficFactor ?? 1) === 1 : !state.methodSamples
    )
      continue
    const chosen = inferCalls(t, state, refs, core, now).calls
    const prior = scale ? { ...state, trafficFactor: 1 } : { ...state, method: state.defaultMethod }
    const original = inferCalls(t, prior, refs, core, now).calls
    for (let i = state.index + 1; i < t.calls.length; i++) {
      const [s, scheduled] = t.calls[i]
      if (chosen[i][1] === original[i][1] || t.calls.some((c, k) => k !== i && c[0] === s)) continue
      const key = [day, t.id, s].join('|')
      if (pending[key] || seen.has(key)) continue
      const lead = Math.min(original[i][1], chosen[i][1]) - (now - midnight) / 1000
      if (lead < 60 || Math.max(original[i][1], chosen[i][1]) - (now - midnight) / 1000 > 3600) continue
      pending[key] = {
        issued: now,
        scheduled: midnight / 1000 + scheduled,
        chosen: chosen[i][1] - scheduled,
        original: original[i][1] - scheduled,
      }
    }
  }
  audit.at = snap.at
  return true
}
export function methodSummary(audit) {
  const history = audit.history || []
  const avg = (k) =>
    history.length ? +(history.reduce((s, x) => s + x[k], 0) / history.length).toFixed(1) : null
  return {
    n: history.length,
    pending: Object.keys(audit.pending || {}).length,
    expired: audit.expired || 0,
    original: avg('original'),
    chosen: avg('chosen'),
  }
}
