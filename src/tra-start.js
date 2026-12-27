// Pool one early downstream report per train. Each minute contributes
// unit mass, split between rounding and truncation as in condition().
export function startMedian(minutes, core) {
  const mass = new Map()
  for (const minute of minutes) {
    const norm = minute ? 60000 : 104000
    for (let d = minute ? -30 : 0; d < 60; d++) {
      const x = minute * 60 + d
      const weight = core.minuteWeight(d, 500) * (!x ? 60 : 1)
      mass.set(x, (mass.get(x) || 0) + weight / norm)
    }
  }
  let remaining = minutes.length / 2
  for (const x of [...mass.keys()].sort((a, b) => a - b)) {
    remaining -= mass.get(x)
    // Without an individual report, do not shift by more than one bin.
    if (remaining <= 1e-9) return Math.min(60, x)
  }
  return 0
}
const empty = () => ({ gap: 0, round: 0, truncate: 0, miss: 0 })
function add(s, delta, core) {
  const loss = core.minuteLoss(delta, 30, 60)
  s.gap += loss
  s.round += core.minuteLoss(delta, 30, 30)
  s.truncate += core.minuteLoss(delta, 0, 60)
  s.miss += +(loss > 15)
}
// Fit the upper tail only on matched, pre-departure forecasts. Score the
// reserve frozen at issue time, never a quantile including its own outcome.
const scores = () => ({
  n: 0,
  batches: 0,
  base: 0,
  trial: 0,
  missed: 0,
  outside: 0,
  used: 0,
  extra: 0,
  actual: 0,
})
function scoreReserve(stats, base, trial, used, late, at, core) {
  if (stats.at !== at) {
    stats.at = at
    stats.batches++
  }
  stats.n++
  const loss = (b) => core.rangeScore(b, Math.max(0, late - b))
  stats.base += loss(base)
  stats.trial += loss(trial)
  stats.missed += +(late > base)
  stats.outside += +(late > trial)
  stats.actual += +(late > used)
  stats.extra += used - 90
  stats.used += +(used > 90)
}
function reliable(s) {
  return s.n >= 20 && s.batches >= 3 && s.trial < s.base && s.outside <= s.missed
}
function tail(xs) {
  if (xs.length < 30) return
  return xs.slice().sort((a, b) => a - b)[Math.ceil(xs.length * 0.9) - 1]
}
export function updateStarts(filter, trips, rows, snap, core) {
  const m = (filter.starts ??= { seen: {}, minutes: [], pending: {} })
  const s = (filter.losses.starts ??= {
    n: 0,
    batches: 0,
    base: empty(),
    trial: empty(),
    applied: empty(),
    used: 0,
  })
  const pool = (m.reserves ??= { all: [], reported: [], absent: [] })
  const scoresByPool = (s.reserves ??= { all: scores(), reported: scores(), absent: scores() })
  const byId = new Map(rows.map((r) => [r.id, r]))
  const tod = (snap.at / 1000 + 28800) % 86400
  const now = tod + (Math.max(snap.at, snap.received ?? 0) - snap.at) / 1000
  const before = s.n
  for (const t of trips) {
    const id = t.id,
      row = byId.get(id),
      pending = m.pending[id]
    const start = t.calls[0][2]
    if (now > start + 5400) delete m.pending[id]
    if (m.seen[id] || !row || !Number.isInteger(row.delay) || row.delay < 0 || row.delay > 240) continue
    const j = t.calls.findIndex((c) => c[0] === row.station)
    if (j <= 0) continue
    const a = t.calls[j][1],
      offset = tod - a - row.delay * 60
    if (a <= start || a - start > 1800 || offset < -180 || offset > 900) continue
    m.seen[id] = true
    delete m.pending[id]
    if (pending && pending.available < snap.at && a - pending.when >= 60) {
      s.n++
      add(s.base, -row.delay * 60, core)
      add(s.trial, pending.seconds - row.delay * 60, core)
      add(s.applied, (pending.active ? pending.seconds : 0) - row.delay * 60, core)
      if (pending.active && pending.seconds) s.used++
      const lower = row.delay * 60 - 30
      const late = lower - (pending.active ? pending.seconds : 0)
      const r = pending.reserve
      if (r) {
        scoreReserve(scoresByPool.all, 90, r.all, r.used, late, snap.at, core)
        if (r.split != null)
          scoreReserve(scoresByPool[r.group], r.all, r.split, r.used, late, snap.at, core)
      }
      pool.all.push(lower)
      pool[pending.group].push(lower)
    }
    m.minutes.push(row.delay)
  }
  if (s.n > before) s.batches++
  if (m.minutes.length < 30) return
  s.samples = m.minutes.length
  s.seconds = startMedian(m.minutes, core)
  const a = s.trial,
    b = s.base
  s.active =
    s.n >= 30 &&
    s.batches >= 3 &&
    a.gap < b.gap &&
    a.miss <= b.miss &&
    a.round <= b.round &&
    a.truncate <= b.truncate
  const reserve = {}
  const width = (x) => Math.max(90, Math.min(3600, x - (s.active ? s.seconds : 0)))
  const all = tail(pool.all)
  if (all != null)
    for (const group of ['reported', 'absent']) {
      const split = tail(pool[group])
      const chosen = split != null && reliable(scoresByPool[group]) ? split : all
      reserve[group] = {
        group,
        all: width(all),
        split: split == null ? null : width(split),
        used: reliable(scoresByPool.all) ? width(chosen) : 90,
      }
    }
  for (const t of trips) {
    const id = t.id,
      lead = t.calls[0][2] - now,
      row = byId.get(id)
    if (filter.trains[id] || (row && (row.station !== t.calls[0][0] || row.delay !== 0))) {
      // A newer report supersedes the estimate on the map. Keep its
      // original value for evaluation even if this train was updated.
      if (m.pending[id]) m.pending[id].superseded = true
      continue
    }
    if (lead < 0 || lead > 1800 || m.pending[id] || m.seen[id]) continue
    const group = row ? 'reported' : 'absent'
    m.pending[id] = {
      group,
      reserve: reserve[group],
      at: snap.at,
      available: Math.max(snap.at, snap.received ?? 0),
      when: now,
      seconds: s.seconds,
      active: s.active,
      n: s.samples,
    }
  }
}

export function applyStart(t, schedule, forecast, now) {
  const start = schedule.calls[0][2]
  if (
    (!forecast.seconds && !(forecast.reserve?.used > 90)) ||
    forecast.superseded ||
    t.quantized ||
    t.delay ||
    now > start + 5400 ||
    now < start - 1800 ||
    (t.observed && t.observed !== schedule.calls[0][0])
  )
    return
  const deadlines = schedule.calls.map((c) => c[2])
  const shifts = [0]
  // Keep the origin fixed. After the studied half hour, release at most
  // 1/30 of each running time to avoid a jump or inverted station times.
  let seconds = forecast.active ? forecast.seconds : 0
  for (let i = 1; i < t.calls.length; i++) {
    const [, a] = schedule.calls[i]
    const running = Math.max(0, a - Math.max(start + 1800, deadlines[i - 1]))
    seconds = Math.max(0, seconds - Math.floor(running / 30))
    const call = t.calls[i]
    if (forecast.reserve?.used > 90 && a - start <= 1800) {
      // Arrival risk must not increase the next train's early-departure margin.
      ;(t.startReserve ??= {})[i] = forecast.reserve.used
    }
    const add = Math.max(0, a + seconds - call[1])
    shifts.push(add)
    call[1] += add
    call[2] += add
  }
  if (shifts.some(Boolean)) t.startForecast = { deadlines, shifts, n: forecast.n }
}
