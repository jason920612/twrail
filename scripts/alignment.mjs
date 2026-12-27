import fs from 'node:fs'
import { distance, point } from '../src/engine.js'

const core = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync('public/rail.wasm'))).exports
const radians = Math.PI / 180
function direction(a, b) {
  return Math.atan2(b[1] - a[1], (b[0] - a[0]) * Math.cos(((a[1] + b[1]) * radians) / 2))
}
function bend(a, b, c) {
  return Math.acos(Math.cos(direction(a, b) - direction(b, c)))
}

// Two branches of a turnout share a graph vertex, but travelling between
// them would require reversing away from a station. Ignore very short
// survey gaps and the first/last joins to a shared station centre.
function reversalCount(path) {
  return path.filter((p, i) => {
    if (i < 2 || i > path.length - 3) return false
    let j = i - 1,
      h = i + 1
    while (j > 1 && distance(p, path[j]) < 15) j--
    while (h < path.length - 2 && distance(p, path[h]) < 15) h++
    const span = Math.min(distance(p, path[j]), distance(p, path[h]))
    return span > 14 && bend(path[j], p, path[h]) > 120 * radians
  }).length
}

// Prefer fewer reversals, then shorter paths for essential links. Do not
// disconnect any station or join different companies or lines.
export function pruneReversals(links) {
  const parent = new Map()
  const find = (x) => (parent.has(x) ? find(parent.get(x)) : x)
  const connect = (key) => {
    const [a, b] = key.split('-').map(find)
    if (a === b) return false
    parent.set(a, b)
    return true
  }
  const candidates = []
  for (const [k, { path }] of links) {
    const count = reversalCount(path)
    if (count) candidates.push({ k, count, d: links.get(k).d })
    else connect(k)
  }
  for (const { k } of candidates.sort((a, b) => a.count - b.count || a.d - b.d))
    if (!connect(k)) links.delete(k)
}

// Some tile paths pass a station, run down a siding and return along the
// same track. Clip only a near-return within the station matching area.
function trimOverrun(p) {
  let length = 0,
    best = 65,
    cut = 0
  for (let i = 1; i < p.length - 1 && length < 1200; i++) {
    length += distance(p[i - 1], p[i])
    const miss = distance(p[0], p[i])
    if (miss < best && length > 3 * miss + 12) {
      cut = i
      best = miss
    }
  }
  if (cut) p.splice(1, cut)
}

// Some source tiles already round tiny out-and-back jumps with dozens
// of vertices. Compare length with net travel over a whole train car,
// since each individual vertex on a doubled-back arc can look gentle.
function trimLoops(points) {
  const out = []
  for (const q of points) {
    let travelled = 0
    let cut = out.length
    for (let i = out.length - 1; i >= 0; i--) {
      travelled += distance(out[i], out[i + 1] || q)
      if (travelled > 300) break
      if (distance(out[i], q) < 0.45 * travelled) cut = i + 1
    }
    out.length = cut
    out.push(q)
  }
  return out
}

// Only smooth short, high-curvature discontinuities. Use uniform
// metre spacing so clusters of digitised points cannot outweigh a
// neighbouring long segment. Keep the station anchors unchanged.
function soften(points, lockEnds = false) {
  const arc = [0]
  for (let i = 1; i < points.length; i++) arc.push(arc[i - 1] + distance(points[i - 1], points[i]))
  const len = arc.at(-1),
    path = { points, arc, len }
  const spikes = arc.filter(
    (d, i) =>
      i > 0 &&
      i < points.length - 1 &&
      (!lockEnds || Math.min(d, len - d) > 100) &&
      bend(point(path, d - 20), points[i], point(path, d + 20)) > 22 * radians,
  )
  if (!spikes.length) return points
  const samples = new Set(arc)
  for (const d of spikes) {
    for (let j = -60; j <= 60; j += 10)
      if (d + j > 0 && d + j < len && !arc.some((a) => Math.abs(d + j - a) < 6)) samples.add(d + j)
  }
  const result = []
  for (const d of [...samples].sort((a, b) => a - b)) {
    if (d === 0 || d === len) {
      result.push(d === 0 ? points[0] : points.at(-1))
      continue
    }
    const nearest = Math.min(...spikes.map((s) => Math.abs(s - d)))
    const raw = point(path, d)
    if (nearest < 65 && (Math.min(d, len - d) < 60 || distance(raw, result.at(-1)) < 3)) continue
    if (nearest >= 65) {
      result.push(raw)
      continue
    }
    const q = [0, 0]
    for (let j = -5; j <= 5; j++) {
      const p = point(path, d + j * 8)
      q[0] += p[0] / 11
      q[1] += p[1] / 11
    }
    const f = Math.min(1, (65 - nearest) / 25, 16 / (distance(q, raw) || 1))
    result.push(raw.map((x, k) => +(x + (q[k] - x) * f).toFixed(8)))
  }
  return result
}

function clean(path, tiled) {
  const p = path.slice()
  if (tiled) {
    trimOverrun(p)
    trimOverrun(p.reverse())
    p.reverse()
  }
  // MLIT station centres may be on another platform. A connector
  // pointing away from the outbound track creates a fictitious hook.
  if (!tiled) {
    for (let side = 0; side < 2; side++) {
      while (p.length > 2 && distance(p[0], p[1]) < 300 && bend(p[0], p[1], p[2]) > 100 * radians)
        p.splice(1, 1)
      p.reverse()
    }
  }
  // Remove doubled survey points and tiny backtracks at tile seams.
  const out = []
  for (const q of tiled ? trimLoops(p) : p) {
    while (out.length >= 2) {
      const a = out.at(-2),
        b = out.at(-1)
      const short = Math.min(distance(a, b), distance(b, q))
      if (
        short > 0.25 &&
        (short > (Math.min(distance(b, p[0]), distance(b, p.at(-1))) < 180 ? 18 : 13) ||
          bend(a, b, q) < 95 * radians)
      )
        break
      out.pop()
    }
    out.push(q)
  }
  return out
}

function outward(path, reverse) {
  return reverse ? path.slice().reverse() : path
}
function approach(edges, s, t) {
  const key = s + '-' + t,
    reverse = !edges[key]
  const path = edges[reverse ? t + '-' + s : key]
  if (!path) return
  const p = outward(path, reverse)
  return { path, reverse, p, key }
}

// A stop has one passenger location even where platforms are offset.
// Match only the two edges of a through service. Keep the anchor fixed,
// and align their short tangents without pulling a diverging branch in.
function alignStops(net) {
  const pairs = []
  for (const ids of Object.values(net.lines)) {
    for (let i = 1; i < ids.length - 1; i++) {
      const s = ids[i],
        left = approach(net.edges, s, ids[i - 1]),
        right = approach(net.edges, s, ids[i + 1])
      if (!left || !right || left.path === right.path) continue
      const centre = left.p[0]
      const delta = bend(left.p[1], centre, right.p[1])
      if (delta < 6 * radians) continue
      const reach = Math.min(
        180,
        45 + delta * 50,
        0.38 * distance(centre, left.p.at(-1)),
        0.38 * distance(centre, right.p.at(-1)),
      )
      if (reach < 5) continue
      for (const side of [left, right]) {
        side.j = side.p.findIndex((q) => distance(q, centre) >= reach)
        side.q = side.p[side.j]
      }
      const angle = bend(left.q, centre, right.q)
      // Sustained reversals are switchbacks, not a through curve.
      if (angle > 150 * radians || (delta > 165 * radians && angle > 120 * radians)) continue
      pairs.push({ left, right, centre, angle, reach })
    }
  }
  const used = new Map()
  for (const { left, right, centre, reach } of pairs.sort((a, b) => a.angle - b.angle)) {
    if (used.has(left.key) && used.has(right.key)) continue
    // Bisect headings, not coordinates. Uneven sample intervals otherwise
    // bias the tangent towards the more distant point.
    const a = direction(left.q, centre),
      b = direction(centre, right.q)
    const mean = Math.atan2(Math.sin(a) + Math.sin(b), Math.cos(a) + Math.cos(b))
    const bearing = used.has(left.key) ? used.get(left.key) + Math.PI : (used.get(right.key) ?? mean)
    const dx = Math.cos(bearing) / Math.cos(centre[1] * radians),
      dy = Math.sin(bearing)
    for (const side of [left, right]) {
      const { path, reverse, j } = side
      if (used.has(side.key)) continue
      const heading = side === left ? bearing + Math.PI : bearing
      const alignment = Math.cos(heading - direction(centre, side.q))
      if (alignment < 0.1) continue
      used.set(side.key, heading)
      const k = ((side === left ? -1 : 1) * reach * Math.min(0.25, alignment / 2)) / 111320
      const tangent = [centre[0] + dx * k, centre[1] + dy * k]
      path.splice(reverse ? path.length - j : 1, j - 1, tangent)
    }
  }
}

// Tangent circular fillet using a rational quadratic. Limit lateral
// displacement to 8 metres and the heading step to about six degrees.
function fillets(path) {
  const out = [path[0]]
  for (let i = 1; i < path.length - 1; i++) {
    const a = path[i - 1],
      b = path[i],
      c = path[i + 1]
    const turn = bend(a, b, c)
    if (turn < 6 * radians || turn > 120 * radians) {
      out.push(b)
      continue
    }
    const l = distance(a, b),
      r = distance(b, c)
    const target = Math.min(110, 180 * Math.tan(turn / 2), 8 / Math.tan(turn / 4))
    const cut =
      core.railSetback(Math.min(100000000, Math.floor(1000 * Math.min(l, r))), Math.round(1000 * target)) /
      1000
    if (!cut) {
      out.push(b)
      continue
    }
    const w = Math.cos(turn / 2),
      n = Math.ceil(turn / (6 * radians))
    for (let j = 0; j <= n; j++) {
      const t = j / n,
        u = (1 - t) ** 2,
        v = t * t,
        scale = u + 2 * w * t * (1 - t) + v
      out.push(
        b.map((x, k) => +(x + (cut * ((u * (a[k] - x)) / l + (v * (c[k] - x)) / r)) / scale).toFixed(8)),
      )
    }
  }
  out.push(path.at(-1))
  return out
}

export function alignTracks(net) {
  for (const [k, p] of Object.entries(net.edges)) {
    const [a, b] = k.split('-')
    const tiled = net.stops[a].entrance || net.stops[b].entrance
    const path = clean(p, tiled)
    net.edges[k] = tiled || k.startsWith('JT') ? soften(path) : path
  }
  alignStops(net)
  for (const [k, p] of Object.entries(net.edges)) {
    // Refine the joins between adjusted approaches and the existing tile track.
    const tiled = net.stops[k.split('-')[0]].entrance
    net.edges[k] = fillets(tiled ? soften(p, true) : p)
  }
  return net
}

// Station order in the source is topological. At a reversal or a
// terminal serving two branches, end one demonstration and start a
// separate run. This keeps carriages from folding onto the same track.
export function splitAtReversals(ids, tracks) {
  const runs = []
  let start = 0
  for (let i = 1; i < ids.length - 1; i++) {
    const left = approach(tracks, ids[i], ids[i - 1]).p
    const right = approach(tracks, ids[i], ids[i + 1]).p
    if (bend(left[1], left[0], right[1]) < 120 * radians) continue
    runs.push(ids.slice(start, i + 1))
    start = i
  }
  runs.push(ids.slice(start))
  return runs
}
