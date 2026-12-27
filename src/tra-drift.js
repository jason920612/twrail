import { cohortBenefit } from './tra-sync.js'
import { tdxBudget } from './tdx-budget.js'
// Compare age alone with age plus the last delay band. A hit here means
// exceeding both plausible minute conventions by more than 15 seconds.
const band = (minutes) => (minutes >= 5 ? 'late' : minutes > 0 ? 'minor' : 'onTime')
const empty = () => ({ n: 0, miss: 0, minutes: 0, roots: 0 })
const threshold = 0.65
// Legacy archives contain only total exposure. Approximate those days
// with their own mean interval, never with the current batch's duration.
function rootSum(bin) {
  return Number.isFinite(bin.roots) && bin.roots > 0 ? bin.roots : Math.sqrt(bin.n * bin.minutes)
}
const keys = ['all', 'onTime', 'minor', 'late']
// Carry only sufficient statistics across dates. Keep today's observations
// separate so yesterday's archive can never be counted twice.
export function dailyBands(model) {
  if (!model?.all.n) return
  return Object.fromEntries(keys.map((key) => [key, { ...model[key] }]))
}
export function seedBands(filter, archives) {
  const previous = Object.fromEntries(keys.map((k) => [k, empty()]))
  for (const archive of archives) {
    if (
      !archive ||
      !keys.every(
        (k) =>
          Number.isInteger(archive[k]?.n) &&
          archive[k].n >= 0 &&
          Number.isInteger(archive[k].miss) &&
          archive[k].miss >= 0 &&
          archive[k].miss <= archive[k].n &&
          Number.isFinite(archive[k].minutes) &&
          archive[k].minutes >= 0 &&
          (!archive[k].n || archive[k].minutes > 0),
      )
    )
      continue
    for (const k of keys) {
      for (const field of ['n', 'minutes', 'miss']) previous[k][field] += archive[k][field]
      previous[k].roots += rootSum(archive[k])
    }
  }
  if (previous.all.n) filter.driftPrior = previous
}
function combined(now, previous) {
  if (!previous?.n) return now
  const weight = Math.min(previous.n, 200)
  const scale = weight / previous.n
  return {
    n: weight + (now?.n || 0),
    miss: Math.round(previous.miss * scale) + (now?.miss || 0),
    minutes: previous.minutes * scale + (now?.minutes || 0),
    roots: rootSum(previous) * scale + (now?.roots || 0),
  }
}
const chance = (hazard, age) => 1 - Math.exp(-hazard * age)
function rate(bin, prior, core) {
  if (!bin?.n) return prior
  const age = Math.max(1 / 60, bin.minutes / bin.n)
  const estimate = core.drift(bin.miss, bin.n, Math.round(chance(prior, age) * 10000)) / 10000
  return -Math.log(Math.max(0.0001, 1 - estimate)) / age
}
// Anchor the 20 prior observations in core.drift at a fixed horizon.
// Short, sparse observations should not dominate a long extrapolation.
const reference = Math.sqrt(20)
function rootRate(bin, prior, core) {
  if (!bin?.n) return prior
  const exposure = (rootSum(bin) + 20 * reference) / (bin.n + 20)
  const estimate = core.drift(bin.miss, bin.n, Math.round(chance(prior, reference) * 10000)) / 10000
  return -Math.log(Math.max(0.0001, 1 - estimate)) / exposure
}
export function projectedRisk(model, minute, age, core) {
  const all = combined(model?.all, model?.prior?.all)
  const hazard = rate(all, 0.035, core)
  const bin = combined(model?.[band(minute)], model?.prior?.[band(minute)])
  const root = rootRate(all, 0.035 * reference, core)
  const specific = chance(rate(bin, hazard, core), age)
  return {
    pooled: chance(hazard, age),
    specific,
    adjusted: (specific + chance(rootRate(bin, root, core), Math.sqrt(age))) / 2,
    n: bin?.n || 0,
  }
}
const counts = () => ({ loss: 0, flags: 0, detected: 0 })
function score(c, probability, miss) {
  c.loss += (probability - miss) ** 2
  if (probability >= threshold) {
    c.flags++
    c.detected += miss
  }
}
const comparison = () => ({
  n: 0,
  batches: 0,
  miss: 0,
  original: counts(),
  adjusted: counts(),
  selected: counts(),
})
function addPair(check, original, adjusted, selected, miss) {
  check.n++
  check.miss += miss
  score(check.original, original, miss)
  score(check.adjusted, adjusted, miss)
  score(check.selected, selected, miss)
}
export function historyGroup(state, previous) {
  const elapsed = state.at - previous?.at
  if (!(elapsed > 0 && elapsed < 5400000)) return 'single'
  return state.minute === previous.minute ? 'steady' : 'changed'
}
// Taper the correction to zero at both endpoints. With the Codelang
// quarter-scale bound this remains monotone in the base probability.
function corrected(m, group, p, core) {
  const bin = m.history?.[group]
  if (!bin?.n || bin.n > 100000) return p
  const delta = core.driftResidual(Math.round(bin.residual * 10000), bin.n) / 10000
  return p + 4 * p * (1 - p) * delta
}
// Only probabilities captured before the actual network call enter this
// running comparison. Offline recalibration cannot rewrite earlier votes.
export function liveComparison(previous, fleet, outcomes) {
  const result = previous ? structuredClone(previous) : comparison()
  const start = result.n
  const history = (result.history ??= comparison())
  const previousN = history.n
  for (const { id, miss } of outcomes) {
    const vote = fleet?.perTrain?.[id]
    if (!vote?.comparable) continue
    addPair(result, vote.specific, vote.adjusted, vote.risk, miss)
    if (Number.isFinite(vote.corrected)) addPair(history, vote.base, vote.corrected, vote.risk, miss)
  }
  if (history.n > previousN) history.batches++
  if (result.n > start) result.batches++
  return result
}
export function learnDrift(filter, samples, core) {
  if (!samples.length) return
  const m = (filter.drift ??= {
    prior: filter.driftPrior,
    all: empty(),
    onTime: empty(),
    minor: empty(),
    late: empty(),
    pooled: 0,
    specific: 0,
    batches: 0,
  })
  const before = driftSummary(m)
  const check = (m.check ??= comparison())
  const initial = check.n
  const history = (m.history ??= {})
  const trial = (m.historyCheck ??= comparison())
  const start = trial.n
  const residuals = []
  // All rows from this download use the same previous model.
  for (const { minute, age, miss, group, decisionAge = age, eligible = true } of samples) {
    const risk = projectedRisk(m, minute, age, core)
    m.pooled += (risk.pooled - miss) ** 2
    m.specific += (risk.specific - miss) ** 2
    if (eligible && before?.validated && risk.n >= 30 && decisionAge >= 5 && decisionAge < 90) {
      const vote = decisionAge === age ? risk : projectedRisk(m, minute, decisionAge, core)
      const base = before.useAdjusted ? vote.adjusted : vote.specific
      addPair(check, vote.specific, vote.adjusted, base, miss)
      if (group) {
        const candidate = corrected(m, group, base, core)
        addPair(trial, base, candidate, base, miss)
        residuals.push({ group, residual: miss - base })
      }
    }
  }
  if (trial.n > start) trial.batches++
  for (const { group, residual } of residuals) {
    const bin = (history[group] ??= { n: 0, residual: 0 })
    bin.n++
    bin.residual += residual
  }
  if (check.n > initial) check.batches++
  for (const { minute, age, miss } of samples) {
    for (const bin of [m.all, m[band(minute)]]) {
      bin.n++
      bin.miss += miss
      bin.minutes += age
      bin.roots += Math.sqrt(age)
    }
  }
  m.batches++
}
const enough = (check) => check?.n >= 100 && check.batches >= 3
function improves(check) {
  return (
    check.adjusted.loss < check.original.loss &&
    check.adjusted.detected >= check.original.detected &&
    check.adjusted.flags - check.adjusted.detected <= check.original.flags - check.original.detected
  )
}
export function driftSummary(model) {
  if (!model?.all.n) return
  const { all, pooled, specific, batches, check } = model
  const useAdjusted = enough(check) && improves(check)
  return {
    n: all.n,
    historical: model.prior?.all?.n || 0,
    batches,
    pooled: pooled / all.n,
    specific: specific / all.n,
    check,
    useAdjusted,
    historyCheck: model.historyCheck,
    validated: all.n >= 100 && batches >= 3 && specific < pooled,
  }
}

export function activeAt(trip, now, delay) {
  const sec = (now / 1000 + 28800) % 86400
  return trip.calls[0][1] <= sec && trip.calls.at(-1)[2] + delay > sec
}
// One TrainLiveBoard download covers the whole fleet. Require a sizeable
// affected cohort and reserve half-hourly capacity for the rest of the day.
export function fleetDecision(base, filter, trips, now, core) {
  const summary = driftSummary(filter.drift)
  if (summary?.useAdjusted && enough(base.liveComparison) && !improves(base.liveComparison))
    summary.useAdjusted = false
  const live = base.liveComparison?.history
  if (summary)
    summary.useHistory =
      enough(summary.historyCheck) && improves(summary.historyCheck) && enough(live) && improves(live)
  const perTrain = {}
  let high = 0,
    active = 0
  for (const trip of trips) {
    const state = filter.trains?.[trip.id]
    const age = state ? (now - state.at) / 60000 : Infinity
    const recent = age >= 0 && age < 90
    const delay = recent ? state.center : 0
    if (!activeAt(trip, now, delay)) continue
    active++
    if (!recent || !summary?.validated) continue
    const { specific, adjusted, n } = projectedRisk(filter.drift, state.minute, age, core)
    if (n < 30) continue
    const baseline = summary.useAdjusted ? adjusted : specific
    const candidate = corrected(filter.drift, historyGroup(state, filter.shadow?.[trip.id]), baseline, core)
    const probability = summary.useHistory ? candidate : baseline
    perTrain[trip.id] = {
      comparable: state.at === filter.at && age >= 5,
      specific,
      adjusted,
      base: baseline,
      corrected: candidate,
      risk: probability,
      age: Math.round(age),
      n,
      high: state.at === filter.at && age >= 5 && probability >= threshold,
    }
    // A stale train that did not appear in the last batch cannot request
    // another sync on its own.
    if (perTrain[trip.id].high) high++
  }
  const required = Math.max(5, Math.ceil(active * 0.2))
  const quota = tdxBudget(now, base.used)
  const reserve = quota.reserved + 1
  const spare = quota.available > 1
  const sync = filter.losses?.sync
  const evidence = filter.losses?.cohort
  const supported = cohortBenefit(evidence?.live)
  const benefit =
    supported && !!(sync?.n >= 30 && sync.updated < sync.baseline && sync.updatedMiss <= sync.baselineMiss)
  const early = !base.due && base.age >= 5 && spare && benefit && high >= required
  return {
    ...base,
    quota,
    active,
    due: base.due || early,
    reason: base.due ? 'network' : early ? 'cohort' : null,
    fleet: {
      ...summary,
      at: filter.at,
      evidence,
      supported,
      threshold,
      high,
      required,
      spare,
      reserve,
      benefit,
      perTrain,
    },
  }
}
