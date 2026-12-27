// A forecast is immutable once published. The scorer never evaluates a revision
// produced with the same timestamp or the observation that it is trying to predict.
export const newAudit = () => ({ pending: {}, history: [], seen: {}, unverified: 0, bias: {} })
export function lockPredictions(audit, trips, issued, midnight, day) {
  for (const t of trips) {
    const next = t.calls.slice(1).find(([, arrival]) => midnight + arrival * 1000 > issued)
    if (!next) continue
    const [station, arrival] = next
    const expected = midnight + arrival * 1000
    const lead = expected - issued
    if (lead < 60000 || lead > 300000) continue
    const id = [day, t.id, station].join('|')
    if (audit.seen[id] || audit.pending[id]) continue
    const group = t.kind + '|' + station
    audit.pending[id] = { issued, expected, group, correction: t.adjustments?.[station] || 0 }
  }
}
export function evaluate(audit, events, now, core) {
  for (const e of events) {
    if (
      e.type !== 'arrival' ||
      !Number.isSafeInteger(e.actualMs) ||
      e.actualMs > now ||
      !(e.precisionMs > 0 && e.precisionMs <= 1000) ||
      !e.source ||
      typeof e.source !== 'string'
    )
      continue
    const id = [e.day, e.train, e.station].join('|'),
      f = audit.pending[id]
    if (!f || audit.seen[id] || e.actualMs <= f.issued || Math.abs(e.actualMs - f.expected) > 86400000)
      continue
    const diff = e.actualMs - f.expected
    const error = Math.abs(diff)
    const ok = core.onTarget(error) === 1
    audit.history.push({
      id,
      issued: f.issued,
      expected: f.expected,
      actual: e.actualMs,
      source: e.source,
      error,
      ok,
    })
    const b = (audit.bias[f.group] ??= { value: 0, n: 0 })
    const residual = Math.max(-86400, Math.min(86400, Math.round(diff / 1000) + f.correction))
    if (b.candidate != null && Math.abs(residual - b.candidate) < Math.abs(residual - b.value))
      b.value = b.candidate
    b.candidate = core.bias(b.value, residual)
    b.n++
    audit.seen[id] = now
    delete audit.pending[id]
  }
  for (const [id, f] of Object.entries(audit.pending)) {
    if (now - f.expected > 86400000) {
      audit.unverified++
      delete audit.pending[id]
    }
  }
  for (const [id, t] of Object.entries(audit.seen)) if (now - t > 2 * 86400000) delete audit.seen[id]
  audit.history = audit.history.slice(-10000)
}
export function summary(audit, now) {
  const errors = audit.history.map((h) => h.error).sort((a, b) => a - b)
  const n = errors.length,
    hits = audit.history.filter((h) => h.ok).length
  const pending = Object.values(audit.pending)
  const due = pending.filter((p) => p.expected <= now).length
  return {
    n,
    hits,
    overdue: audit.unverified + due,
    pending: pending.length - due,
    max: n ? errors.at(-1) : null,
    p95: n ? errors[Math.ceil(n * 0.95) - 1] : null,
    recentMiss: n ? audit.history.slice(-50).filter((h) => !h.ok).length / Math.min(n, 50) : null,
  }
}
export function applyBias(trips, bias) {
  if (!bias) return trips
  for (const t of trips) {
    for (let i = 1; i < t.calls.length; i++) {
      const call = t.calls[i],
        b = bias[t.kind + '|' + call[0]]
      if (!b || b.n < 3 || !b.value) continue
      const min = t.calls[i - 1][2] + 1 - call[1],
        max = (t.calls[i + 1]?.[1] ?? Infinity) - 1 - call[2]
      if (min > max || min > 0 || max < 0) continue
      const correction = Math.max(min, Math.min(max, b.value))
      call[1] += correction
      call[2] += correction
      if (t.bounds) t.bounds[i] = t.bounds[i].map((x) => x + correction)
      ;(t.adjustments ??= {})[call[0]] = correction
    }
  }
  return trips
}
