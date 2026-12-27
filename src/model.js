// Consecutive location reports measure observation intervals. For TRA
// this is diagnostic only: batch spacing must never determine runtime.
export function observe(model, rows, received, rail) {
  for (const { id, station, kind, line, dir, at = received } of rows) {
    if (!station) continue
    const keyId = kind === 'TRA' ? 'TRA:' + id : id
    const prev = model.last[keyId]
    if (prev && at <= prev.at) continue
    model.last[keyId] = { station, at, kind, line, dir }
    if (!prev || prev.station === station || prev.kind !== kind) continue
    const sec = Math.round((at - prev.at) / 1000)
    if (sec < 25 || sec > 1800) continue
    if (line && line === prev.line && dir === prev.dir) {
      // Count observed station transitions. Missing polls may skip stations,
      // so these probabilities describe observations, not confirmed stops.
      const transitions = (model.transitions ??= {})
      const context = [line, kind, dir, prev.station].join('|')
      const distribution = (transitions[context] ??= {})
      distribution[station] = (distribution[station] || 0) + 1
    }
    const key = kind + ':' + prev.station + '-' + station
    const m = (model.sections[key] ??= { value: sec, n: 0, errors: [], history: [] })
    if (m.n) {
      const err = rail.error(sec, m.value)
      m.errors.push(err)
      m.errors = m.errors.slice(-40)
      model.mae += (err - model.mae) / ++model.tests
    }
    // Score the previous candidate on a *new* observation before replacing production.
    if (m.pending != null && rail.error(sec, m.pending) < rail.error(sec, m.value)) {
      m.history = [m.value, ...m.history].slice(0, 10)
      m.value = m.pending
      model.version++
    }
    m.pending = rail.learn(m.value, sec, Math.min(12, m.n + 1))
    m.n++
    model.samples++
  }
  for (const [id, p] of Object.entries(model.last)) if (received - p.at > 1800000) delete model.last[id]
  return model
}
export const fresh = () => ({ last: {}, sections: {}, version: 1, mae: 0, tests: 0, samples: 0 })

export function predictNext(model, train, start, choices) {
  const distribution = model.transitions?.[[train.line, train.kind, train.dir, start].join('|')]
  if (!distribution) return null
  const entries = Object.entries(distribution)
    .filter(([s]) => choices.includes(s))
    .sort((a, b) => b[1] - a[1])
  const n = entries.reduce((total, [, count]) => total + count, 0)
  if (n < 3) return null
  return { station: entries[0][0], confidence: Math.round((entries[0][1] * 100) / n), n }
}
