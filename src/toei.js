// Time is expressed in local service seconds, including negative values for
// trains which began the previous day. Stop sequence, not station name, is
// the key on the Oedo loop, which calls at Tochomae twice.
export function updateTrip(t, snap, midnight, learner, core) {
  const key = t.day + '/' + t.id.replace('⁻', '')
  const row = snap?.trips[key]
  if (row?.cancelled) return null
  const times = new Map(row?.times?.map((x) => [x[0], x]))
  let observed,
    uncertainty,
    delay = 0
  const calls = [],
    margins = [],
    departureMargins = [],
    offsets = {}
  const sec = (x) => x - midnight
  for (const [station, a, d, seq, pickup, dropoff] of t.calls) {
    const change = times.get(seq)
    if (change?.[4]) continue
    const [_, arr, dep, unc] = change || []
    let arrival = arr ? sec(arr) : a
    let departure = dep ? sec(dep) : d
    if (row?.stopped && row.seq === seq && row.at) {
      observed = station
      uncertainty = unc
      arrival = Math.min(arrival, sec(row.at))
      departure = Math.max(departure, sec(row.at))
      delay = Math.round((arrival - a) / 60)
    }
    const bias = learner?.bias?.[t.number + '-' + station]
    if (
      bias?.n >= 5 &&
      bias.candidateLoss < bias.rawLoss &&
      bias.misses <= bias.rawMisses &&
      unc === 60 &&
      arr > snap.at + 60
    )
      offsets[seq] = bias.value
    const prev = calls.at(-1)
    if (prev) arrival = Math.max(prev[2], arrival)
    departure = Math.max(arrival, departure)
    calls.push([station, arrival, departure, seq, pickup, dropoff])
    margins.push(unc > 0 ? unc : null)
    departureMargins.push(change?.[5] > 0 ? change[5] : null)
  }
  if (calls.length < 2) return null
  const result = {
    ...t,
    calls,
    margins,
    departureMargins,
    offsets,
    delay,
    observed,
    uncertainty,
    realtime: !!row,
  }
  if (row?.at) {
    result.measured = row.at
    result.atSequence = row.stopped ? row.seq : undefined
    const event = times.get(row.seq)
    if (!row.stopped && row.point && event?.[4] && event[1] === row.at && row.at <= snap.at)
      result.passing = { point: row.point, seq: row.seq, time: sec(row.at) }
  }
  return result
}
// Weighted isotonic regression after subtracting minimum running times.
// Pool adjacent violations; restore the offsets to get feasible motion times.
// GTFS passenger times are kept unchanged for route planning.
export const maxSpeed = (t) => (t.number === 6 ? 110 : t.number === 5 ? 165 : 260)
export function motionTimes(t, route, core) {
  const blocks = [],
    offsets = []
  const values = t.calls.map((c) => c.slice(0, 3))
  let offset = 0
  for (let i = 0; i < t.calls.length; i++) {
    const call = t.calls[i]
    if (i) {
      const metres = Math.max(1, Math.min(100000, Math.ceil(route(t.calls[i - 1][0], call[0]).len)))
      offset += core.runFloor(metres, maxSpeed(t))
    }
    offsets.push(offset)
    const correction = t.offsets?.[call[3]] || 0
    const weight = call[3] === t.atSequence ? 1000000 : 1
    for (const time of [call[1], call[2]]) {
      const b = { value: time + correction - offset, weight, n: 1 }
      while (blocks.length && blocks.at(-1).value > b.value) {
        const prev = blocks.pop()
        b.value = (prev.value * prev.weight + b.value * b.weight) / (prev.weight + b.weight)
        b.weight += prev.weight
        b.n += prev.n
      }
      blocks.push(b)
    }
  }
  let index = 0
  for (const b of blocks)
    for (let j = 0; j < b.n; j++) {
      const i = Math.floor(index / 2)
      values[i][1 + (index % 2)] = Math.round(b.value) + offsets[i]
      index++
    }
  if (t.passing) alignPass(t, values, offsets, route, core)
  return values
}
// Express services report passage of non-stops. Keep the through speed
// curve intact and consume only available slack on either side of the run.
function alignPass(t, values, offsets, route, core) {
  const {
    point: [lon, lat],
    seq,
    time,
  } = t.passing
  const i = t.calls.findIndex((c) => c[3] > seq)
  if (i < 1 || t.calls[i - 1][3] >= seq) return
  const a = values[i - 1],
    b = values[i]
  const { points, arc, len } = route(a[0], b[0])
  const scale = Math.cos((lat * Math.PI) / 180)
  let best = 100,
    along = 0
  for (let j = 1; j < points.length; j++) {
    const [x, y] = points[j - 1]
    const dx = (points[j][0] - x) * scale,
      dy = points[j][1] - y
    const u = (lon - x) * scale,
      v = lat - y
    const f = Math.max(0, Math.min(1, (u * dx + v * dy) / (dx * dx + dy * dy || 1)))
    const d = Math.hypot(u - f * dx, v - f * dy) * 111320
    if (d < best) {
      best = d
      along = arc[j - 1] + f * (arc[j] - arc[j - 1])
    }
  }
  if (!(along > 0 && along < len)) return
  let lo = 0,
    hi = 10000
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (core.motion(mid) * len < along * 10000) lo = mid + 1
    else hi = mid
  }
  const delta = time - Math.round(a[2] + ((b[1] - a[2]) * lo) / 10000)
  if (Math.abs(delta) > 120) return
  a[2] += delta
  b[1] += delta
  for (let j = i - 1; j >= 0; j--) {
    if (j < i - 1) values[j][2] = Math.min(values[j][2], values[j + 1][1] - (offsets[j + 1] - offsets[j]))
    values[j][1] = Math.min(values[j][1], values[j][2])
  }
  for (let j = i; j < values.length; j++) {
    if (j > i) values[j][1] = Math.max(values[j][1], values[j - 1][2] + offsets[j] - offsets[j - 1])
    values[j][2] = Math.max(values[j][1], values[j][2])
  }
}
export function scoreToei(audit, trips, snap, midnight, core, issued, route) {
  if (!snap || snap.at <= audit.at) return
  const { pending, bias, history } = audit
  for (const t of trips) {
    const trip = t.day + '/' + t.id.replace('⁻', ''),
      row = snap.trips[trip]
    if (!row) continue
    const events = new Map(row.times.map((x) => [x[0], x]))
    const motion = route ? motionTimes(t, route, core) : null
    for (const [i, [station, a, , seq]] of t.calls.entries()) {
      const id = trip + '/' + seq,
        f = pending[id]
      const ev = events.get(seq)
      const group = t.number + '-' + station
      // A past GTFS-RT event is still not independent ground truth. Only
      // compare the previously frozen prediction with a later source revision.
      if (
        f &&
        !f.done &&
        ev &&
        !ev[4] &&
        ev[1] > f.issued &&
        ev[1] <= snap.at &&
        ev[3] > 0 &&
        ev[3] <= 30 &&
        row.seq >= seq &&
        row.at >= ev[1]
      ) {
        const diff = ev[1] - f.eta
        if (Math.abs(diff) > 3600) continue
        history.push({ error: Math.abs(diff), raw: Math.abs(ev[1] - f.raw), unc: ev[3], at: snap.at })
        const b = (bias[group] ??= { n: 0, value: 0 })
        const residual = ev[1] - f.raw
        if (f.candidate != null) {
          const tested = Math.abs(residual - f.candidate)
          b.candidateLoss = (b.candidateLoss || 0) + tested
          b.rawLoss = (b.rawLoss || 0) + Math.abs(residual)
          b.misses = (b.misses || 0) + Number(tested > 15)
          b.rawMisses = (b.rawMisses || 0) + Number(Math.abs(residual) > 15)
        }
        b.value = core.bias(b.value, Math.max(-180, Math.min(180, residual)))
        b.n++
        f.done = true
      }
      const eta = midnight + (motion?.[i][1] ?? a)
      if (!f && eta - issued >= 60 && eta - issued <= 300 && ev?.[3] === 60 && !ev[4] && ev[1] > issued)
        pending[id] = { eta, raw: ev[1], issued, candidate: bias[group]?.value || 0 }
    }
  }
  for (const [id, f] of Object.entries(pending)) if (issued - f.eta > 7200) delete pending[id]
  audit.history = history.slice(-10000)
  audit.at = snap.at
}
export function reportToei(audit) {
  const h = audit.history,
    n = h.length
  const mean = (k) => (n ? +(h.reduce((s, x) => s + x[k], 0) / n).toFixed(2) : null)
  return {
    n,
    mae: mean('error'),
    baseline: mean('raw'),
    pending: Object.values(audit.pending).filter((x) => !x.done).length,
    groups: Object.keys(audit.bias).length,
  }
}
