// Train updates and vehicle timestamps describe provider states. None of
// these events are independent measurements of physical arrival.
export const newPaths = () => ({ paths: {}, lines: {}, history: [] })
export function pathTrial(t, row, times, snap, midnight, learner) {
  if (!(t.number >= 1 && t.number <= 4) || !row?.stopped || !(row.at <= snap.at) || snap.at - row.at > 60)
    return
  const index = t.calls.findIndex((c) => c[3] === row.seq)
  const anchor = times.get(row.seq)
  if (
    index < 0 ||
    !anchor?.[1] ||
    anchor[4] ||
    anchor[3] !== 30 ||
    anchor[1] > row.at ||
    row.at - anchor[1] > 600
  )
    return
  const path = [t.number, t.calls[index][0]]
  const offsets = {},
    keys = {}
  for (let i = index + 1; i < t.calls.length && i <= index + 8; i++) {
    const [station, a, , seq] = t.calls[i]
    path.push(station)
    const event = times.get(seq)
    if (!event?.[1] || event[3] !== 60 || event[4] || event[1] <= snap.at) continue
    const key = path.join('/')
    keys[seq] = key
    const xs = learner?.paths?.[key]
    if (!xs || xs.length < 3) continue
    const sorted = xs.slice().sort((a, b) => a - b)
    const duration = Math.round((sorted[(xs.length - 1) >> 1] + sorted[xs.length >> 1]) / 2)
    const estimate = anchor[1] + duration
    if (estimate <= snap.at || Math.abs(estimate - midnight - a) > 90) continue
    offsets[seq] = estimate - midnight - a
  }
  const g = learner?.lines?.[t.number]
  return {
    keys,
    anchor: anchor[1],
    offsets,
    previous: t.offsets,
    active: !!(g?.n >= 30 && g.trial < g.base && g.trialHits >= g.baseHits),
  }
}
export function learnPath(model, p, actual) {
  const duration = actual - p.anchor
  if (duration >= 15 && duration <= 1200) {
    const xs = (model.paths[p.key] ??= [])
    xs.push(duration)
    if (xs.length > 40) xs.shift()
  }
  if (p.trial == null || p.trial === p.base) return
  const base = Math.abs(actual - p.base),
    trial = Math.abs(actual - p.trial)
  const g = (model.lines[p.line] ??= { n: 0, base: 0, trial: 0, baseHits: 0, trialHits: 0 })
  g.n++
  g.base += base
  g.trial += trial
  g.baseHits += Number(base <= 15)
  g.trialHits += Number(trial <= 15)
  model.history.push({ base, trial, active: p.active })
}
export function pathStats(model, includeInactive = false) {
  if (!model) return
  const xs = model.history.filter((x) => includeInactive || x.active)
  if (!xs.length) return
  const stats = (k) => {
    const errors = xs.map((x) => x[k]).sort((a, b) => a - b)
    return {
      mae: +(errors.reduce((s, x) => s + x, 0) / xs.length).toFixed(2),
      hits: errors.filter((x) => x <= 15).length,
      p95: errors[Math.ceil(xs.length * 0.95) - 1],
    }
  }
  return { n: xs.length, base: stats('base'), trial: stats('trial') }
}
