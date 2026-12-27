import { newTram, observeTram, tramTrial, enableTram, scoreTram } from './toei-tram.js'
import { stopWindowReport } from './toei-windows.js'
import { observeTransfers, transferProfile, transferReport } from './toei-connections.js'
import { pathTrial, learnPath, pathStats, newPaths } from './toei-path.js'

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
    result.reportSequence = row.seq
    result.sourceSecond = sec(snap.at)
    result.transferProfile = learner?.transferProfile?.[t.number]
    result.measured = row.at
    result.atSequence = row.stopped ? row.seq : undefined
    if (row.stopped && row.at <= (snap.received ?? snap.at) && Math.abs(snap.at - row.at) <= 60)
      result.stoppedSecond = sec(row.at)
    if (t.number === 6 && row.stopped && row.at <= snap.at && snap.at - row.at <= 60) {
      const anchor = t.calls.find((c) => c[3] === row.seq)
      const event = times.get(row.seq)
      if (anchor && event?.[1] > 0 && event[1] <= row.at && event[3] === 30 && !event[4]) {
        const floor = {}
        // A repeated report at the same sequence does not restart the leg.
        // Consume elapsed time only on that leg, not on subsequent legs.
        let prev = anchor,
          bound = sec(event[1])
        for (const call of t.calls) {
          const [station, a, , seq] = call
          const next = times.get(seq)
          if (seq <= row.seq || next?.[4]) continue
          const xs = learner?.legs?.[prev[0] + '-' + station] || []
          const typical = xs.slice().sort((a, b) => a - b)[xs.length >> 1]
          const duration = core.forecast(
            Math.max(1, Math.min(14400, a - prev[1])),
            typical || 0,
            xs.length,
            0,
          )
          bound = Math.max(sec(row.at), bound + duration)
          prev = call
          if (next?.[3] !== 60 || !next[1]) continue
          if (bound > sec(next[1])) floor[seq] = bound
        }
        if (Object.keys(floor).length) result.tramFloor = floor
      }
    }
    const event = times.get(row.seq)
    if (!row.stopped && row.point && event?.[4] && event[1] === row.at && row.at <= snap.at)
      result.passing = { point: row.point, seq: row.seq, time: sec(row.at) }
  }
  if (t.number === 6 && row) {
    if (learner?.tramModel) {
      result.tramTrial = tramTrial(learner.tramModel, result, row, times, snap, midnight)
      if (result.tramTrial && enableTram(learner.tramModel)) result.tramTimes = result.tramTrial
    } else if (row.tramTimes) result.tramTimes = row.tramTimes
  }
  if (learner?.pathModel) {
    const path = pathTrial(result, row, times, snap, midnight, learner.pathModel)
    if (path) {
      result.pathTrial = path
      if (path.active) result.offsets = { ...offsets, ...path.offsets }
    }
  } else if (row?.pathOffsets) result.offsets = { ...row.pathOffsets }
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
    const correction =
      t.tramTimes?.[call[3]] ??
      Math.max(t.offsets?.[call[3]] || 0, (t.tramFloor?.[call[3]] ?? -Infinity) - call[1])
    const weight = call[3] === t.atSequence ? 1000000 : 1
    // A previous published departure can be later than a subsequent stop
    // report. Anchor only the map trajectory, leaving passenger calls intact.
    const arrival =
      call[3] === t.atSequence && Number.isFinite(t.stoppedSecond)
        ? Math.min(call[1], t.stoppedSecond)
        : call[1]
    for (const time of [arrival, call[2]]) {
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
  if (t.tramCarry) {
    const { seq, carry, shift } = t.tramCarry
    for (const [i, c] of t.calls.entries()) {
      values[i][1] += c[3] <= seq ? carry : shift
      values[i][2] += c[3] < seq ? carry : shift
    }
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
  const model = (audit.pathModel ??= newPaths())
  const tram = (audit.tramModel ??= newTram())
  const profiles = audit.transferProfile || {}
  for (const t of trips) {
    const trip = t.day + '/' + t.id.replace('⁻', ''),
      row = snap.trips[trip]
    if (!row) continue
    const events = new Map(row.times.map((x) => [x[0], x]))
    if (t.number === 6 && row.stopped && row.at <= snap.at) {
      const i = t.calls.findIndex((c) => c[3] === row.seq)
      if (i >= 0) {
        const from = t.calls[i - 1],
          to = t.calls[i],
          current = events.get(row.seq)
        const last = (audit.lastTram ??= {})[trip]
        if (
          current?.[3] === 30 &&
          current[1] > 0 &&
          current[1] <= row.at &&
          (!last || last.seq < row.seq)
        ) {
          if (from && last?.seq === from[3]) {
            const elapsed = current[1] - last.at
            if (elapsed >= 20 && elapsed <= 600) {
              const xs = ((audit.legs ??= {})[from[0] + '-' + to[0]] ??= [])
              xs.push(elapsed)
              if (xs.length > 30) xs.shift()
            }
          }
          audit.lastTram[trip] = { seq: row.seq, at: current[1] }
        }
      }
    }
    if (t.number === 6) observeTram(tram, t, trip, row, events, snap)
    const motion = route ? motionTimes(t, route, core) : null
    const path = t.pathTrial
    const alternate =
      route && path && Object.keys(path.offsets).length
        ? motionTimes(
            { ...t, offsets: path.active ? path.previous : { ...t.offsets, ...path.offsets } },
            route,
            core,
          )
        : motion
    observeTransfers(audit, t, row, events, motion, midnight, issued, profiles[t.number])
    const previous =
      route && (t.tramFloor || t.tramTimes)
        ? motionTimes({ ...t, tramFloor: undefined, tramTimes: undefined }, route, core)
        : motion
    const oldMotion =
      route && t.tramTimes ? motionTimes({ ...t, tramTimes: undefined }, route, core) : motion
    const trialMotion = t.tramTimes
      ? motion
      : route && t.tramTrial
        ? motionTimes({ ...t, tramTimes: t.tramTrial }, route, core)
        : null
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
        f.done = true
        if (f.tramPair) scoreTram(tram, f.tramPair, ev[1])
        if (f.path) learnPath(model, f.path, ev[1])
        if (Number.isFinite(f.tram)) {
          const samples = (audit.tram ??= [])
          samples.push({
            version: f.tramVersion,
            before: Math.abs(ev[1] - f.tram),
            after: Math.abs(ev[1] - (f.tramPair?.base ?? f.eta)),
            collapsed: f.raw <= f.issued,
          })
          // An already expired source ETA cannot be used as a forecast
          // baseline or to train the station correction.
          if (f.raw <= f.issued) continue
        }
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
      }
      const eta = midnight + (motion?.[i][1] ?? a)
      const other = midnight + (alternate?.[i][1] ?? a)
      const base = path?.active ? other : midnight + (oldMotion?.[i][1] ?? a)
      const trial = trialMotion ? midnight + trialMotion[i][1] : base
      const rebuilt = t.tramFloor?.[seq] != null && seq > row.seq && ev?.[1] > 0
      if (
        !f &&
        base - issued >= 60 &&
        base - issued <= 300 &&
        ev?.[3] === 60 &&
        !ev[4] &&
        (ev[1] > issued || rebuilt)
      )
        pending[id] = {
          eta,
          raw: ev[1],
          issued,
          candidate: bias[group]?.value || 0,
          ...(path?.keys[seq]
            ? {
                path: {
                  key: path.keys[seq],
                  line: t.number,
                  anchor: path.anchor,
                  base,
                  trial: path.active ? eta : other,
                  active: path.active,
                },
              }
            : {}),
          ...(trial !== base ? { tramPair: { base, trial, active: !!t.tramTimes } } : {}),
          ...(t.number === 6 && previous ? { tram: midnight + previous[i][1], tramVersion: 2 } : {}),
        }
    }
  }
  for (const [id, f] of Object.entries(pending)) if (issued - f.eta > 7200) delete pending[id]
  tram.history = tram.history.slice(-5000)
  for (const [key, at] of Object.entries(tram.seen)) if (issued - at > 14400) delete tram.seen[key]
  audit.history = history.slice(-10000)
  model.history = model.history.slice(-10000)
  for (const [key, p] of Object.entries(audit.transferPending || {}))
    if (issued - p.expected > 3600) delete audit.transferPending[key]
  audit.transferProfile = transferProfile(audit.transferSamples)
  if (audit.tram) audit.tram = audit.tram.slice(-5000)
  for (const [key, last] of Object.entries(audit.lastTram || {}))
    if (issued - last.at > 7200) delete audit.lastTram[key]
  audit.at = snap.at
}
export function reportToei(audit) {
  const h = audit.history,
    n = h.length
  const mean = (k) => (n ? +(h.reduce((s, x) => s + x[k], 0) / n).toFixed(2) : null)
  const samples = (audit.tram || []).filter((x) => x.version === 2)
  const stats = (k) => ({
    mae: +(samples.reduce((a, x) => a + x[k], 0) / samples.length).toFixed(2),
    hits: samples.filter((x) => x[k] <= 15).length,
    p95: samples.map((x) => x[k]).sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1],
  })
  return {
    n,
    stopWindows: stopWindowReport(audit.windows),
    transfers: transferReport(audit.transferSamples),
    spans: pathStats(audit.tramModel),
    spanTrials: pathStats(audit.tramModel, true),
    paths: pathStats(audit.pathModel),
    pathCount: Object.values(audit.pathModel?.paths || {}).filter((xs) => xs.length >= 3).length,
    tram: samples.length
      ? {
          n: samples.length,
          expired: samples.filter((x) => x.collapsed).length,
          before: stats('before'),
          after: stats('after'),
        }
      : null,
    mae: mean('error'),
    baseline: mean('raw'),
    pending: Object.values(audit.pending).filter((x) => !x.done).length,
    groups: Object.keys(audit.bias).length,
  }
}
