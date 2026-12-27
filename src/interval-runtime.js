// Learn a section's mean transit time from the probability of seeing a
// minute bin. The latent departure second is uncertain as well.
import { condition } from './quantized.js'

// Normal CDF approximation (Abramowitz & Stegun 26.2.17).
export function cdf(z) {
  const x = Math.abs(z),
    t = 1 / (1 + 0.2316419 * x)
  const tail =
    (Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI)) *
    t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  return z < 0 ? tail : 1 - tail
}
export function runtimeModel(base, spread = 18) {
  const grid = []
  for (let delta = -75; delta <= 75; delta += 3) {
    if (base + delta < 30) continue
    grid.push({ seconds: base + delta, weight: Math.exp(-0.5 * (delta / spread) ** 2) })
  }
  return grid
}
export function predictRuntime(grid, departure) {
  const sum = grid.reduce((s, g) => s + g.weight, 0)
  const seconds = grid.reduce((s, g) => s + g.seconds * g.weight, 0) / sum
  const variance = grid.reduce((s, g) => s + (g.seconds - seconds) ** 2 * g.weight, 0) / sum
  return { center: departure.center + seconds, sigma: Math.hypot(departure.sigma, 12, Math.sqrt(variance)) }
}
export function learnRuntime(grid, departure, minute) {
  const sigma = Math.hypot(departure.sigma, 12)
  const first = minute * 60 - 0.5 - departure.center
  let total = 0
  for (const g of grid) {
    const a = first - g.seconds
    const probability = cdf((a + 60) / sigma) - cdf(a / sigma)
    // Outliers such as missed stops should not erase the whole posterior.
    g.weight *= 0.02 + 0.98 * probability
    total += g.weight
  }
  for (const g of grid) g.weight = (0.99 * g.weight) / total + 0.01 / grid.length
}
export function updateRuntime(p, minute, core) {
  const estimate = condition(minute, p.interval, core, 1000, false)
  learnRuntime(p.grid, p.departure, minute)
  return estimate
}

// Terminal reports need not include a full dwell. Pool the difference
// from published travel time across termini while each direction is sparse.
export function terminalRuntime(state, key, travel, departure) {
  const pool = (state.pool ??= runtimeModel(120, 25))
  const local = ((state.runs ??= {})[key] ??= { grid: runtimeModel(travel, 25), n: 0 })
  const shared = predictRuntime(pool, departure)
  const own = predictRuntime(local.grid, departure)
  const w = local.n / (local.n + 4)
  const center = shared.center + travel - 120
  return {
    center: Math.max(departure.center + 30, w * own.center + (1 - w) * center),
    sigma: Math.sqrt(
      w * own.sigma ** 2 + (1 - w) * shared.sigma ** 2 + w * (1 - w) * (own.center - center) ** 2,
    ),
  }
}
export function learnTerminal(state, key, travel, departure, minute) {
  const local = state.runs[key]
  learnRuntime(local.grid, departure, minute)
  learnRuntime(state.pool, { ...departure, center: departure.center + travel - 120 }, minute)
  local.n++
}
