// Only the previous batch can influence the next prediction. Follow the
// train's actual calling pattern, including the coast/mountain branch.
function tracks(t, start, finish, route) {
  const via = [start.station]
  for (let i = start.index + 1; i <= finish.index; i++) via.push(t.calls[i][0])
  if (via.at(-1) !== finish.station) via.push(finish.station)
  const edges = []
  for (let i = 1; i < via.length; i++) edges.push(...route(via[i - 1], via[i], t.coast).sections)
  return edges
}
export function trafficSample(t, start, finish, route) {
  const edges = tracks(t, start, finish, route)
  const metres = edges.map((edge) => {
    const [a, b] = edge.split('-')
    return Math.max(1, Math.round(route(a, b, t.coast).len))
  })
  const total = metres.reduce((a, b) => a + b, 0)
  if (!total || total > 1000000) return
  return { id: t.id, edges, metres, total, increase: Math.max(0, finish.minute - start.minute) * 60 }
}
export function trafficAhead(t, state, samples, route, core) {
  const byEdge = new Map()
  for (const sample of samples) {
    if (!sample || sample.id === t.id) continue
    for (const [i, edge] of sample.edges.entries()) {
      const values = byEdge.get(edge) || []
      values.push(core.sharedDelay(sample.increase, sample.metres[i], sample.total))
      byEdge.set(edge, values)
    }
  }
  const seconds = {}
  let extra = 0,
    from = state.station
  const start = t.calls[state.index][2] + (state.offset || 0)
  for (let j = state.index + 1; j < t.calls.length; j++) {
    const [to, arr] = t.calls[j]
    if (arr - start > 1800) break
    for (const edge of route(from, to, t.coast).sections) {
      const list = byEdge.get(edge)
      if (list) {
        list.sort((a, b) => a - b)
        extra = Math.min(300, extra + list[(list.length - 1) >> 1])
      }
      const station = edge.split('-')[1]
      if (extra) seconds[station] = extra
    }
    if (extra) seconds[to] = extra
    from = to
  }
  return extra
    ? { seconds, until: t.calls.findIndex((c, i) => i > state.index && c[1] - start > 1800), extra }
    : null
}
export function trafficDelay(state, index, station) {
  const q = state.traffic
  if (!q || index < state.index) return 0
  return q.seconds[station] ?? (q.until >= 0 && index >= q.until ? q.extra : 0)
}
export function useTraffic(s) {
  return !!s && s.n >= 20 && s.miss <= s.rawMiss && s.better > s.worse && s.candidate < 0.95 * s.raw
}

export function scaledTraffic(seconds, factor = 1) {
  return Math.min(300, Math.round(seconds * factor))
}

const empty = () => ({ gap: 0, round: 0, truncate: 0, nominal: 0, miss: 0 })
function score(stats, delta, core) {
  const gap = core.minuteLoss(delta, 30, 60)
  stats.gap += gap
  stats.round += core.minuteLoss(delta, 30, 30)
  stats.truncate += core.minuteLoss(delta, 0, 60)
  stats.nominal += Math.abs(delta)
  stats.miss += Number(gap > 15)
}

// All candidates share the same delay estimate and the same previous
// fleet snapshot. Only the response to the leading trains differs.
export function learnTrafficScale(losses, rows, core) {
  const model = (losses.scales ??= { groups: {}, changed: 0, original: empty(), chosen: empty() })
  const touched = new Set()
  for (const { key, delta, extra, used } of rows) {
    const group = (model.groups[key] ??= {
      n: 0,
      batches: 0,
      factor: 1,
      trials: { 1: empty(), 0.5: empty(), 2: empty() },
    })
    touched.add(group)
    group.n++
    for (const [factor, stats] of Object.entries(group.trials))
      score(stats, delta + scaledTraffic(extra, Number(factor)), core)
    if (used != null && used !== extra) {
      model.changed++
      score(model.original, delta + extra, core)
      score(model.chosen, delta + used, core)
    }
  }
  for (const g of touched) {
    g.batches++
    g.factor = 1
    if (g.n < 30 || g.batches < 3) continue
    const base = g.trials[1]
    for (const factor of [0.5, 2]) {
      const x = g.trials[factor]
      if (
        x.gap < base.gap * 0.97 &&
        x.gap < g.trials[g.factor].gap &&
        x.round <= base.round &&
        x.truncate <= base.truncate &&
        x.nominal <= base.nominal &&
        x.miss <= base.miss
      )
        g.factor = factor
    }
  }
  return model.groups
}
