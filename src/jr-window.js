import { cdf } from './interval-runtime.js'

// A JR position report bounds a state transition, not a measured arrival.
// Keep one immutable forecast per continuous approach, keyed by train.
export const newWindows = () => ({
  pending: {},
  groups: {},
  sections: {},
  history: [],
  unmatched: 0,
  at: 0,
})
const shifts = Array.from({ length: 81 }, (_, i) => 3 * i - 120)
const initial = () => ({
  n: 0,
  raw: 0,
  trial: 0,
  misses: 0,
  trialMisses: 0,
  weights: shifts.map((s) => Math.exp(-0.5 * (s / 30) ** 2)),
})
function estimate(group, interpolate = true) {
  const sum = group.weights.reduce((a, b) => a + b, 0)
  let mass = 0
  for (const [i, s] of shifts.entries()) {
    mass += group.weights[i]
    if (mass >= sum / 2) {
      if (!interpolate) return s
      // Interpolate the median within its three-second bin.
      return Math.min(120, Math.max(-120, Math.round(s + 1.5 - (3 * (mass - sum / 2)) / group.weights[i])))
    }
  }
  return 0
}
function score(state, p, end, core) {
  const g = state.groups[p.key]
  const left = p.last - p.at,
    right = end - p.at
  const loss = (x) => core.windowLoss(x - p.at, left, right)
  const raw = loss(p.raw),
    trial = loss(p.trial),
    error = loss(p.expected)
  const worst = Math.max(Math.abs(p.expected - end), Math.abs(p.expected - p.last))
  state.history.push({ at: end, raw, error, width: end - p.last, trial, applied: p.applied, worst })
  g.n++
  g.raw += raw
  g.trial += trial
  g.misses += Number(raw > 15000)
  g.trialMisses += Number(trial > 15000)
  learn(g, p, end)
  const local = state.sections?.[p.sectionKey]
  if (local) {
    local.n++
    learn(local, p, end)
  }
}
function learn(g, p, end) {
  // Marginalize over the whole interval instead of training on its midpoint.
  let total = 0
  for (const [i, s] of shifts.entries()) {
    const center = p.raw + s * 1000
    const likelihood = cdf((end - center) / p.sigma) - cdf((p.last - center) / p.sigma)
    g.weights[i] *= 0.015 + 0.985 * likelihood
    total += g.weights[i]
  }
  for (let i = 0; i < g.weights.length; i++)
    g.weights[i] = (0.995 * g.weights[i]) / total + 0.005 / g.weights.length
}
export function updateWindows(state, snap, trips, route, core, issued) {
  if (!snap?.at || snap.at < state.at) return
  if (snap.at === state.at) {
    for (const row of snap.rows) {
      const p = state.pending[row.id]
      if (
        p &&
        !row.station &&
        p.last === (row.at ?? snap.at) &&
        p.dir === row.dir &&
        p.kind === row.kind &&
        p.dest === row.dest &&
        [row.a, row.b].includes(p.from) &&
        [row.a, row.b].includes(p.to)
      )
        row.window = p.window
    }
    return
  }
  const indexed = new Map(trips.map((t) => [t.id, t]))
  const completed = []
  for (const row of snap.rows) {
    const at = row.at ?? snap.at
    const p = state.pending[row.id]
    const t = indexed.get(row.id)
    const same = p && p.dir === row.dir && p.kind === row.kind && p.dest === row.dest
    if (p && at <= p.last) {
      if (same && at === p.last && !row.station && p.from === t?.calls[0][0] && p.to === t?.calls[1]?.[0])
        row.window = p.window
      continue
    }
    if (p) {
      const fresh = same && at - p.last <= 90000 && at - p.at <= 1200000
      if (fresh && !row.station && p.from === t?.calls[0][0] && p.to === t?.calls[1]?.[0]) {
        p.last = at
        row.window = p.window
        continue
      }
      if (fresh && row.station === p.to && at > p.issued) completed.push([p, at])
      else state.unmatched++
      delete state.pending[row.id]
    }
    if (row.station || !t || t.calls.length < 2 || issued - at > 90000 || at > issued + 5000) continue
    const [from, , dep] = t.calls[0],
      [to, arr] = t.calls[1]
    const metres = Math.min(100000, Math.max(1, Math.ceil(route(from, to).len)))
    const midnight = at - ((at + 32400000) % 86400000)
    const raw = midnight + arr * 1000
    if (raw <= issued || raw - at > 3600000 || arr <= dep) continue
    const key = [
      row.kind,
      row.entered && !row.initial ? 'observed' : 'unknown',
      Math.min(8, Math.floor(metres / 1000)),
    ].join('/')
    const g = (state.groups[key] ??= initial())
    const sectionKey = JSON.stringify([row.kind, from, to, !!(row.entered && !row.initial)])
    const local = ((state.sections ??= {})[sectionKey] ??= { n: 0, weights: initial().weights })
    const shift = state.legacy
      ? estimate(g, false)
      : core.sectionShift(estimate(g), estimate(local), Math.min(1000000, local.n))
    const floor = core.runFloor(metres, 360)
    const trial = Math.max(
      Math.ceil(issued / 1000 + 2) * 1000,
      midnight + (dep + floor) * 1000,
      raw + shift * 1000,
    )
    const applied = g.n >= 10 && g.trial < g.raw && g.trialMisses <= g.misses
    const expected = applied ? trial : raw
    const window = { from, to, expected, applied, samples: g.n, delta: (expected - raw) / 1000 }
    row.window = window
    state.pending[row.id] = {
      from,
      to,
      dir: row.dir,
      kind: row.kind,
      dest: row.dest,
      key,
      sectionKey,
      at,
      last: at,
      issued,
      raw,
      trial,
      expected,
      applied,
      window,
      sigma: Math.min(60000, 18000 + metres * 7),
    }
  }
  // All forecasts for this batch precede all learning from this batch.
  for (const [p, end] of completed) score(state, p, end, core)
  for (const [id, p] of Object.entries(state.pending))
    if (snap.at - p.last > 90000) {
      state.unmatched++
      delete state.pending[id]
    }
  state.history = state.history.slice(-10000)
  state.at = snap.at
}
export function windowStats(state) {
  const h = state.history,
    n = h.length
  const mean = (k) => (n ? +(h.reduce((s, x) => s + x[k], 0) / (1000 * n)).toFixed(2) : null)
  const miss = (k) => h.filter((x) => x[k] > 15000).length
  const inside = h.filter((x) => (x.worst ?? x.width + x.error) <= 15000).length
  const outside = miss('error')
  return {
    n,
    seeded: state.seeded ?? 0,
    inside,
    uncertain: n - inside - outside,
    pending: Object.keys(state.pending).length,
    unmatched: state.unmatched,
    raw: mean('raw'),
    error: mean('error'),
    width: mean('width'),
    miss: outside,
    rawMiss: miss('raw'),
    applied: h.filter((x) => x.applied).length,
  }
}
