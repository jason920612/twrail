import { condition } from './quantized.js'
import { runtimeModel, learnRuntime, predictRuntime } from './interval-runtime.js'

// Only minute bins cross into this learner. Same-minute finishes from
// other trains are released together after the minute has closed.
export function newExperiment() {
  return { sections: {}, queue: [], history: [], issued: 0, scored: 0, unmatched: 0 }
}
export function closeMinutes(model, minute) {
  if (!model.queue.length) return
  const ready = model.queue.filter((x) => x.minute < minute)
  model.queue = model.queue.filter((x) => x.minute >= minute)
  ready.sort(
    (a, b) => a.minute - b.minute || a.key.localeCompare(b.key) || a.departure.center - b.departure.center,
  )
  for (const x of ready) {
    const segment = model.sections[x.key]
    learnRuntime(segment.grid, x.departure, x.minute)
    segment.n++
  }
}
export function forecastMinute(model, obs, prior, core) {
  const { key, minute, planned, metres, limit, physics } = obs
  closeMinutes(model, minute)
  const departure = prior
    ? condition(minute, { center: prior.center + 25, sigma: Math.hypot(prior.sigma, 8) }, core, 1000, false)
    : { center: minute * 60 + 30, sigma: 17.32 }
  // Triangular or cruising speed profile, using the speed cap and
  // nominal acceleration/braking rates. Never inspect the simulation car.
  const target = Math.min(limit / 10, metres / Math.max(1, planned * 60 - 30))
  const speed = physics ? Math.min(target, Math.sqrt(metres / 1.125)) : target
  const runtime = Math.max(1, Math.round(metres / Math.max(0.01, speed) + (physics ? 1.125 * speed : 0)))
  const segment = (model.sections[key] ??= { grid: runtimeModel(Math.max(30, runtime), 22), n: 0 })
  const interval = predictRuntime(segment.grid, departure)
  model.issued++
  return {
    key,
    minute,
    departure,
    interval,
    n: segment.n,
    expected: Math.round(interval.center),
    baseline: minute * 60 + 30 + planned * 60,
  }
}
export function observeMinute(model, p, minute, core) {
  model.queue.push({ key: p.key, departure: p.departure, minute })
  return condition(minute, p.interval, core, 1000, false)
}

// Keep ground truth confined to this scorer. Neither learned section
// weights nor next-leg inputs have access to the score history.
export function scoreStop(model, p, actual, id, station, core, issued) {
  const error = Math.abs(actual - p.expected)
  model.scored++
  model.history.push({
    id,
    station,
    expected: p.expected,
    actual,
    error,
    baseline: Math.abs(actual - p.baseline),
    lead: actual - issued,
    hit: error <= 86400 && core.onTarget(error * 1000) === 1,
    learned: p.n > 0,
  })
  if (model.history.length > 5000) model.history.shift()
}
export function experimentStats(model) {
  const xs = model?.history || []
  const n = xs.length
  if (!n) return { n: 0 }
  const metric = (key) => {
    const errors = xs.map((x) => x[key]).sort((a, b) => a - b)
    return {
      mae: (errors.reduce((s, x) => s + x, 0) / n).toFixed(2),
      hits: errors.filter((x) => x <= 15).length,
      p95: errors[Math.ceil(n * 0.95) - 1],
    }
  }
  const ahead = xs.filter((x) => x.lead >= 60)
  return {
    n,
    learned: xs.filter((x) => x.learned).length,
    baseline: metric('baseline'),
    candidate: metric('error'),
    ahead: { n: ahead.length, hits: ahead.filter((x) => x.hit).length },
    last: xs.at(-1),
  }
}
