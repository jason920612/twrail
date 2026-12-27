// A minute report bounds the delay. Measure the smallest disagreement
// compatible with either convention, without treating the midpoint as truth.
export function delayBand(minute) {
  return minute === 0 ? 'onTime' : minute < 5 ? 'minor' : 'late'
}
export function horizonBand(seconds) {
  return seconds <= 0 || seconds > 5400
    ? null
    : seconds <= 600
      ? 'short'
      : seconds <= 1800
        ? 'medium'
        : 'long'
}
export function intervalLimits(estimate, selected, age, limits) {
  const width = Math.ceil(1.645 * Math.hypot(estimate.sigma, Math.sqrt(Math.max(0, age)) * 0.55))
  return [
    Math.max(0, Math.min(selected - Math.max(width, limits?.early || 0), estimate.center - width)),
    Math.max(selected + Math.max(width, limits?.late || 0), estimate.center + width),
  ]
}
export function intervalTrial(estimate, selected, minute, age, horizon, state, core) {
  const band = horizonBand(horizon)
  if (!band) return
  const limits = state.intervals?.[band]
  const early = Math.max(0, selected - minute * 60 - 60)
  const late = Math.max(0, minute * 60 - 30 - selected)
  const score = ([lo, hi]) => {
    const miss = Math.max(0, lo - minute * 60 - 60, minute * 60 - 30 - hi)
    return { miss, width: hi - lo, score: core.rangeScore(hi - lo, miss) }
  }
  const base = score(intervalLimits(estimate, selected, age))
  const trial = limits ? score(intervalLimits(estimate, selected, age, limits)) : null
  return { key: delayBand(state.minute), band, early, late, base, trial, active: limits?.active }
}
const empty = () => ({ n: 0, miss: 0, width: 0, score: 0 })
function add(stats, result) {
  stats.n++
  stats.miss += Number(result.miss > 0)
  stats.width += result.width
  stats.score += result.score
}
export function learnIntervals(filter, observations) {
  const model = (filter.intervalModel ??= {})
  const summary = (filter.losses.ranges ??= { base: empty(), trial: empty(), applied: empty() })
  const seen = new Set()
  for (const x of observations) {
    if (!x) continue
    const group = (model[x.key] ??= {})
    const bin = (group[x.band] ??= { rows: [], base: empty(), trial: empty(), batches: 0 })
    bin.rows.push([x.early, x.late])
    if (x.trial) {
      seen.add(bin)
      add(bin.base, x.base)
      add(bin.trial, x.trial)
      add(summary.base, x.base)
      add(summary.trial, x.trial)
      add(summary.applied, x.active ? x.trial : x.base)
    }
  }
  const profiles = {}
  for (const [key, group] of Object.entries(model)) {
    profiles[key] = {}
    for (const [band, bin] of Object.entries(group)) {
      if (seen.has(bin)) bin.batches++
      const xs = (bin.rows = bin.rows.slice(-300))
      if (xs.length < 30) continue
      const tail = (i) => xs.map((x) => x[i]).sort((a, b) => a - b)[Math.ceil(0.9 * xs.length) - 1]
      profiles[key][band] = {
        early: tail(0),
        late: tail(1),
        n: xs.length,
        active:
          bin.batches >= 2 &&
          bin.base.n >= 30 &&
          bin.trial.score < bin.base.score &&
          bin.trial.miss < bin.base.miss,
      }
    }
  }
  return profiles
}
