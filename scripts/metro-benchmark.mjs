import { batchInputs, receiptForecasts } from '../src/receipt-study.js'
import { residualKey, shiftedRuntime, updateShift } from '../src/metro-shift.js'
import { metroTiming } from '../src/metro.js'

// Freeze both predictions for a report before scoring a later match.
// Pair selection uses minute bins alone. Only the map variants see the
// exact seconds once the corresponding source record has arrived.
export function compareMetro(rows, route, core, report) {
  const masked = batchInputs(rows, core)
  const pairs = receiptForecasts(masked, route, core, {}, true)
  const cutoff = Math.floor((((masked.at(-1)?.received || 0) / 31) * 2) / 3) * 31
  const history = {},
    previous = {},
    pending = new Map()
  const results = { all: [], terminal: [], through: [] }
  for (const r of masked) {
    const match = pairs.get(r.id)
    const prev = pending.get(match?.origin)
    if (prev) {
      const { key, old, adapted, issued, at } = prev
      const elapsed = rows[r.id].at - at
      if (issued > cutoff) {
        const row = [
          Math.abs(elapsed - old),
          Math.abs(elapsed - adapted),
          Math.abs(elapsed - (key.pool === 'terminal' ? adapted : old)),
        ]
        results.all.push(row)
        results[key.pool].push(row)
      }
      if (elapsed > 0 && Math.abs(elapsed - adapted) <= Math.min(70, adapted * 0.48))
        updateShift(history, key, elapsed)
      if (elapsed > 0 && Math.abs(elapsed - old) <= Math.min(70, old * 0.48)) {
        const m = (previous[key.section] ??= { value: old, n: 0 })
        if (m.candidate != null && Math.abs(m.candidate - elapsed) < Math.abs(m.value - elapsed))
          m.value = m.candidate
        m.candidate = core.learn(m.value, elapsed, Math.min(12, m.n + 1))
        m.n++
      }
    }
    const key = residualKey(r.station, r.next, metroTiming(route, r.station, r.next))
    if (!key) continue
    const m = previous[key.section]
    const old = core.forecast(Math.min(600, key.base), m?.value || 0, Math.min(m?.n || 0, 100), 0)
    const adapted = shiftedRuntime(history, key, core) ?? old
    pending.set(r.id, { key, old, adapted, issued: r.received, at: rows[r.id].at })
  }
  return Object.fromEntries(
    Object.entries(results).map(([k, xs]) => [
      k,
      {
        original: report(xs.map((x) => x[0])),
        adaptive: report(xs.map((x) => x[1])),
        terminalOnly: report(xs.map((x) => x[2])),
      },
    ]),
  )
}
