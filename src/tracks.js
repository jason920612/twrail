import { distance } from './engine.js'

// Layouts are shared immutable assets, kept out of sandbox snapshots.
export async function readTracks(region) {
  try {
    const response = await fetch('/tracks-' + region + '.json')
    if (response.ok) return await response.json()
  } catch {
    /* offline: keep the station-to-station line */
  }
}

export function trainPath(t, route, i) {
  return route.running?.(t)[i] ?? route(t.calls[i][0], t.calls[i + 1][0], t.coast, t.line)
}
export async function regionalTracks() {
  const [tw, jp] = await Promise.all(['taiwan', 'japan'].map(readTracks))
  if (!tw || !jp) return tw || jp
  const offset = tw.nodes.length
  for (const rows of Object.values(jp.edges))
    for (const [path, , , , , branches = []] of rows)
      for (const ids of [path, branches]) for (let i = 0; i < ids.length; i++) ids[i] += offset
  return {
    nodes: tw.nodes.concat(jp.nodes),
    platforms: tw.platforms.concat(jp.platforms),
    edges: { ...tw.edges, ...jp.edges },
  }
}
function requested(t, i) {
  return t.assigned?.[i] || t.platforms?.[t.calls[i]?.[3]]
}
function servicePlatform(t, s, other, incoming) {
  // JR West's station guide distinguishes the outer special rapid tracks.
  if (!['0408', 'JN006432'].includes(s) || !/新快速|はるか|サンダーバード/.test(t.jrService || t.kind))
    return
  const east = ['0461', 'JN006359'].includes(other)
  return east === incoming ? '6' : '1'
}
function available(edge, db) {
  const [a, b] = edge.split('-')
  let rows = db.edges[edge],
    reverse = false
  if (!rows) {
    rows = db.edges[b + '-' + a + edge.slice(a.length + b.length + 1)]
    reverse = true
  }
  return (
    rows?.map(([ids, forward, back, gauge, wire, branches = []]) => ({
      ids: reverse ? ids.slice().reverse() : ids,
      weight: reverse ? back : forward,
      gauge,
      wire,
      branches,
    })) || []
  )
}

function connect(db, steps, t, core, choices) {
  // A common node is mandatory at every intermediate station. A gap
  // costs more than any ordinary path and remains visibly unverified.
  let states = new Map([[null, { cost: 0 }]])
  for (const { a, b, key, from, to } of steps) {
    const next = new Map()
    const best = [...states.values()].reduce((m, x) => (x.cost < m.cost ? x : m))
    next.set(null, { prev: best, cost: best.cost + 100000 })
    const start = from == null ? null : requested(t, from),
      end = to == null ? null : requested(t, to)
    const prefA = from != null && servicePlatform(t, a, b, false)
    const prefB = to != null && servicePlatform(t, b, a, true)
    for (const row of choices(key)) {
      const { ids, weight, gauge } = row
      const u = ids[0],
        v = ids.at(-1)
      const x = db.nodes[u],
        y = db.nodes[v]
      if ((from != null && x[2] === 2) || (to != null && y[2] === 2)) continue
      if ((t.hsr || t.line?.includes('新幹線')) && gauge !== 1435) continue
      if (t.line?.startsWith('西日本旅客鉄道 · ') && !t.line.includes('新幹線') && gauge !== 1067) continue
      if ((start && x[3] !== start) || (end && y[3] !== end)) continue
      let prev = states.get(u)
      if (prev && prev.row.gauge !== gauge) prev = null
      if (!prev || states.get(null).cost < prev.cost) prev = states.get(null)
      const missed = Number(!!prefA && x[3] !== prefA) + Number(!!prefB && y[3] !== prefB)
      const service = Number(from == null && !!x[3] && !prefA) + Number(to == null && !!y[3] && !prefB)
      const cost = prev.cost + core.trackCost(Math.min(999, weight), missed, service)
      if (cost < (next.get(v)?.cost ?? Infinity)) next.set(v, { row, prev, cost })
    }
    states = next
  }
  let state = [...states.values()].reduce((m, x) => (x.cost < m.cost ? x : m))
  for (let j = steps.length - 1; j >= 0; j--) {
    steps[j].row = state.row
    state = state.prev
  }
}

function assemble(db, steps, base, t, i) {
  if (!steps.some((s) => s.row || s.left || s.right)) return base
  const points = [],
    arc = [],
    switches = [],
    branches = []
  let total = 0,
    mapped = 0
  function push(p, sw = false) {
    const d = points.length ? distance(points.at(-1), p) : 0
    if (points.length && d < 0.005) return
    points.push(p)
    arc.push((total += d))
    if (sw) switches.push(total)
  }
  for (const { row, original, left, right } of steps) {
    if (row) {
      mapped++
      for (const id of row.ids) {
        const p = db.nodes[id]
        push([p[0], p[1]], p[2] === 1)
        if (row.branches.includes(id)) branches.push(total)
      }
    } else {
      // Blend an unmatched baseline into neighbouring mapped endpoints.
      // The transition is always shown as inferred, with no switch markers.
      const { points: p, arc: ds, len } = original
      const shift = (end, at) => (end ? [end[0] - at[0], end[1] - at[1]] : [0, 0])
      const a = shift(left, p[0]),
        b = shift(right, p.at(-1))
      const fade = (d) => Math.max(0, 1 - d / Math.max(1, Math.min(500, len / 2)))
      p.forEach((q, k) => push(q.map((n, j) => n + a[j] * fade(ds[k]) + b[j] * fade(len - ds[k]))))
    }
  }
  const start = steps[0].row?.ids[0],
    end = steps.at(-1).row?.ids.at(-1)
  if (!total) return base
  return {
    ...base,
    points,
    arc,
    len: total,
    track: {
      switches,
      branches,
      mapped,
      all: steps.length,
      gauge: steps.find((s) => s.row)?.row.gauge,
      start,
      end,
      departure: db.nodes[start]?.[3],
      platform: db.nodes[end]?.[3],
      requested: requested(t, i + 1),
      source: t.assigned?.[i + 1] ? '沙盒指定' : requested(t, i + 1) ? '班表指定' : '配線推估',
    },
  }
}
export function attachTracks(route, net, db, core) {
  if (!db) return
  const cache = new WeakMap(),
    availableByEdge = new Map(),
    patterns = new Map()
  function choices(key) {
    if (!availableByEdge.has(key)) availableByEdge.set(key, available(key, db))
    return availableByEdge.get(key)
  }
  route.running = (t) => {
    if (cache.has(t)) return cache.get(t)
    // A timetable sync replaces trip objects. Geometry only depends on the
    // stop pattern and routing inputs, never on departure times or delays.
    // Keep references weak so old trips cannot pin whole corridors in memory.
    const key = JSON.stringify([
      t.line,
      t.coast,
      t.hsr,
      t.jrService || t.kind,
      t.calls.map(([station], i) => [station, requested(t, i), !!t.assigned?.[i]]),
    ])
    const shared = patterns.get(key)?.deref()
    if (shared) {
      cache.set(t, shared)
      return shared
    }
    const legs = [],
      steps = []
    for (let i = 0; i < t.calls.length - 1; i++) {
      const path = route(t.calls[i][0], t.calls[i + 1][0], t.coast, t.line)
      const leg = path.sections.map((section, j) => {
        const [a, b] = section.split('-')
        const original = route(a, b, t.coast, t.line)
        const edge = path.edgeKeys[j]
        const key = section + edge.slice(section.length)
        const step = {
          a,
          b,
          key,
          original,
          from: j === 0 ? i : null,
          to: j === path.sections.length - 1 ? i + 1 : null,
        }
        steps.push(step)
        return step
      })
      legs.push({ path, leg })
    }
    connect(db, steps, t, core, (key) => (net.structures?.[key] ? [] : choices(key)))
    steps.forEach((s, j) => {
      if (!s.row) {
        s.left = db.nodes[steps[j - 1]?.row?.ids.at(-1)]
        s.right = db.nodes[steps[j + 1]?.row?.ids[0]]
      }
    })
    const paths = legs.map(({ path, leg }, i) => assemble(db, leg, path, t, i))
    cache.set(t, paths)
    patterns.set(key, new WeakRef(paths))
    if (patterns.size > 1024) patterns.delete(patterns.keys().next().value)
    return paths
  }
  route.assign = (t, c, platform) => {
    const i = c.i + 1
    if (c.turnout) return '試跑副線使用中'
    const assigned = { ...t.assigned, [i]: platform }
    const old = route.running(t),
      next = route.running({ ...t, assigned })
    if (
      platform &&
      (next[i - 1].track?.platform !== platform ||
        next[i - 1].track.mapped < (old[i - 1].track?.mapped || 0))
    )
      return '找不到通往這個月台的連續進路'
    if (next[i] && (old[i]?.track?.mapped || 0) > (next[i]?.track?.mapped || 0))
      return '月台沒有相連的出站路線'
    for (let j = 0; j < i; j++) {
      const before = old[j],
        after = next[j]
      const limit = j === i - 1 ? c.d + Math.max(18, c.speed * 0.6) : Infinity
      if (
        (j !== i - 1 && Math.abs(before.len - after.len) > 0.01) ||
        before.points.some(
          (p, k) => before.arc[k] <= limit && (!after.points[k] || distance(p, after.points[k]) > 0.01),
        )
      )
        return '已越過分岔或進路已鎖定'
    }
    t.assigned = assigned
    cache.set(t, next)
  }
  route.platforms = (path) => {
    const section = path.sections.at(-1)
    if (!section) return []
    const key = section + path.edgeKeys.at(-1).slice(section.length)
    return [
      ...new Set(
        choices(key)
          .map((r) => db.nodes[r.ids.at(-1)][3])
          .filter(Boolean),
      ),
    ].sort()
  }
}
