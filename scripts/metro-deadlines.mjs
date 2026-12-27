// Evaluation only. Each observation gets one vote at each horizon.
// Both policies see exactly the same immutable forecasts and receipt times.
const leads = [60, 180, 300]
export function scoreDeadlines(rows, start, predictions, receipt) {
  const grouped = new Map()
  for (const p of predictions) {
    const issued = receipt(p)
    const eta = p.adaptive
    if (!Number.isFinite(issued) || !Number.isFinite(eta)) continue
    if (!grouped.has(p.id)) grouped.set(p.id, [])
    grouped.get(p.id).push({ issued, eta })
  }
  return rows.map(({ at }, i) => {
    const xs = grouped.get(start + i)
    if (!xs) return {}
    xs.sort((a, b) => b.issued - a.issued)
    const out = {}
    for (const lead of leads) {
      const index = xs.findIndex((x) => x.issued <= at - lead)
      if (index < 0) break
      const latest = xs[index].eta
      const prior = xs[index + 1]?.eta
      const mixed = prior == null ? latest : Math.round((latest + prior) / 2)
      out[lead] = { latest: Math.abs(latest - at), mixed: Math.abs(mixed - at), revised: prior != null }
    }
    return out
  })
}
export function deadlineStats(history) {
  if (!history?.length) return
  return {
    total: history.length,
    leads: leads.map((lead) => {
      const xs = history.map((row) => row[lead]).filter(Boolean)
      const score = (key) => {
        if (!xs.length) return
        const values = xs.map((x) => x[key]).sort((a, b) => a - b)
        return {
          mae: +(values.reduce((s, x) => s + x, 0) / values.length).toFixed(2),
          hits: values.filter((x) => x <= 15).length,
          p95: values[Math.ceil(0.95 * values.length) - 1],
        }
      }
      return {
        lead,
        n: xs.length,
        revised: xs.filter((x) => x.revised).length,
        latest: score('latest'),
        mixed: score('mixed'),
      }
    }),
  }
}
