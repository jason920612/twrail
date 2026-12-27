import { scoreDeadlines, deadlineStats } from './metro-deadlines.mjs'
import { metroLines, metroTiming } from '../src/metro.js'
import { spanCorrection } from '../src/metro-spans.js'
import { residualKey, shiftedRuntime, updateShift } from '../src/metro-shift.js'
import { batchInputs, receiptForecasts } from '../src/receipt-study.js'

function pathFor(net, r) {
  let result
  for (const line of metroLines) {
    const ids = net.lines[line]
    if (!ids) continue
    const a = ids.indexOf(r.station),
      b = ids.indexOf(r.dest)
    if (a < 0 || b < 0 || a === b) continue
    const path = a < b ? ids.slice(a, b + 1) : ids.slice(b, a + 1).reverse()
    if (path[1] !== r.next) continue
    if (result && result.path.join('/') !== path.join('/')) return
    result = { path, line: line.split(' · ')[0] }
  }
  if (result) return { line: result.line, path: result.path.slice(0, 11) }
}
// The input is already masked. Only the ordinal batch clock, inferred minute
// window and public route are available. Freeze the entire path on issue.
export function blindSpans(masked, net, route, core, state = {}, nextStation) {
  const pairs = receiptForecasts(masked, route, core, (state.link ??= {}), true)
  if (nextStation)
    for (const [id, p] of pairs)
      nextStation.push({ id, issued: p.issued, origin: p.origin, adaptive: p.bounded })
  const issued = new Map(state.issued),
    paths = (state.paths ??= {}),
    refined = (state.refined ??= {}),
    gains = (state.gains ??= {}),
    shifts = (state.shifts ??= {}),
    out = []
  for (const batch of Object.values(Object.groupBy(masked, (r) => r.received))) {
    const updates = []
    for (const [id, p] of issued) if (batch[0].received - p.tick > 420) issued.delete(id)
    batch.sort(
      (a, b) =>
        String(a.dest).localeCompare(String(b.dest)) ||
        String(a.station).localeCompare(String(b.station)) ||
        a.minute - b.minute,
    )
    for (const r of batch) {
      const resolved = pathFor(net, r)
      if (!resolved) continue
      const { line, path } = resolved
      const match = pairs.get(r.id),
        prior = issued.get(match?.origin)
      const center = r.minute * 60 + (r.start + r.stop - 1) / 2
      const start = match?.refined ?? Math.round(center)
      const chain = []
      for (const p of prior?.chain ?? []) {
        const i = p.path.indexOf(r.station)
        if (i !== p.index + 1) continue
        if (i < 10) chain.push({ ...p, index: i })
        const elapsed = Math.round(center - p.center)
        if (elapsed <= 0) continue
        // Estimate elapsed time relative to the previous station's filtered
        // start. Use an independent endpoint to avoid training on the ETA itself.
        const elapsedFromStart = Math.round(center - p.start)
        const segment = p.path.slice(0, i + 1).join('/')
        if (elapsedFromStart > 0) updates.push({ segment, elapsedFromStart })
        if (i === 1) {
          updates.push({ residual: p.residual, elapsed })
          continue
        }
        const key = p.path.slice(0, i + 1).join('/')
        updates.push({ key, elapsed })
        const target = p.targets[i]
        if (target?.fast != null) {
          const saved = Math.abs(center - target.refined) - Math.abs(center - target.fast)
          updates.push({ dest: p.pathDest, saved })
        }
        if (target) out.push({ origin: p.origin, id: r.id, issued: p.issued, i, ...p.targets[i] })
      }
      const targets = {}
      const history = gains[r.dest] || []
      const weight = core.recentWeight(
        Math.max(
          0,
          Math.min(
            120000,
            history.reduce((s, x) => s + x, 0),
          ),
        ),
        history.length,
      )
      let recent = 0
      let seconds = 0,
        adjusted = 0,
        residual
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1],
          b = path[i]
        const key = residualKey(a, b, metroTiming(route, a, b))
        if (!key) break
        const segment = refined[a + '/' + b]
        recent += key.base + spanCorrection(segment?.slice(-3), key.base, core)
        adjusted += key.base + spanCorrection(segment, key.base, core)
        seconds += shiftedRuntime(shifts, key, core, true) ?? key.base
        if (i === 1) {
          residual = key
          continue
        }
        const xs = paths[path.slice(0, i + 1).join('/')]
        if (xs?.length >= 3) {
          const durations = refined[path.slice(0, i + 1).join('/')]
          const stable = start + adjusted + spanCorrection(durations, adjusted, core)
          const short = start + recent + spanCorrection(durations?.slice(-3), recent, core)
          const fast = Math.round((stable + short) / 2)
          targets[i] = {
            base: start + seconds,
            trial: start + seconds + spanCorrection(xs, seconds, core),
            line,
            refined: stable,
            fast,
            adaptive: stable + Math.round((weight * (fast - stable)) / 1000),
          }
        }
      }
      chain.push({
        pathDest: r.dest,
        origin: r.id,
        index: 0,
        path,
        targets,
        center,
        start,
        issued: r.received,
        residual,
      })
      issued.set(r.id, { chain, tick: r.received })
      if (prior) issued.delete(match.origin)
    }
    for (const { key, elapsed, residual, segment, elapsedFromStart, dest, saved } of updates) {
      if (saved != null) {
        const h = (gains[dest] ??= [])
        h.push(saved)
        if (h.length > 60) h.shift()
        continue
      }
      if (segment) {
        const xs = (refined[segment] ??= [])
        xs.push(elapsedFromStart)
        if (xs.length > 30) xs.shift()
        continue
      }
      if (!key) {
        updateShift(shifts, residual, elapsed)
        continue
      }
      const xs = (paths[key] ??= [])
      xs.push(elapsed)
      if (xs.length > 30) xs.shift()
    }
  }
  state.issued = [...issued]
  // Discard unmatched prior-day associations once the ordinal horizon expires.
  const tick = masked.at(-1)?.received
  if (tick)
    state.link.pending = state.link.pending
      .map(([k, items]) => [k, items.filter((p) => tick - p.issued <= 420)])
      .filter(([, items]) => items.length)
  return out
}
export function compareBlindSpans(rows, net, route, core, report) {
  const masked = batchInputs(rows, core)
  const cutoff = Math.floor((((masked.at(-1)?.received ?? 0) / 31) * 2) / 3) * 31
  // Both wall clocks are confined to evaluation.
  const next = []
  const all = blindSpans(masked, net, route, core, {}, next)
  const start = masked.find((r) => r.received > cutoff)?.id ?? rows.length
  const deadlines = deadlineStats(
    scoreDeadlines(rows.slice(start), start, next.concat(all), (p) =>
      p.issued > cutoff ? rows[p.origin].received : undefined,
    ),
  )
  const forecasts = all.filter((p) => p.issued > cutoff && rows[p.id].at - rows[p.origin].received >= 60)
  const stats = (xs) =>
    Object.fromEntries(
      ['base', 'trial', 'refined', 'adaptive'].map((k) => [
        k,
        report(xs.map((p) => Math.abs(rows[p.id].at - p[k]))),
      ]),
    )
  return {
    deadlines,
    all: stats(forecasts),
    byLine: Object.fromEntries(
      Object.entries(Object.groupBy(forecasts, (p) => p.line)).map(([line, xs]) => [line, stats(xs)]),
    ),
    byStops: Object.fromEntries(
      Object.entries(Object.groupBy(forecasts, (p) => p.i)).map(([i, xs]) => [i, stats(xs)]),
    ),
  }
}
