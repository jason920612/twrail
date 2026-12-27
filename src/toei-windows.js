import { predictionKey } from './precision.js'

// A change of reported stop constrains only the source's state transition.
// It cannot establish a physical arrival time. Never feed these observations
// into precision.history or the bias learned from independent arrivals.
export const newStopWindows = () => ({ at: 0, last: {}, history: [] })
export function observeStopWindows(state, snap, trips, pending, core) {
  if (!(snap.at > state.at && snap.at <= snap.received)) return
  const current = {}
  const seen = new Set(state.history.map((x) => x.id))
  for (const t of trips) {
    const key = t.day + '/' + t.id.replace(/⁻$/, '')
    const row = snap.trips[key]
    if (
      !row?.stopped ||
      row.cancelled ||
      !Number.isInteger(row.seq) ||
      !(row.at > 0 && row.at <= snap.received && snap.received - row.at <= 60)
    )
      continue
    const i = t.calls.findIndex((c) => c[3] === row.seq)
    if (i < 0 || row.times?.some((e) => e[0] === row.seq && e[4])) continue
    const prev = state.last[key]
    if (prev && (prev.seq > row.seq || row.at < prev.at || (row.at === prev.at && prev.seq !== row.seq)))
      continue
    current[key] = { seq: row.seq, at: row.at }
    if (
      !prev ||
      i === 0 ||
      row.seq !== prev.seq + 1 ||
      t.calls[i - 1][3] !== prev.seq ||
      row.at - prev.at > 60
    )
      continue
    const id = predictionKey(t, i, t.day)
    const f = pending[id]
    if (!f || seen.has(id)) continue
    const left = prev.at * 1000 - f.issued,
      right = row.at * 1000 - f.issued,
      estimate = f.expected - f.issued
    if (!(left >= 60000 && right <= 86400000 && estimate >= 60000 && estimate <= 300000)) continue
    const gap = core.windowLoss(estimate, left, right)
    const worst = Math.max(Math.abs(left - estimate), Math.abs(right - estimate))
    seen.add(id)
    state.history.push({
      id,
      line: t.line,
      input: f.toeiInput,
      at: row.at,
      width: right - left,
      gap,
      worst,
      early: estimate < left,
    })
  }
  state.last = current
  state.at = snap.at
  state.history = state.history.slice(-5000)
}
export function stopWindowReport(state) {
  if (!state?.history.length) return
  const stats = (xs) => {
    const outside = xs.filter((x) => x.gap > 15000)
    const inside = xs.filter((x) => x.worst <= 15000).length
    const early = outside.filter((x) => x.early).length
    const mean = (k) => +(xs.reduce((sum, x) => sum + x[k], 0) / xs.length / 1000).toFixed(2)
    return {
      n: xs.length,
      inside,
      unknown: xs.length - inside - outside.length,
      early,
      late: outside.length - early,
      width: mean('width'),
      gap: mean('gap'),
    }
  }
  const lines = Object.entries(Object.groupBy(state.history, (x) => x.line))
    .map(([line, xs]) => ({ line, ...stats(xs) }))
    .sort((a, b) => b.n - a.n)
  const inputs = Object.entries(Object.groupBy(state.history, (x) => x.input ?? 'legacy')).map(
    ([key, xs]) => ({ key, ...stats(xs) }),
  )
  return { ...stats(state.history), lines, inputs }
}
