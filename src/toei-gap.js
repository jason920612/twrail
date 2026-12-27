import { motionTimes } from './toei.js'

export const newGaps = () => ({ at: 0, last: {}, history: [], expired: 0 })
const key = (t) => t.day + '/' + t.id.replace(/⁻$/, '')
function preferWait(history) {
  const xs = history.slice(-60)
  return (
    xs.length >= 12 &&
    new Set(xs.map((x) => x.batch)).size >= 3 &&
    xs.reduce((s, x) => s + x.wait - x.carry, 0) < 0 &&
    xs.filter((x) => x.wait <= 15).length >= xs.filter((x) => x.carry <= 15).length
  )
}
// Compare the time of the returning vehicle status to the modelled stop
// interval. A status time is not a measurement of arrival.
export function updateGaps(state, snap, base, midnight, route, core) {
  const issued = (snap.gapIssuedMs ?? snap.receivedMs ?? (snap.received + 1) * 1000) / 1000
  if (!(snap.at > state.at && snap.at <= issued)) return {}
  if (state.version !== snap.version) state.last = {}
  const waiting = preferWait(state.history)
  const projections = {},
    next = {}
  for (const t of base) {
    if (t.number !== 6) continue
    const id = key(t),
      row = snap.trips[id],
      prev = state.last[id]
    if (!row) {
      if (!prev) continue
      if (issued - prev.at > 180) {
        if (prev.issued) state.expired++
        continue
      }
      // Freeze once. A second missing snapshot must never extend the wait.
      if (!prev.issued) {
        prev.issued = issued
        prev.wait = prev.carry + Math.ceil(issued - prev.at) + 30
        prev.selected = waiting ? prev.wait : prev.carry
      }
      next[id] = prev
      projections[id] = { at: prev.at, seq: prev.seq, carry: prev.carry, shift: prev.selected }
      continue
    }
    if (
      row.cancelled ||
      !row.stopped ||
      !(row.at > 0 && row.at <= issued && issued - row.at <= 60) ||
      row.times?.some((e) => e[4])
    )
      continue
    const i = t.calls.findIndex((c) => c[3] === row.seq)
    if (i < 0) continue
    const times = motionTimes(t, route, core)
    const [, a, d] = times[i]
    const at = row.at - midnight
    if (prev?.issued && row.at > prev.issued && row.at - prev.at <= 180 && row.seq >= prev.seq) {
      // Preserve the arrival already observed at the last stop. Only its
      // departure can move later while waiting for the next report.
      const distance = (shift) =>
        Math.max(0, a + (row.seq === prev.seq ? Math.min(shift, prev.carry) : shift) - at, at - d - shift)
      state.history.push({
        batch: snap.at,
        lead: row.at - prev.issued,
        base: distance(0),
        carry: distance(prev.carry),
        wait: distance(prev.wait),
        selected: distance(prev.selected),
      })
    }
    // Only late trams with a remaining stop qualify. Do not infer a delay
    // from an early departure, cancellation, or silent termination.
    if (i < t.calls.length - 1 && at - d >= 30) next[id] = { seq: row.seq, at: row.at, carry: at - d }
  }
  state.at = snap.at
  state.version = snap.version
  state.last = next
  state.history = state.history.slice(-1000)
  return projections
}
export function gapStats(state) {
  if (!state?.history.length) return
  const metrics = (xs) => {
    if (!xs.length) return
    const score = (k) => ({
      mean: +(xs.reduce((s, x) => s + x[k], 0) / xs.length).toFixed(2),
      within: xs.filter((x) => x[k] <= 15).length,
    })
    return {
      n: xs.length,
      base: score('base'),
      carry: score('carry'),
      wait: score('wait'),
      selected: score('selected'),
    }
  }
  return {
    ...metrics(state.history),
    ahead: metrics(state.history.filter((x) => x.lead >= 30)),
    expired: state.expired,
  }
}
export function applyGap(t, snap, when) {
  if (!snap?.projections || t.number !== 6 || t.realtime) return
  const p = snap.projections[key(t)]
  if (
    p &&
    when >= (snap.gapIssuedMs ?? snap.receivedMs ?? (snap.received + 1) * 1000) &&
    when >= p.at * 1000 &&
    when <= (p.at + 180) * 1000
  )
    t.tramCarry = p
}
