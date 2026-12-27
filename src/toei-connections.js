// Preserve the distinction between a later arrival and an earlier departure.
// A provider revision is only a proxy for transfer risk, never an arrival audit.
export function transferProfile(samples = {}) {
  const result = {}
  for (const [line, group] of Object.entries(samples)) {
    const profile = {}
    for (const side of ['late', 'early']) {
      const xs = group[side] || []
      if (xs.length >= 30)
        profile[side] = xs.map((x) => x.seconds).sort((a, b) => a - b)[Math.ceil(0.9 * xs.length) - 1]
    }
    result[line] = profile
  }
  return result
}
export function observeTransfers(audit, t, row, events, motion, midnight, issued, profile) {
  const pending = (audit.transferPending ??= {})
  const line = t.number
  if (!row.at || !Number.isInteger(row.seq) || row.at > issued) return
  for (const [i, call] of t.calls.entries()) {
    const seq = call[3],
      event = events.get(seq)
    if (!event || event[4]) continue
    for (const late of [true, false]) {
      if (late ? call[5] === 1 : call[4] === 1) continue
      const side = late ? 'late' : 'early'
      const id = [t.day, t.id.replace('⁻', ''), seq, side].join('/')
      const actual = event[late ? 1 : 2],
        unc = event[late ? 3 : 5]
      const prior = pending[id]
      if (prior) {
        if (
          actual <= prior.issued ||
          actual > row.at ||
          !(unc > 0 && unc <= 30) ||
          row.seq < seq ||
          (!late && row.seq === seq)
        )
          continue
        delete pending[id]
        const delta = late ? actual - prior.expected : prior.expected - actual
        if (Math.abs(delta) > 3600) continue
        const group = ((audit.transferSamples ??= {})[line] ??= {})
        const xs = (group[side] ??= [])
        xs.push({ seconds: Math.max(0, delta), base: prior.base, buffer: prior.buffer })
        if (xs.length > 400) xs.shift()
        continue
      }
      if (row.seq >= seq || unc !== 60 || !actual) continue
      const expected = midnight + (late ? Math.max(call[1], motion?.[i][1] ?? call[1]) : call[2])
      if (expected - issued < 60 || expected - issued > 300) continue
      pending[id] = { issued, expected, base: unc, buffer: Math.max(unc, profile?.[side] || 0) }
    }
  }
}
export function transferReport(samples = {}) {
  const profile = transferProfile(samples)
  const result = {}
  for (const [line, group] of Object.entries(samples)) {
    result[line] = {}
    for (const side of ['late', 'early']) {
      const xs = group[side] || []
      result[line][side] = {
        n: xs.length,
        seconds: profile[line][side] ?? null,
        sourceMiss: xs.filter((x) => x.seconds > x.base).length,
        adjustedMiss: xs.filter((x) => x.seconds > x.buffer).length,
        extra: xs.length ? Math.round(xs.reduce((sum, x) => sum + x.buffer - x.base, 0) / xs.length) : 0,
      }
    }
  }
  return result
}
