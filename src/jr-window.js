import { newStationSpans, updateStationSpans, stationStats } from './jr-station.js'
import { passageEnd, forecastPassage, learnPassage } from './jr-passage.js'
import { cdf } from './interval-runtime.js'
import { expressShift } from './jr-service.js'
import { clockTrial, scoreClock, clockStats, inspectClocks, recheckApproach } from './jr-clock.js'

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
function closeRecheck(state, p, matched = false) {
  if (!p.recheck) return
  const counts = (state.rechecks ??= { matched: 0, unmatched: 0 })
  if (matched) counts.matched++
  else counts.unmatched++
}
function score(state, p, end, core, row) {
  const g = state.groups[p.key]
  const left = p.last - p.at,
    right = end - p.at
  const loss = (x) => core.windowLoss(x - p.at, left, right)
  const raw = loss(p.raw),
    trial = loss(p.trial),
    error = loss(p.expected)
  const worst = Math.max(Math.abs(p.expected - end), Math.abs(p.expected - p.last))
  const clock = scoreClock(state, p, row, core)
  if (clock?.recheck) learnPassage(state, p, row.stateSince, core, true)
  closeRecheck(state, p, !!clock?.recheck)
  state.history.push({ at: end, raw, error, width: end - p.last, trial, applied: p.applied, worst, clock })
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
  const indexed = new Map(trips.map((t) => [t.id, t]))
  const approaching = (p, row, t) =>
    (!row.station || (p.express && t?.expressApproach)) &&
    p.from === t?.calls[0][0] &&
    p.to === t?.calls[1]?.[0]
  if (snap.at === state.at) {
    for (const row of snap.rows) {
      const p = state.pending[row.id]
      if (
        p &&
        approaching(p, row, indexed.get(row.id)) &&
        p.last === (row.at ?? snap.at) &&
        p.dir === row.dir &&
        p.kind === row.kind &&
        p.dest === row.dest
      )
        row.window = p.window
    }
    return
  }
  if (!state.legacy) {
    inspectClocks(state, snap)
    updateStationSpans((state.stations ??= newStationSpans()), snap, indexed, route, core, issued)
  }
  const completed = []
  const passages = []
  for (const row of snap.rows) {
    const at = row.at ?? snap.at
    const p = state.pending[row.id]
    const t = indexed.get(row.id)
    const same = p && p.dir === row.dir && p.kind === row.kind && p.dest === row.dest
    if (p && at <= p.last) {
      if (same && at === p.last && approaching(p, row, t)) row.window = p.window
      continue
    }
    if (p) {
      const fresh = same && at - p.last <= 90000 && at - p.at <= 1200000
      if (fresh && approaching(p, row, t)) {
        if (p.clock && (row.stateSince !== p.clock.start || row.line !== p.clock.line)) {
          p.clock.invalid = true
          if (p.clock.applied) p.window = p.fallback
        }
        recheckApproach(state, p, row, t, issued, route, core)
        forecastPassage(state, p, core)
        if (p.clock?.invalid && p.window.recheck) {
          p.window = { ...p.window }
          delete p.window.recheck
        }
        p.last = at
        row.window = p.window
        continue
      }
      if (fresh && row.station === p.to && at > p.issued) completed.push([p, at, row])
      else {
        const end = fresh && passageEnd(p, row, t)
        if (end) passages.push([p, end])
        state.unmatched++
        closeRecheck(state, p)
      }
      delete state.pending[row.id]
    }
    if (
      !t ||
      (row.station && !t.expressApproach) ||
      t.calls.length < 2 ||
      issued - at > 90000 ||
      at > issued + 5000
    )
      continue
    const [from, , dep] = t.calls[0],
      [to, arr] = t.calls[1]
    const metres = Math.min(100000, Math.max(1, Math.ceil(route(from, to).len)))
    const midnight = at - ((at + 32400000) % 86400000)
    const raw = midnight + arr * 1000
    if (raw <= issued || raw - at > 3600000 || arr <= dep) continue
    const family = t.expressApproach ? 'express-' + row.jrService : row.kind
    const key = [
      family,
      row.entered && !row.initial ? 'observed' : 'unknown',
      Math.min(8, Math.floor(metres / 1000)),
    ].join('/')
    const g = (state.groups[key] ??= initial())
    const sectionKey = JSON.stringify([family, from, to, !!(row.entered && !row.initial)])
    const local = ((state.sections ??= {})[sectionKey] ??= { n: 0, weights: initial().weights })
    const shift = state.legacy
      ? estimate(g, false)
      : core.sectionShift(estimate(g), estimate(local), Math.min(1000000, local.n))
    const floor = core.runFloor(metres, 360)
    const adjusted = t.expressApproach
      ? expressShift(arr - dep, (at - midnight) / 1000 - dep, metres, shift)
      : null
    const trial = adjusted
      ? raw + adjusted.shift * 1000
      : Math.max(Math.ceil(issued / 1000 + 2) * 1000, midnight + (dep + floor) * 1000, raw + shift * 1000)
    const applied = trial > issued && g.n >= 10 && g.trial < g.raw && g.trialMisses <= g.misses
    const expected = applied ? trial : raw
    const window = { from, to, expected, applied, samples: g.n, delta: (expected - raw) / 1000 }
    if (adjusted) window.runShift = shift
    row.window = window
    const pending = (state.pending[row.id] = {
      from,
      to,
      dir: row.dir,
      kind: row.kind,
      dest: row.dest,
      key,
      sectionKey,
      express: !!t.expressApproach,
      at,
      last: at,
      issued,
      raw,
      trial,
      expected,
      applied,
      window,
      sigma: Math.min(60000, 18000 + metres * 7),
    })
    if (!state.legacy) {
      pending.clock = clockTrial(state, row, pending, metres, core)
      const c = pending.clock
      if (c?.applied) {
        pending.fallback = window
        pending.expected = c.candidate
        pending.applied = true
        row.window = pending.window = {
          ...window,
          expected: c.candidate,
          applied: true,
          delta: (c.candidate - raw) / 1000,
          clockStart: c.start,
          samples: state.clock.families[c.family].n,
          ...(c.direct === c.candidate ? { directSamples: c.samples, previous: c.weighted } : {}),
        }
      }
    }
  }
  // All forecasts for this batch precede all learning from this batch.
  for (const [p, end, row] of completed) score(state, p, end, core, row)
  for (const [p, end] of passages) learnPassage(state, p, end, core)
  for (const [id, p] of Object.entries(state.pending))
    if (snap.at - p.last > 90000) {
      state.unmatched++
      closeRecheck(state, p)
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
    stations: stationStats(state.stations),
    clock: clockStats(h, state.clockChecks),
    passages: state.passageStats ? { ...state.passageStats } : undefined,
    rechecks: state.rechecks
      ? { ...state.rechecks, pending: Object.values(state.pending).filter((p) => p.recheck).length }
      : undefined,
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
