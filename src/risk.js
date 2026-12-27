import { tdxBudget } from './tdx-budget.js'
import { gap } from './quantized.js'
import { liveComparison } from './tra-drift.js'
// Learn how often the prior projection misses the next report by >15s. Minute reports are a drift proxy only.
// An age bucket and the preceding disruption regime partition the validation set.
export function predicted(delay, minutes) {
  return Math.round(delay * 60 * Math.exp(-Math.max(0, minutes - 5) / 45)) / 60
}
const ages = [5, 10, 20, 40, 80, 160]
const midpoint = (i) => (ages[i] + (ages[i - 1] || 0)) / 2
// Anchor each observed age at its posterior risk. Pool downward reversals,
// then interpolate between anchors so a bucket boundary cannot trigger a
// sudden jump. Beyond the last anchor resume the prior hazard.
function calibratedRisk(bins, regime, age, hazard, core) {
  const blocks = []
  for (const [i, upper] of ages.entries()) {
    const bin = bins?.['interval15-' + upper + '-' + regime]
    if (!bin?.n) continue
    const x = Math.max(1, (bin.minutes ?? midpoint(i) * bin.n) / bin.n)
    const prior = 1 - Math.exp(-x * hazard)
    const y = core.drift(bin.miss, bin.n, Math.round(10000 * prior)) / 10000
    const block = { lo: x, hi: x, y, n: bin.n + 20 }
    while (blocks.length && blocks.at(-1).y > block.y) {
      const prev = blocks.pop()
      block.y = (prev.y * prev.n + block.y * block.n) / (prev.n + block.n)
      block.n += prev.n
      block.lo = prev.lo
    }
    blocks.push(block)
  }
  let x = 0,
    y = 0
  for (const block of blocks) {
    if (age < block.lo) return y + ((block.y - y) * (age - x)) / (block.lo - x)
    if (age <= block.hi) return block.y
    x = block.hi
    y = block.y
  }
  return 1 - (1 - y) * Math.exp(-(age - x) * hazard)
}
export function assess(state, now, _model, core, validation) {
  const age = Math.max(0, (now - (state.at || 0)) / 60000)
  const bucket = ages.find((t) => age < t) || 160
  const rank = state.rapid || 0
  const regime = rank > 0.2 ? 'volatile' : 'normal'
  const key = 'interval15-' + bucket + '-' + regime
  const { miss = 0, n = 0 } = state.bins?.[key] || {}
  // Preserve the cold-start prior. Variation in the time between TDX
  // downloads is not evidence that trains changed speed.
  const delays = Object.values(state.delays || {})
  const disrupted = delays.filter((d) => Math.abs(d) >= 10).length / Math.max(1, delays.length)
  const validated = validation?.n >= 5 ? validation.recentMiss : 0
  const hazard = 0.0234 + validated * 0.07 + 0.06 * rank + 0.06 * disrupted
  const estimate = calibratedRisk(state.bins, regime, age, hazard, core)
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
    last: state.last,
    liveComparison: state.liveComparison,
  }
}
export function allowed(risk, budget, clock) {
  return (
    !!risk.active &&
    risk.due &&
    tdxBudget(clock, risk.used).available > 0 &&
    clock >= Math.max(budget.next || 0, risk.next || 0)
  )
}
export function record(state, snap, decision, comparison, outcomes = []) {
  if (!snap.rows.length || state.at >= snap.at) return state
  let miss = 0,
    n = 0
  const delays = {}
  const expired = new Set(comparison?.at === snap.at ? comparison.unconfirmed?.map((x) => x.id) : [])
  for (const t of snap.rows) {
    if (expired.has(t.id)) continue
    delays[t.id] = t.delay
    if (!comparison && state.delays?.[t.id] != null && decision.age < 180) {
      n++
      if (gap(state.delays[t.id] * 60, t.delay) > 15) miss++
    }
  }
  if (comparison?.at === snap.at) {
    n = comparison.n
    miss = comparison.miss
  }
  const bins = state.bins || {}
  const bin = (bins[decision.key] ??= { miss: 0, n: 0 })
  const i = ages.indexOf(Number(decision.key.split('-')[1]))
  bin.minutes ??= bin.n * (i >= 0 ? midpoint(i) : decision.age)
  if (bin.n + n > 100000) {
    bin.minutes *= Math.floor(bin.n / 2) / bin.n
    bin.n = Math.floor(bin.n / 2)
    bin.miss = Math.floor(bin.miss / 2)
  }
  bin.miss += miss
  bin.minutes += n * decision.age
  bin.n += n
  const cohort = outcomes.filter((x) => decision.fleet?.perTrain?.[x.id]?.high)
  return {
    at: snap.at,
    delays,
    bins,
    rapid: n ? miss / n : 0,
    liveComparison: liveComparison(state.liveComparison, decision.fleet, outcomes),
    last: {
      at: snap.at,
      risk: decision.risk,
      reason: decision.reason,
      high: decision.fleet?.high,
      active: decision.active,
      cohortN: cohort.length,
      cohortMiss: cohort.filter((x) => x.miss).length,
      age: decision.age,
      n,
      miss,
      passing: comparison?.passing ?? 0,
      accepted: comparison?.accepted ?? 0,
    },
  }
}
