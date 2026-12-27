// The early side is an arrival-update proxy. The station feed has no
// observed departure time. Keep the original running-time margin as a floor.
export const newBuffers = () => ({ errors: {}, history: [] })
export function bufferProfile(model) {
  const profile = {}
  for (const [i, errors] of Object.entries(model?.errors || {})) {
    if (errors.length < 40) continue
    const xs = errors.slice().sort((a, b) => a - b)
    const j = Math.floor(xs.length / 40)
    profile[i] = { late: Math.max(0, xs[xs.length - j - 1]), early: Math.max(0, -xs[j]) }
  }
  return profile
}
export function freezeBuffers(t, profile, depth) {
  const result = {}
  for (let i = 1; i <= depth; i++) {
    const base = t.margins?.[i]
    if (!Number.isFinite(base)) continue
    result[i] = {
      base,
      late: Math.max(base, profile[i]?.late || 0),
      early: Math.max(base, profile[i]?.early || 0),
    }
  }
  return result
}
export function learnBuffers(model, records) {
  for (const x of records) {
    const xs = (model.errors[x.i] ??= [])
    xs.push(x.delta)
    if (xs.length > 200) xs.shift()
    if (x.base != null) model.history.push({ delta: x.delta, base: x.base, late: x.late, early: x.early })
  }
  if (model.history.length > 5000) model.history = model.history.slice(-5000)
}
export function bufferReport(rows) {
  const xs = rows?.filter((r) => r.base != null)
  if (!xs?.length) return
  const stats = (side, sign) => ({
    before: xs.filter((x) => sign * x.delta > x.base).length,
    after: xs.filter((x) => sign * x.delta > x[side]).length,
    extra: +(xs.reduce((s, x) => s + x[side] - x.base, 0) / xs.length).toFixed(2),
  })
  return { n: xs.length, late: stats('late', 1), early: stats('early', -1) }
}
