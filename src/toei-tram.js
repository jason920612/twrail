export function newTram() {
  return { spans: {}, seen: {}, history: [], recent: [] }
}
function anchors(t, row, times, snap) {
  const now = snap.received ?? snap.at
  if (!(row?.at > 0 && row.at <= now && now - row.at <= 60 && row.seq > 0)) return []
  const stops = []
  for (const [station, , , seq] of t.calls) {
    if (seq > row.seq) break
    const e = times.get(seq)
    if (e?.[1] > 0 && e[1] <= row.at && e[3] === 30 && !e[4]) stops.push({ station, seq, at: e[1] })
  }
  return stops
}
// Learn whole spans even when reports at intermediate stops were missing.
export function observeTram(model, t, trip, row, times, snap) {
  const stops = anchors(t, row, times, snap)
  for (const [i, end] of stops.entries()) {
    const id = trip + '/' + end.seq
    if (model.seen[id]) continue
    model.seen[id] = row.at
    for (const start of stops.slice(Math.max(0, i - 10), i)) {
      const d = end.at - start.at
      if (d <= 10 || d >= 1800) continue
      const xs = (model.spans[start.station + '-' + end.station] ??= [])
      xs.push(d)
      if (xs.length > 30) xs.shift()
    }
  }
}
const median = (xs) => xs.sort((a, b) => a - b)[xs.length >> 1]
export function tramTrial(model, t, row, times, snap, midnight) {
  const starts = anchors(t, row, times, snap).slice(-3)
  if (!starts.length) return
  const offsets = {}
  for (const [station, a, , seq] of t.calls) {
    const e = times.get(seq)
    if (seq <= row.seq || e?.[1] > (snap.received ?? snap.at) || !e?.[1] || e[4] || e[3] !== 60) continue
    const estimates = []
    for (const start of starts) {
      const xs = model.spans[start.station + '-' + station]
      if (xs?.length >= 2) estimates.push(start.at + median(xs.slice()))
    }
    if (estimates.length) {
      const pred = Math.max((snap.received ?? snap.at) + 20, median(estimates)) - midnight
      if (pred < (t.tramFloor?.[seq] ?? a)) offsets[seq] = pred - a
    }
  }
  if (Object.keys(offsets).length) return offsets
}
export function enableTram(model) {
  if (model.recent.length < 30) return false
  let loss = 0,
    hits = 0
  for (const { base, trial } of model.recent) {
    loss += trial - base
    hits += Number(trial <= 15) - Number(base <= 15)
  }
  return loss < 0 && hits >= 0
}
export function scoreTram(model, p, actual) {
  const sample = { base: Math.abs(p.base - actual), trial: Math.abs(p.trial - actual), active: p.active }
  model.history.push(sample)
  model.recent.push(sample)
  if (model.recent.length > 500) model.recent.shift()
}
