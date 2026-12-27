import { metroTiming } from './metro.js'
import { condition } from './quantized.js'
import {
  runtimeModel,
  predictRuntime,
  learnRuntime,
  terminalRuntime,
  learnTerminal,
} from './interval-runtime.js'

// The source timestamp has been truncated. Infer the distribution of
// ingestion lag from overlapping feasible intervals, without exact labels.
export function newLag() {
  const weights = Array.from({ length: 121 }, (_, s) => (s <= 45 ? 1 : 0.04))
  const total = weights.reduce((s, x) => s + x, 0)
  return weights.map((w) => Math.round((1e6 * w) / total))
}
export function inferReceipt(lag, minute, received, prior, core) {
  const base = minute * 60,
    end = Math.floor(received) - base
  if (end < 0 || end > 179) return condition(minute, prior, core, 1000, false)
  let total = 0,
    mass = 0
  const candidates = []
  for (let s = 0; s < 60; s++) {
    const delay = end - s
    if (delay < 0 || delay >= lag.length) continue
    const weight = Math.max(20, lag[delay])
    const x = base + s
    const posterior =
      weight *
      (prior ? 0.02 + 0.98 * Math.exp(-0.5 * ((x - prior.center) / Math.max(1, prior.sigma)) ** 2) : 1)
    total += posterior
    mass += weight
    candidates.push({ x, posterior, weight, delay })
  }
  // Learn only from the bin and receipt time, keeping train dynamics
  // out of the latency model. A floor allows recovery after a cadence change.
  const sample = new Uint32Array(lag.length)
  let center,
    acc = 0
  for (const c of candidates) {
    sample[c.delay] = Math.round((c.weight * 1e6) / mass)
    acc += c.posterior
    if (center === undefined && acc >= total / 2) center = c.x
  }
  for (let i = 0; i < lag.length; i++) lag[i] = core.lagMass(lag[i], sample[i])
  const sigma = Math.sqrt(candidates.reduce((s, c) => s + c.posterior * (c.x - center) ** 2, 0) / total)
  return { center, sigma }
}

// Process in actual backend receipt order. Freeze both predictions before
// matching later updates. Only the scorer sees the original seconds.
export function receiptForecasts(masked, route, core, state = {}) {
  const lag = (state.lag ??= newLag()),
    terminals = (state.terminals ??= {}),
    pending = new Map(state.pending),
    sections = new Map(state.sections),
    out = new Map()
  const key = (r, s) => [r.day, r.dest, s].join('/')
  const sorted = masked
    .slice()
    .sort(
      (a, b) =>
        a.received - b.received ||
        key(a, a.station).localeCompare(key(b, b.station)) ||
        a.minute - b.minute,
    )
  for (const r of sorted) {
    if (!r.station || !r.dest || !r.next || !Number.isFinite(r.received)) continue
    const k = key(r, r.station)
    const options = pending.get(k) || []
    const matches = options.filter(
      (p) =>
        p.issued < r.received &&
        r.received - p.issued <= 420 &&
        r.minute > p.minute &&
        Math.abs((r.minute - p.minute) * 60 - p.base) <= 85,
    )
    const prev = matches.length === 1 ? matches[0] : null
    const corrected = inferReceipt(lag, r.minute, r.received, prev?.corrected, core)
    const plain = prev
      ? condition(r.minute, prev.plain, core, 1000, false)
      : { center: r.minute * 60 + 30, sigma: 17.32 }
    if (prev) {
      pending.set(
        k,
        options.filter((p) => p !== prev),
      )
      out.set(r.id, {
        issued: prev.issued,
        plain: Math.round(prev.plain.center),
        corrected: Math.round(prev.corrected.center),
        current: corrected.center,
        baseline: plain.center,
      })
      if (prev.travel) learnTerminal(terminals, prev.section, prev.travel, prev.departure, r.minute)
      else learnRuntime(sections.get(prev.section), prev.departure, r.minute)
    }
    const base = Math.min(3500, 54 + route(r.station, r.next).len / 16)
    const section = r.station + '-' + r.next
    const timing = metroTiming(route, r.station, r.next)
    const travel = timing?.terminal ? timing.travel : undefined
    if (!travel && !sections.has(section)) sections.set(section, runtimeModel(timing?.total ?? base, 10))
    const grid = sections.get(section)
    const predict = (dep) =>
      travel ? terminalRuntime(terminals, section, travel, dep) : predictRuntime(grid, dep)
    const dest = key(r, r.next)
    pending.set(dest, [
      ...(pending.get(dest) || []).filter((p) => r.received - p.issued <= 420),
      {
        minute: r.minute,
        issued: r.received,
        plain: predict(plain),
        corrected: predict(corrected),
        travel,
        base,
        section,
        departure: plain,
      },
    ])
  }
  state.sections = [...sections]
  state.pending = [...pending]
  return out
}
export function receiptStudy(rows, route, core, state = {}) {
  const masked = rows.map(({ day, station, dest, next, at, received }, id) => ({
    day,
    station,
    dest,
    next,
    minute: Math.floor(at / 60),
    received,
    id,
  }))
  const forecasts = receiptForecasts(masked, route, core, state)
  const errors = { baseline: [], current: [], plain: [], corrected: [] }
  for (const [id, p] of forecasts) {
    const { at } = rows[id]
    if (at - p.issued < 30) continue
    for (const k in errors) errors[k].push(Math.abs(at - p[k]))
  }
  return errors
}

export function forwardBatch(state, raw, received, route, core) {
  if (!raw.length || received <= state.at) return
  const rows = raw.map((row) => ({ ...row, received }))
  const errors = receiptStudy(rows, route, core, state)
  state.pending = state.pending
    .map(([k, items]) => [k, items.filter((p) => received - p.issued <= 420)])
    .filter(([, items]) => items.length)
  state.history ??= []
  for (const [i, error] of errors.corrected.entries()) state.history.push([errors.plain[i], error])
  state.history = state.history.slice(-5000)
  state.at = received
  state.since ??= received
}
export function forwardStats(state) {
  const history = state.history || [],
    n = history.length
  const score = (i) =>
    n
      ? {
          mae: (history.reduce((a, p) => a + p[i], 0) / n).toFixed(2),
          hits: history.filter((p) => p[i] <= 15).length,
          p95: history.map((p) => p[i]).sort((a, b) => a - b)[Math.ceil(n * 0.95) - 1],
        }
      : null
  return {
    n,
    pending: state.pending?.reduce((s, [, xs]) => s + xs.length, 0) || 0,
    plain: score(0),
    corrected: score(1),
  }
}
