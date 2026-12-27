import { metroTiming } from './metro.js'
import { residualKey, shiftedRuntime, updateShift } from './metro-shift.js'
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
export function receiptForecasts(masked, route, core, state = {}, batchOnly = false) {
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
    const independent = batchOnly ? inferBatch(r, null, core) : null
    const tracked = batchOnly ? trackBatch(r, prev?.track, core) : null
    const bounded = batchOnly ? trackBatch(r, prev?.bounded, core) : null
    const corrected = batchOnly
      ? inferBatch(r, prev?.corrected, core)
      : inferReceipt(lag, r.minute, r.received, prev?.corrected, core)
    const plain = prev
      ? condition(r.minute, prev.plain, core, 1000, false)
      : { center: r.minute * 60 + 30, sigma: 17.32 }
    if (prev) {
      pending.set(
        k,
        options.filter((p) => p !== prev),
      )
      out.set(r.id, {
        origin: prev.origin,
        adaptive: prev.adaptive,
        tracked: prev.track && Math.round(prev.track.center),
        bounded: prev.bounded && Math.round(prev.bounded.center),
        refined: tracked && Math.round(tracked.center),
        issued: prev.issued,
        plain: Math.round(prev.plain.center),
        corrected: Math.round(prev.corrected.center),
        current: corrected.center,
        baseline: plain.center,
      })
      if (batchOnly && prev.residual)
        updateShift((state.shifts ??= {}), prev.residual, independent.center - prev.start)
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
    const residual = batchOnly ? residualKey(r.station, r.next, timing) : undefined
    const seconds = shiftedRuntime(state.shifts, residual, core)
    const robustSeconds = batchOnly ? shiftedRuntime(state.shifts, residual, core, true) : null
    const forecast = predict(corrected)
    const advance = (estimate, elapsed) => ({
      center: estimate.center + (elapsed ?? forecast.center - corrected.center),
      // Independent process noise for travel and batch-boundary jitter.
      variance: estimate.variance + 6 ** 2 + 4 ** 2,
    })
    pending.set(dest, [
      ...(pending.get(dest) || []).filter((p) => r.received - p.issued <= 420),
      {
        minute: r.minute,
        issued: r.received,
        plain: predict(plain),
        corrected: forecast,
        ...(batchOnly
          ? {
              origin: r.id,
              residual,
              start: independent.center,
              adaptive: Math.round(seconds == null ? forecast.center : corrected.center + seconds),
              track: advance(tracked, seconds),
              bounded: advance(bounded, robustSeconds),
            }
          : {}),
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

// Only a batch ordinal and the nominal poll interval survive masking.
// Never use within-batch ordering, even if the provider sorts by seconds.
const cadence = 31
// Fuse the current batch interval with the forecast already issued at
// the previous station. Carry subsecond precision until scoring.
function trackBatch({ minute, start, stop }, prior, core) {
  const lo = minute * 60 + start
  const hi = minute * 60 + stop - 1
  const mid = (lo + hi) / 2
  const variance = (stop - start) ** 2 / 12
  if (!prior) return { center: mid, variance }
  const gain = core.batchGain(stop - start, Math.round(prior.variance * 100)) / 1e6
  const center = Math.max(lo, Math.min(hi, mid + gain * (prior.center - mid)))
  return { center, variance: variance * (1 - gain) }
}
export function batchInputs(rows, core, clock = {}) {
  const groups = new Map()
  for (const [id, { day, station, dest, next, at, received }] of rows.entries()) {
    if (!Number.isFinite(received)) continue
    if (!groups.has(received)) groups.set(received, [])
    groups.get(received).push({ day, station, dest, next, minute: Math.floor(at / 60), id })
  }
  let { last, ordinal = 0 } = clock
  const masked = []
  for (const batch of groups.values()) {
    ordinal++
    const counts = new Map()
    for (const r of batch) counts.set(r.minute, (counts.get(r.minute) || 0) + 1)
    const low = Math.min(...counts.keys()),
      high = Math.max(...counts.keys())
    const stable = batch.length >= 8 && batch.length <= 100000
    let end
    for (const r of batch) {
      let start = 0,
        stop = 60
      if (stable && high - low === 1) {
        const span = core.batchSpan(counts.get(r.minute), batch.length, cadence)
        if (r.minute === low) start = 60 - span
        else stop = end = span
      } else if (stable && high === low && last && last.day === r.day) {
        if (last.minute === low && last.end && last.end < 60) {
          start = last.end
          stop = end = Math.min(60, start + cadence)
        } else if (last.minute === low - 1) stop = end = cadence
      }
      masked.push({ ...r, received: ordinal * cadence, start, stop })
    }
    last = stable && high - low <= 1 ? { day: batch[0].day, minute: high, end } : undefined
  }
  Object.assign(clock, { last, ordinal })
  return masked
}
function inferBatch(r, prior, core) {
  const { minute, start, stop } = r
  if (stop <= start || stop - start === 60)
    return prior ? condition(minute, prior, core, 1000, false) : { center: minute * 60 + 30, sigma: 17.32 }
  const center = minute * 60 + (start + stop - 1) / 2
  const sigma = Math.hypot(5, (stop - start) / Math.sqrt(12))
  const weight = prior ? sigma ** 2 / (sigma ** 2 + prior.sigma ** 2) : 0
  const shift = prior ? weight * Math.max(-20, Math.min(20, prior.center - center)) : 0
  const base = minute * 60
  return { center: Math.max(base, Math.min(base + 59, Math.round(center + shift))), sigma }
}
// Score only after the masked model has frozen every prediction. The real
// receipt clock is never used for matching, training or estimating a time.
export function batchLeadStudy(rows, route, core) {
  const masked = batchInputs(rows, core)
  const predictions = receiptForecasts(masked, route, core, {}, true)
  const cutoff = Math.floor((((masked.at(-1)?.received || 0) / cadence) * 2) / 3) * cadence
  const groups = Object.fromEntries(
    ['under30', 'from30', 'from60', 'from120'].map((k) => [k, { tracked: [], bounded: [] }]),
  )
  for (const [id, p] of predictions) {
    if (p.issued <= cutoff) continue
    const at = rows[id].at
    const lead = at - rows[p.origin].received
    const group =
      groups[lead >= 120 ? 'from120' : lead >= 60 ? 'from60' : lead >= 30 ? 'from30' : 'under30']
    for (const k of ['tracked', 'bounded']) group[k].push(Math.abs(at - p[k]))
  }
  return groups
}
export function batchStudy(rows, route, core) {
  const masked = batchInputs(rows, core)
  const predictions = receiptForecasts(masked, route, core, {}, true)
  const cutoff = Math.floor((((masked.at(-1)?.received || 0) / cadence) * 2) / 3) * cadence
  const errors = {
    midpoint: [],
    baseline: [],
    current: [],
    refined: [],
    plain: [],
    corrected: [],
    adaptive: [],
    tracked: [],
    bounded: [],
  }
  for (const [id, p] of predictions) {
    if (p.issued <= cutoff) continue
    const at = rows[id].at
    errors.midpoint.push(Math.abs((at % 60) - 30))
    for (const k of [
      'baseline',
      'current',
      'refined',
      'plain',
      'corrected',
      'adaptive',
      'tracked',
      'bounded',
    ])
      errors[k].push(Math.abs(at - p[k]))
  }
  return errors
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
  const live = (state.batch ??= { clock: {}, issued: {}, history: [] })
  const inputs = batchInputs(rows, core, live.clock)
  const tick = inputs[0].received
  const predictions = receiptForecasts(inputs, route, core, live, true)
  // Wall time is available only to the scorer, never to the batch model.
  for (const [id, p] of predictions) {
    const at = rows[id].at
    if (at - live.issued[p.issued] >= 30) {
      live.history.push([Math.abs(at - p.plain), Math.abs(at - p.corrected)])
      if (Number.isFinite(p.adaptive)) {
        const pairs = (live.comparison ??= [])
        pairs.push([Math.abs(at - p.corrected), Math.abs(at - p.adaptive)])
        if (Number.isFinite(p.bounded) && Number.isFinite(p.tracked))
          (live.bounded ??= []).push([Math.abs(at - p.tracked), Math.abs(at - p.bounded)])
        if (Number.isFinite(p.tracked))
          (live.tracking ??= []).push([Math.abs(at - p.adaptive), Math.abs(at - p.tracked)])
      }
    }
  }
  live.issued[tick] = received
  for (const time of Object.keys(live.issued)) if (tick - Number(time) > 420) delete live.issued[time]
  live.pending = live.pending
    .map(([k, items]) => [k, items.filter((p) => tick - p.issued <= 420)])
    .filter(([, items]) => items.length)
  live.history = live.history.slice(-5000)
  if (live.comparison) live.comparison = live.comparison.slice(-5000)
  if (live.bounded) live.bounded = live.bounded.slice(-5000)
  if (live.tracking) live.tracking = live.tracking.slice(-5000)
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
    batch: state.batch ? forwardStats(state.batch) : undefined,
    comparison: state.comparison ? forwardStats({ history: state.comparison }) : undefined,
    bounded: state.bounded ? forwardStats({ history: state.bounded }) : undefined,
    tracking: state.tracking ? forwardStats({ history: state.tracking }) : undefined,
    pending: state.pending?.reduce((s, [, xs]) => s + xs.length, 0) || 0,
    plain: score(0),
    corrected: score(1),
  }
}
