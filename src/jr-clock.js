// JR stopTime behaves like a position-state timestamp. Its semantics and
// latency are not independently verified. Never feed it to arrival audits.
const median = (xs) => (xs.length ? xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0)
const sample = (xs, x) => {
  xs.push(x)
  if (xs.length > 61) xs.shift()
}
const empty = () => ({ n: 0, baseline: 0, candidate: 0, miss: 0, trialMiss: 0, errors: [] })
// Check whether the undocumented field behaves like a state transition
// timestamp. Missing stamps and changed routes cannot confirm that hypothesis.
export function inspectClocks(state, snap) {
  if (!state.clocks && !snap.rows.some((t) => Number.isSafeInteger(t.stateSince))) return
  const prior = (state.clocks ??= {})
  const counts = (state.clockChecks ??= { stable: 0, repeat: 0, changed: 0, inside: 0, missing: 0 })
  const current = {}
  for (const t of snap.rows) {
    const { id, dir, dest, line, a, b, at = snap.at, stateSince } = t
    if (!line) continue
    current[id] = { dir, dest, line, a, b, at, stateSince }
    const prev = prior[id]
    if (
      !prev ||
      prev.dir !== dir ||
      prev.dest !== dest ||
      prev.line !== line ||
      at <= prev.at ||
      at - prev.at > 90000
    )
      continue
    if (!Number.isSafeInteger(prev.stateSince) || !Number.isSafeInteger(stateSince)) {
      counts.missing++
      continue
    }
    if (prev.a === a && prev.b === b) {
      counts.repeat++
      if (prev.stateSince === stateSince && stateSince <= prev.at) counts.stable++
      else current[id].inconsistent = true
    } else {
      counts.changed++
      if (stateSince > prev.at && stateSince <= at) counts.inside++
      else current[id].inconsistent = true
    }
  }
  state.clocks = current
}
export function clockTrial(state, row, p, metres, core) {
  const start = row.stateSince
  if (
    !Number.isSafeInteger(start) ||
    state.clocks?.[row.id]?.inconsistent ||
    start > p.at ||
    p.at - start > 900000 ||
    p.express ||
    !row.line ||
    row.station
  )
    return
  const family = [row.kind, Math.min(8, Math.floor(metres / 1000))].join('|')
  const id = [row.kind, p.from, p.to].join('|')
  const clock = (state.clock ??= { families: {}, segments: {} })
  const g = (clock.families[family] ??= empty())
  const local = (clock.segments[id] ??= [])
  const base = Math.max(60, Math.round(metres / 20))
  const floor = core.runFloor(metres, 360)
  const pooled = median(g.errors)
  const sorted = local.slice().sort((a, b) => a - b)
  const section = sorted[sorted.length >> 1] ?? 0
  function predict(weight) {
    const bias = core.sectionShift(pooled, section, local.length * weight)
    return (
      Math.max(Math.ceil(p.issued / 1000 + 2), Math.round(start / 1000) + Math.max(floor, base + bias)) *
      1000
    )
  }
  const standard = predict(1)
  const original = g.n >= 12 && g.candidate < g.baseline && g.trialMiss <= g.miss ? standard : p.expected
  const focused = local.length ? predict(16) : original
  const pair = g.pair
  const useLocal = pair?.n >= 12 && pair.candidate < pair.baseline && pair.trialMiss <= pair.miss
  const weighted = useLocal ? focused : original
  // Keep the old choice frozen alongside the section-only estimate.
  // Sparse sections have a separate track record from repeated ones.
  const bucket = local.length < 3 ? 'sparse' : 'repeated'
  const evidence = clock.direct?.[bucket]
  let direct
  if (local.length) {
    const duration = core.sectionMedian(base, sorted[(sorted.length - 1) >> 1], section, floor)
    const target = Math.max(Math.ceil(p.issued / 1000) + 2, Math.round(start / 1000) + duration) * 1000
    if (Math.abs(target - weighted) <= 120000 && target !== weighted) direct = target
  }
  const useDirect =
    direct != null &&
    evidence?.n >= 20 &&
    evidence.candidate < evidence.baseline &&
    evidence.trialMiss <= evidence.miss
  const candidate = useDirect ? direct : weighted
  const applied = candidate > p.issued && (useDirect || candidate !== p.expected)
  return {
    start,
    family,
    id,
    base,
    candidate,
    baseline: p.expected,
    applied,
    line: row.line,
    standard,
    original,
    focused,
    weighted,
    direct,
    bucket,
    samples: local.length,
  }
}
export function scoreClock(state, p, row, core) {
  const c = p.clock
  if (!c || c.invalid || row.line !== c.line) return
  const stamp = row.stateSince
  if (
    !Number.isSafeInteger(stamp) ||
    stamp <= Math.max(p.last, p.issued) ||
    !Number.isSafeInteger(row.at) ||
    stamp > row.at ||
    stamp <= c.start
  )
    return
  const g = state.clock.families[c.family]
  const baseline = Math.abs(c.baseline - stamp)
  const candidate = Math.abs((c.standard ?? c.candidate) - stamp)
  const error = Math.abs(p.expected - stamp)
  g.n++
  g.baseline += baseline
  g.candidate += candidate
  g.miss += Number(!core.onTarget(baseline))
  g.trialMiss += Number(!core.onTarget(candidate))
  const residual = Math.max(-120, Math.min(120, Math.round((stamp - c.start) / 1000) - c.base))
  sample(g.errors, residual)
  sample(state.clock.segments[c.id], residual)
  const result = {
    baseline,
    candidate,
    error,
    applied: c.applied,
    issued: p.issued,
    lead: stamp - p.issued,
  }
  if (c.direct != null) {
    const groups = (state.clock.direct ??= {})
    const g = (groups[c.bucket] ??= empty())
    const a = Math.abs(c.weighted - stamp),
      b = Math.abs(c.direct - stamp)
    g.errors.push([a, b])
    if (g.errors.length > 200) {
      const [oldA, oldB] = g.errors.shift()
      g.baseline -= oldA
      g.candidate -= oldB
      g.miss -= Number(!core.onTarget(oldA))
      g.trialMiss -= Number(!core.onTarget(oldB))
    }
    g.n = g.errors.length
    g.baseline += a
    g.candidate += b
    g.miss += Number(!core.onTarget(a))
    g.trialMiss += Number(!core.onTarget(b))
    result.weighted = a
    result.direct = b
    result.usedDirect = c.candidate === c.direct
  }
  // Older in-flight forecasts have no matched challenger. Compare only
  // forecasts that disagree so identical predictions cannot open the gate.
  if (c.focused != null && c.focused !== c.original) {
    const pair = (g.pair ??= empty())
    result.original = Math.abs(c.original - stamp)
    result.focused = Math.abs(c.focused - stamp)
    pair.n++
    pair.baseline += result.original
    pair.candidate += result.focused
    pair.miss += Number(!core.onTarget(result.original))
    pair.trialMiss += Number(!core.onTarget(result.focused))
    result.switched = (c.weighted ?? c.candidate) === c.focused
  }
  return result
}
export function clockStats(history, checks) {
  const rows = history.flatMap((x) => (x.clock ? [x.clock] : []))
  const n = rows.length
  if (!n) return null
  const report = (k, set = rows) => {
    const xs = set.map((x) => x[k]).sort((a, b) => a - b)
    return {
      mae: +(xs.reduce((a, b) => a + b, 0) / 1000 / xs.length).toFixed(2),
      hits: xs.filter((x) => x <= 15000).length,
      p95: xs[Math.ceil(xs.length * 0.95) - 1] / 1000,
    }
  }
  const ahead = rows.filter((x) => x.lead >= 60000 && x.lead <= 300000)
  const switched = rows.filter((x) => x.switched)
  const direct = rows.filter((x) => x.usedDirect)
  const original = (set) =>
    report(
      'error',
      set.map((x) => ({ error: x.switched ? x.original : (x.weighted ?? x.error) })),
    )
  return {
    n,
    original: original(rows),
    switched: switched.length
      ? {
          n: switched.length,
          original: report('original', switched),
          selected: report('focused', switched),
        }
      : null,
    direct: direct.length
      ? { n: direct.length, base: report('weighted', direct), selected: report('error', direct) }
      : null,
    checks,
    ahead: ahead.length
      ? {
          n: ahead.length,
          baseline: report('baseline', ahead),
          original: original(ahead),
          selected: report('error', ahead),
        }
      : null,
    lead: Math.round(median(rows.map((x) => x.lead)) / 1000),
    applied: rows.filter((x) => x.applied).length,
    baseline: report('baseline'),
    candidate: report('candidate'),
    selected: report('error'),
  }
}
