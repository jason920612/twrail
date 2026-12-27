// A transition directly to the next section bounds passage of their
// shared station. It does not confirm a stop or give an arrival timestamp.
export function passageEnd(p, row, trip) {
  const c = p.clock,
    r = p.recheck,
    stamp = row.stateSince
  if (
    !r ||
    !c ||
    c.invalid ||
    c.line !== row.line ||
    row.station ||
    !Number.isSafeInteger(stamp) ||
    !Number.isSafeInteger(row.at) ||
    stamp <= Math.max(p.last, r.issued) ||
    stamp > row.at ||
    trip?.calls[0]?.[0] !== p.to
  )
    return
  const edge = [row.a, row.b]
  if (
    !trip.calls[1] ||
    !edge.includes(p.to) ||
    edge.includes(p.from) ||
    !edge.includes(trip.calls[1][0]) ||
    row.a === row.b
  )
    return
  return stamp
}
export const newPassages = () => ({ paths: {}, pairs: [] })
const pathKey = (p) => JSON.stringify([p.clock.line, p.dir, p.clock.id])
export function forecastPassage(state, p, core) {
  const r = p.recheck,
    c = p.clock
  if (!r || r.at <= p.last || !c || c.invalid) return
  const m = (state.passages ??= newPassages())
  const xs = (m.paths[pathKey(p)] || []).filter((x) => x[1] > r.at - c.start)
  const base = r.expected - c.start
  if (xs.length < 3 || base < 0 || base > 3600000) return
  const lower = xs.map((x) => x[0]).sort((a, b) => a - b)[(xs.length - 1) >> 1]
  const upper = Math.min(...xs.map((x) => x[1]))
  const move = core.passageExtension(base, lower, upper)
  if (move < 1000) return
  r.passage = r.expected + Math.floor(move / 1000) * 1000
  // The decision uses completed earlier batches, never this observation.
  if (m.pairs.length < 20) return
  let gain = 0,
    miss = 0
  for (const [a, b] of m.pairs) {
    gain += a - b
    miss += Number(a > 15000) - Number(b > 15000)
  }
  if (gain <= 0 || miss < 0) return
  r.revised = r.passage
  p.window = {
    ...p.window,
    recheck: {
      ...p.window.recheck,
      at: r.at,
      start: c.start,
      expected: r.revised,
      passageSamples: xs.length,
    },
  }
}
export function learnPassage(state, p, end, core, direct = false) {
  const c = p.clock,
    r = p.recheck
  if (!r || !c || c.invalid || end <= r.issued || end - c.start > 3600000) return
  const m = (state.passages ??= newPassages())
  const left = (direct ? end : p.last) - c.start,
    right = end - c.start
  if (left < 0 || right < left) return
  const xs = (m.paths[pathKey(p)] ??= [])
  xs.push([left, right])
  if (xs.length > 61) xs.shift()
  const loss = (eta) => core.windowLoss(eta - c.start, left, right)
  const base = loss(r.expected),
    selected = loss(r.revised ?? r.expected)
  if (r.passage) {
    m.pairs.push([base, loss(r.passage)])
    if (m.pairs.length > 200) m.pairs.shift()
  }
  if (direct) return
  const s = (state.passageStats ??= {
    n: 0,
    used: 0,
    width: 0,
    base: 0,
    selected: 0,
    before: 0,
    after: 0,
    late: 0,
    inside: 0,
  })
  s.n++
  s.width += right - left
  s.used += Number(!!r.revised)
  s.base += base
  s.selected += selected
  s.before += Number(base > 15000)
  s.after += Number(selected > 15000)
  s.late += Number((r.revised ?? r.expected) > end + 15000)
  const estimate = r.revised ?? r.expected
  s.inside += Number(Math.max(Math.abs(estimate - p.last), Math.abs(estimate - end)) <= 15000)
}
