import { gap } from './quantized.js'
// Learn how often the decaying delay estimate misses the next report by >15s. Minute reports are a drift proxy only.
// An age bucket and the preceding disruption regime partition the validation set.
export function predicted(delay, minutes) {
  return Math.round(delay * 60 * Math.exp(-Math.max(0, minutes - 5) / 45)) / 60
}
export function assess(state, now, model, core, validation) {
  const age = Math.max(0, (now - (state.at || 0)) / 60000)
  const bucket = [5, 10, 20, 40, 80].find((t) => age < t) || 160
  const rank = state.rapid || 0
  const key = 'interval15-' + bucket + '-' + (rank > 0.2 ? 'volatile' : 'normal')
  const { miss = 0, n = 0 } = state.bins?.[key] || {}
  const errors = Object.entries(model.sections)
    .filter(([k]) => k.startsWith('TRA:'))
    .flatMap(([, v]) => v.errors)
  const noise = errors.length ? errors.filter((e) => e > 15).length / errors.length : 0.12
  const delays = Object.values(state.delays || {})
  const disrupted = delays.filter((d) => Math.abs(d) >= 10).length / Math.max(1, delays.length)
  const validated = validation?.n >= 5 ? validation.recentMiss : 0
  const hazard = 0.021 + validated * 0.07 + 0.06 * rank + 0.02 * noise + 0.06 * disrupted
  const prior = 1 - Math.exp(-age * hazard)
  const estimate = core.drift(miss, n, Math.round(10000 * prior)) / 10000
  // Unobserved changes accumulate even in a previously stable network.
  const risk = state.at ? Math.max(estimate, 1 - Math.exp(-age / 90)) : 1
  return {
    risk,
    due: risk >= 0.55 && age >= 5,
    key,
    n,
    miss,
    age: Math.round(age),
    threshold: 0.55,
    initial: n < 30,
  }
}
export function allowed(risk, budget, clock) {
  return !!risk.active && risk.due && risk.used < 48 && clock >= (budget.next || 0)
}
export function record(state, snap, decision, estimates = {}) {
  if (!snap.rows.length || state.at >= snap.at) return state
  let miss = 0,
    n = 0
  const delays = {}
  for (const t of snap.rows) {
    delays[t.id] = t.delay
    if (state.delays?.[t.id] != null && decision.age < 180) {
      n++
      if (gap(estimates[t.id] ?? state.delays[t.id] * 60, t.delay) > 15) miss++
    }
  }
  const bins = state.bins || {}
  const bin = (bins[decision.key] ??= { miss: 0, n: 0 })
  if (bin.n + n > 100000) {
    bin.n = Math.floor(bin.n / 2)
    bin.miss = Math.floor(bin.miss / 2)
  }
  bin.miss += miss
  bin.n += n
  return { at: snap.at, delays, bins, rapid: n ? miss / n : 0 }
}
