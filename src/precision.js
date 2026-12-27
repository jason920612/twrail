// A forecast is immutable once published. The scorer never evaluates a revision
// produced with the same timestamp or the observation that it is trying to predict.
export const newAudit = () => ({ pending: {}, history: [], seen: {}, unverified: 0, bias: {} })
export function previousService(trips, day) {
  return trips
    .filter((t) => t.calls.at(-1)[1] >= 86400)
    .map((t) => ({
      ...t,
      day,
      id: t.id + '⁻',
      calls: t.calls.map(([s, a, d, ...rest]) => [s, a - 86400, d - 86400, ...rest]),
    }))
}
export const biasGroup = (t, station) => [t.toei ? '都營' + t.number : t.kind, station].join('|')
function arrivalKey(day, train, station, sequence) {
  if (
    ![day, train, station].every((x) => typeof x === 'string' && x.length && !x.includes('|')) ||
    !/^\d{8}$/.test(day)
  )
    return
  const key = [day, train, station]
  if (train.startsWith('T·')) {
    if (!Number.isSafeInteger(sequence) || sequence < 0) return
    key.push(sequence)
  }
  return key.join('|')
}
export function predictionKey(t, i, day) {
  const [station, , , sequence] = t.calls[i]
  return arrivalKey(t.day || day, t.id.replace(/⁻$/, ''), station, t.toei ? sequence : undefined)
}
export function liveAudit(audit, now, day) {
  const locked = {}
  const bounded = {}
  const revisions = {}
  const near = { waiting: 0, late: 0, n: 0, changed: 0, baseHits: 0, hits: 0, baseError: 0, error: 0 }
  for (const [key, f] of Object.entries(audit.pending)) {
    if (f.near?.issued <= now) near.waiting++
    if (f.expected >= now - 300000 && f.issued <= now) {
      locked[key] = [f.issued, f.expected]
      if (f.near?.issued <= now) revisions[key] = [f.near.issued, f.near.expected]
      if (f.traBound > 0) bounded[key] = f.traBound
    }
  }
  const paired = { n: 0, base: 0, trial: 0, baseLate: 0, trialLate: 0, error: 0, trialError: 0 }
  for (const h of audit.history) {
    if (h.near) {
      if (h.near.issued >= h.actual) near.late++
      else {
        near.n++
        near.changed += +(h.near.expected !== h.expected)
        near.baseHits += +h.ok
        near.hits += +h.near.ok
        near.baseError += h.error
        near.error += h.near.error
      }
    }
    if (!(h.traBound > 0)) continue
    const base = h.expected - h.actual,
      trial = base + h.traBound * 1000
    paired.n++
    paired.base += +h.ok
    paired.trial += +(Math.abs(trial) <= 15000)
    paired.baseLate += +(base > 15000)
    paired.trialLate += +(trial > 15000)
    paired.error += Math.abs(base)
    paired.trialError += Math.abs(trial)
  }
  return { ...summary(audit, now), day, locked, bounded, paired, revisions, near }
}
export function traValidation(audit) {
  const recent = audit.history.filter((h) => !h.id.split('|')[1].startsWith('H')).slice(-50)
  return {
    n: recent.length,
    recentMiss: recent.length ? recent.filter((h) => !h.ok).length / recent.length : null,
  }
}
export function lockPredictions(audit, trips, issued, midnight, day, shadow) {
  for (const t of trips) {
    if (t.metro || t.cancelled || (t.toei && !t.motion)) continue
    const times = t.motion || t.calls
    const reported =
      t.quantized?.anchor?.index ?? (t.observed ? t.calls.findIndex((c) => c[0] === t.observed) : -1)
    for (let i = 1; i < times.length; i++) {
      if (i <= reported || (t.toei && t.calls[i][3] <= t.reportSequence)) continue
      const [station, arrival] = times[i]
      const expected = midnight + arrival * 1000
      const lead = expected - issued
      if (!Number.isSafeInteger(expected)) continue
      // The original clock determines the checkpoint even if the new
      // estimate has shifted outside the initial lock window.
      if (lead <= 0 || lead > 86400000) continue
      const sequence = t.toei ? t.calls[i][3] : undefined
      const id = predictionKey(t, i, day)
      if (!id || audit.seen[id]) continue
      const first = audit.pending[id]
      if (first) {
        const remaining = first.expected - issued
        if (!first.near && issued > first.issued && remaining >= 30000 && remaining <= 105000)
          first.near = { issued, expected }
        continue
      }
      if (lead < 60000 || lead > 300000) continue
      const group = biasGroup(t, station)
      audit.pending[id] = { issued, expected, group, correction: t.adjustments?.[sequence ?? station] || 0 }
      const trial = shadow?.(t, i, arrival)
      const shift = trial?.shift ?? trial
      if (Number.isInteger(shift)) audit.pending[id].traShadow = shift
      if (Number.isInteger(trial?.bounded) && trial.bounded >= 0 && trial.bounded <= 30)
        audit.pending[id].traBound = trial.bounded
      if (t.toei) audit.pending[id].toeiInput = t.realtime ? 'dynamic' : t.tramCarry ? 'carry' : 'schedule'
    }
  }
}
export function evaluate(audit, events, now, core) {
  for (const e of events) {
    if (
      !e ||
      e.type !== 'arrival' ||
      !Number.isSafeInteger(e.actualMs) ||
      e.actualMs > now ||
      !Number.isFinite(e.precisionMs) ||
      !(e.precisionMs > 0 && e.precisionMs <= 1000) ||
      typeof e.source !== 'string' ||
      !e.source.trim()
    )
      continue
    const id = arrivalKey(e.day, e.train, e.station, e.sequence),
      f = audit.pending[id]
    if (!f || audit.seen[id] || e.actualMs <= f.issued || Math.abs(e.actualMs - f.expected) > 86400000)
      continue
    const diff = e.actualMs - f.expected
    const error = Math.abs(diff)
    const ok = core.onTarget(error) === 1
    const near = f.near && { ...f.near }
    if (near && near.issued < e.actualMs) {
      near.error = Math.abs(near.expected - e.actualMs)
      near.ok = near.error <= 86400000 && core.onTarget(near.error) === 1
    }
    audit.history.push({
      ...(near ? { near } : {}),
      id,
      issued: f.issued,
      expected: f.expected,
      actual: e.actualMs,
      ...(f.toeiInput ? { toeiInput: f.toeiInput } : {}),
      ...(f.traShadow != null ? { traShadow: f.traShadow } : {}),
      ...(f.traBound != null ? { traBound: f.traBound } : {}),
      source: e.source,
      precisionMs: e.precisionMs,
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
    mae: n ? Math.round(errors.reduce((a, b) => a + b, 0) / n) : null,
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
        b = bias[biasGroup(t, call[0])]
      if (!b || b.n < 3 || !b.value) continue
      const min = Math.max(t.calls[i - 1][2], t.motion?.[i - 1]?.[2] ?? -Infinity) + 1 - call[1],
        max = (t.calls[i + 1]?.[1] ?? Infinity) - 1 - call[2]
      if (min > max || min > 0 || max < 0) continue
      const correction = Math.max(min, Math.min(max, b.value))
      call[1] += correction
      call[2] += correction
      // Independently observed early arrivals may lengthen the stop.
      // Never convert those seconds into a pre-schedule departure.
      const floor = t.quantized?.scheduledDepartures?.[i]
      if (call[2] < floor) {
        const remaining = t.quantized.dwellCuts[i] - (floor - call[2])
        if (remaining > 0) t.quantized.dwellCuts[i] = remaining
        else delete t.quantized.dwellCuts[i]
        call[2] = floor
      }
      if (t.bounds) t.bounds[i] = t.bounds[i].map((x) => x + correction)
      ;(t.adjustments ??= {})[call[0]] = correction
    }
  }
  return trips
}
