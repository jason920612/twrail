import { scoreDeadlines, deadlineStats } from './metro-deadlines.mjs'
import { batchInputs } from '../src/receipt-study.js'
import { distinctUpdates } from '../src/minute-study.js'
import { blindSpans } from './metro-blind-spans.mjs'

export function newBlindLive() {
  return { clock: {}, nextId: 0, model: {}, receipts: {}, scores: [], at: 0 }
}
// Tick numbers can change on restart unless the batch clock and the ID
// counter are persisted with the pending forecasts. Never expose arrival
// or wall-clock seconds to the model.
function advance(state, rows, net, route, core) {
  const masked = batchInputs(rows, core, state.clock)
  const start = state.nextId
  for (const r of masked) r.id = state.nextId++
  const next = []
  const results = blindSpans(masked, net, route, core, state.model, next)
  return { start, results, next, tick: masked.at(-1)?.received }
}
export function seedBlindLive(snaps, day, net, route, core) {
  const state = newBlindLive()
  const rows = distinctUpdates(
    snaps.flatMap((s) => s.raw.map((r) => ({ ...r, day, received: s.at / 1000 }))),
  )
  if (rows.length) {
    advance(state, rows, net, route, core)
    state.at = snaps.at(-1).at
  }
  // Keep the running estimator, but never score forecasts made during replay.
  return state
}
export function updateBlindLive(state, raw, day, when, net, route, core) {
  if (!raw.length || when <= state.at) return
  const rows = raw.map((r) => ({ ...r, day, received: when / 1000 }))
  const { start, results, next, tick } = advance(state, rows, net, route, core)
  const history = (state.deadlines ??= [])
  history.push(...scoreDeadlines(rows, start, next.concat(results), (p) => state.receipts[p.issued]))
  if (history.length > 5000) state.deadlines = history.slice(-5000)
  for (const p of results) {
    const at = rows[p.id - start].at
    const issued = state.receipts[p.issued]
    if (!Number.isFinite(issued) || at - issued < 60) continue
    state.scores.push({
      i: p.i,
      base: Math.abs(at - p.base),
      trial: Math.abs(at - p.trial),
      refined: Math.abs(at - p.refined),
      ...(p.adaptive == null ? {} : { line: p.line, adaptive: Math.abs(at - p.adaptive) }),
    })
  }
  state.at = when
  state.receipts[tick] = when / 1000
  // A chain covers at most ten links of <=420 ordinal seconds each.
  for (const k of Object.keys(state.receipts)) if (tick - Number(k) > 4200) delete state.receipts[k]
  state.scores = state.scores.slice(-5000)
}
export function blindLiveStats(state) {
  const xs = state?.scores
  const deadlines = deadlineStats(state?.deadlines)
  if (!xs?.length) return deadlines ? { deadlines } : undefined
  const summarize = (rows) => {
    if (!rows.length) return
    const stats = (k, subset = rows) => {
      const errors = subset.map((x) => x[k]).sort((a, b) => a - b)
      return {
        mae: +(errors.reduce((s, x) => s + x, 0) / errors.length).toFixed(2),
        hits: errors.filter((x) => x <= 15).length,
        p95: errors[Math.ceil(errors.length * 0.95) - 1],
      }
    }
    const paired = rows.filter((r) => Number.isFinite(r.adaptive))
    const comparison = paired.length
      ? { n: paired.length, before: stats('refined', paired), after: stats('adaptive', paired) }
      : undefined
    return {
      comparison,
      n: rows.length,
      base: stats('base'),
      trial: stats('trial'),
      refined: stats('refined'),
    }
  }
  return {
    deadlines,
    ...summarize(xs),
    byLine: Object.fromEntries(
      Object.entries(
        Object.groupBy(
          xs.filter((x) => x.line && Number.isFinite(x.adaptive)),
          (x) => x.line,
        ),
      ).map(([line, items]) => [line, summarize(items).comparison]),
    ),
    near: summarize(xs.filter((x) => x.i < 5)),
    far: summarize(xs.filter((x) => x.i >= 5)),
  }
}
