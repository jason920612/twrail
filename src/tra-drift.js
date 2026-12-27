// Compare age alone with age plus the last delay band. A hit here means
// exceeding both plausible minute conventions by more than 15 seconds.
const band = (minutes) => (minutes >= 5 ? 'late' : minutes > 0 ? 'minor' : 'onTime')
const empty = () => ({ n: 0, miss: 0, minutes: 0 })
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
    for (const k of keys)
      for (const field of ['n', 'minutes', 'miss']) previous[k][field] += archive[k][field]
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
  }
}
const chance = (hazard, age) => 1 - Math.exp(-hazard * age)
function rate(bin, prior, core) {
  if (!bin?.n) return prior
  const age = bin.minutes / bin.n
  const estimate = core.drift(bin.miss, bin.n, Math.round(chance(prior, age) * 10000)) / 10000
  return -Math.log(Math.max(0.0001, 1 - estimate)) / age
}
export function projectedRisk(model, minute, age, core) {
  const hazard = rate(combined(model?.all, model?.prior?.all), 0.035, core)
  const bin = combined(model?.[band(minute)], model?.prior?.[band(minute)])
  return { pooled: chance(hazard, age), specific: chance(rate(bin, hazard, core), age), n: bin?.n || 0 }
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
  // All rows from this download use the same previous model.
  for (const { minute, age, miss } of samples) {
    const risk = projectedRisk(m, minute, age, core)
    m.pooled += (risk.pooled - miss) ** 2
    m.specific += (risk.specific - miss) ** 2
  }
  for (const { minute, age, miss } of samples) {
    for (const bin of [m.all, m[band(minute)]]) {
      bin.n++
      bin.miss += miss
      bin.minutes += age
    }
  }
  m.batches++
}
export function driftSummary(model) {
  if (!model?.all.n) return
  const { all, pooled, specific, batches } = model
  return {
    n: all.n,
    historical: model.prior?.all?.n || 0,
    batches,
    pooled: pooled / all.n,
    specific: specific / all.n,
    validated: all.n >= 100 && batches >= 3 && specific < pooled,
  }
}

// One TrainLiveBoard download covers the whole fleet. Require a sizeable
// affected cohort and reserve half-hourly capacity for the rest of the day.
export function fleetDecision(base, filter, trips, now, core) {
  const sec = (now / 1000 + 28800) % 86400
  const summary = driftSummary(filter.drift)
  const perTrain = {}
  const threshold = 0.65
  let high = 0,
    active = 0
  for (const trip of trips) {
    const state = filter.trains?.[trip.id]
    const age = state ? (now - state.at) / 60000 : Infinity
    const recent = age >= 0 && age < 90
    const delay = recent ? state.center : 0
    if (trip.calls[0][1] > sec || trip.calls.at(-1)[2] + delay <= sec) continue
    active++
    if (!recent || !summary?.validated) continue
    const { specific, n } = projectedRisk(filter.drift, state.minute, age, core)
    if (n < 30) continue
    perTrain[trip.id] = {
      risk: specific,
      age: Math.round(age),
      n,
      high: state.at === filter.at && specific >= threshold,
    }
    // A stale train that did not appear in the last batch cannot request
    // another sync on its own.
    if (perTrain[trip.id].high) high++
  }
  const required = Math.max(5, Math.ceil(active * 0.2))
  const reserve = Math.ceil((86400 - sec) / 1800)
  const spare = base.used + reserve < 48
  const sync = filter.losses?.sync
  const benefit = !!(sync?.n >= 30 && sync.updated < sync.baseline && sync.updatedMiss <= sync.baselineMiss)
  const early = !base.due && base.age >= 5 && spare && benefit && high >= required
  return {
    ...base,
    active,
    due: base.due || early,
    reason: base.due ? 'network' : early ? 'cohort' : null,
    fleet: { ...summary, threshold, high, required, spare, reserve, benefit, perTrain },
  }
}
