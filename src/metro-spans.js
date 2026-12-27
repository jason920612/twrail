import { bufferProfile, freezeBuffers, learnBuffers, newBuffers } from './metro-buffers.js'
// The anonymous train identifier and the full ordered stop sequence must
// remain consistent. Losing a station report breaks the learning chain.
export const newMetroSpans = () => ({ at: 0, paths: {}, pending: {}, checks: {}, history: [] })
const depth = 10
const limit = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
function active(xs) {
  if (!xs || xs.length < 40) return false
  let loss = 0,
    hits = 0
  for (const x of xs) {
    loss += x.trial - x.base
    hits += Number(x.trial <= 15) - Number(x.base <= 15)
  }
  return loss < 0 && hits >= 0
}
export function spanCorrection(ds, base, core) {
  if (!ds || ds.length < 3) return 0
  const a = ds.slice().sort((a, b) => a - b)
  const mid = a[(a.length - 1) >> 1] + a[a.length >> 1]
  // Center on the sample median. Preserve half seconds, and bound the
  // contribution of every journey using the same Codelang rule as the blind study.
  const sum = a.reduce((s, d) => s + core.boundedResidual(0, limit(mid - 2 * d, -180, 180)), 0)
  const delta = limit(Math.round((mid + sum / a.length) / 2 - base), -120, 120)
  return core.sectionShift(0, delta, a.length)
}
export function updateMetroSpans(state, trips, when, core, observeBuffers) {
  if (when <= state.at) return []
  const midnight = when - ((when + 28800000) % 86400000)
  const open = Array.from({ length: depth + 1 }, (_, i) => active(state.checks[i]))
  const buffers = (state.buffers ??= newBuffers()),
    profile = bufferProfile(buffers),
    records = []
  const scored = [],
    updates = []
  for (const t of trips) {
    const calls = t.calls
    const at = midnight + calls[0][1] * 1000
    let queue = state.pending[t.id] || []
    const last = queue.at(-1)
    if (last?.at >= at) continue
    if (last && (last.path[1] !== calls[0][0] || last.dest !== calls.at(-1)[0] || at - last.at > 420000))
      queue = []
    const path = calls.slice(0, depth + 1).map((c) => c[0])
    for (const [j, p] of queue.entries()) {
      const i = queue.length - j
      if (
        p.path[i] !== path[0] ||
        queue.slice(j).some((q, n) => p.path[n] !== q.path[0]) ||
        p.issued >= at ||
        !p.targets[i]
      )
        continue
      const target = p.targets[i]
      const duration = (at - p.at) / 1000
      if (!p.seed && at - p.issued >= 60000) {
        const expected = target.used ? target.trial : target.base
        records.push({ i, issued: p.issued, delta: duration - expected, ...p.buffers?.[i] })
      }
      if (i < 2) continue
      const key = p.path.slice(0, i + 1).join('/')
      updates.push({ key, duration })
      if (p.seed || !target.tested || at - p.issued < 60000) continue
      const base = Math.abs(duration - target.base),
        trial = Math.abs(duration - target.trial)
      scored.push({
        i,
        issued: p.issued,
        base,
        trial,
        selected: target.used ? trial : base,
        used: target.used,
      })
    }
    const targets = calls[1] ? { 1: { base: calls[1][1] - calls[0][1] } } : {},
      offsets = {}
    for (let i = 2; i < path.length; i++) {
      const [, a, d] = calls[i]
      const base = a - calls[0][1]
      const key = path.slice(0, i + 1).join('/')
      const ds = state.paths[key]
      const raw = spanCorrection(ds, base, core)
      // Preserve dwell and at least half of each adjacent running interval.
      const earlier = Math.floor(Math.max(0, a - calls[i - 1][2]) / 4)
      const later = Math.floor(Math.max(0, (calls[i + 1]?.[1] ?? d + 480) - d) / 4)
      const shift = limit(raw, -earlier, later)
      const used = open[i] && shift !== 0
      targets[i] = { base, trial: base + shift, tested: ds?.length >= 3, used }
      if (used) offsets[i] = shift
    }
    state.pending[t.id] = [
      ...queue.slice(1 - depth),
      {
        at,
        issued: when,
        path,
        dest: calls.at(-1)[0],
        targets,
        offsets,
        buffers: freezeBuffers(t, profile, path.length - 1),
      },
    ]
  }
  // Never let the order of trains in a single download affect their forecasts.
  learnBuffers(buffers, records)
  if (observeBuffers) observeBuffers(records)
  for (const { key, duration } of updates) {
    const xs = (state.paths[key] ??= [])
    xs.push(duration)
    if (xs.length > 30) xs.shift()
  }
  for (const x of scored) {
    const xs = (state.checks[x.i] ??= [])
    xs.push(x)
    if (xs.length > 200) xs.shift()
  }
  for (const [id, q] of Object.entries(state.pending))
    if (when - q.at(-1).at > 420000) delete state.pending[id]
  state.at = when
  state.history = [...state.history, ...scored].slice(-5000)
  return scored
}
export function applyMetroSpan(state, t, at) {
  const p = state?.pending[t.id]?.at(-1)
  if (t.spanOffsets || !p || at !== p.at || p.path.some((s, i) => s !== t.calls[i]?.[0])) return t
  for (const [i, b] of Object.entries(p.buffers || {})) {
    if (b.late > b.base || b.early > b.base) (t.metroBuffers ??= {})[i] = b
  }
  for (const [i, shift] of Object.entries(p.offsets)) {
    const c = t.calls[i]
    if (!c || c[0] !== p.path[i]) continue
    if (c[1] + shift <= t.calls[i - 1][2] || c[2] + shift >= (t.calls[+i + 1]?.[1] ?? Infinity)) continue
    c[1] += shift
    c[2] += shift
    ;(t.spanOffsets ??= {})[i] = shift
  }
  return t
}
export function spanReport(rows) {
  if (!rows?.length) return
  const score = (k) => {
    const xs = rows.map((r) => r[k]).sort((a, b) => a - b)
    return {
      mae: +(xs.reduce((s, x) => s + x, 0) / xs.length).toFixed(2),
      hits: xs.filter((x) => x <= 15).length,
      p95: xs[Math.ceil(xs.length * 0.95) - 1],
    }
  }
  return {
    n: rows.length,
    used: rows.filter((x) => x.used).length,
    base: score('base'),
    selected: score('selected'),
    trial: score('trial'),
  }
}
