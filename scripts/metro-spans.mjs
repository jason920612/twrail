import { bufferReport } from '../src/metro-buffers.js'
import { newMetroSpans, updateMetroSpans, spanReport } from '../src/metro-spans.js'
// Reconstruct the former section-by-section ETA from the recorded shift.
function original(t) {
  if (!t.spanOffsets) return t
  return {
    ...t,
    calls: t.calls.map(([s, a, d], i) => [s, a - (t.spanOffsets[i] || 0), d - (t.spanOffsets[i] || 0)]),
  }
}
export function replayMetroSpans(snaps, core, seed = false) {
  const state = newMetroSpans()
  const cutoff = snaps[Math.floor((snaps.length * 2) / 3)]?.at
  const rows = [],
    buffers = []
  for (const snap of snaps) {
    const scores = updateMetroSpans(
      state,
      snap.trips.map(original),
      snap.at,
      core,
      seed
        ? null
        : (records) => {
            for (const r of records) if (r.issued >= cutoff) buffers.push(r)
          },
    )
    if (!seed) for (const s of scores) if (s.issued >= cutoff) rows.push(s)
  }
  if (seed) {
    for (const queue of Object.values(state.pending)) for (const p of queue) p.seed = true
    state.history = []
    if (state.buffers) state.buffers.history = []
    return state
  }
  return {
    buffers: bufferReport(buffers),
    all: spanReport(rows),
    byStops: Object.fromEntries(
      Object.entries(Object.groupBy(rows, (r) => r.i)).map(([i, xs]) => [i, spanReport(xs)]),
    ),
  }
}
