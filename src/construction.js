import { distance } from './engine.js'
import { isJapan } from './japan.js'

const mix = (a, b, f) => a.map((x, i) => x + (b[i] - x) * f)
function smooth(vertices) {
  const path = [vertices[0]]
  function lineTo(p) {
    const prev = path.at(-1)
    const steps = Math.ceil(distance(prev, p) / 60)
    for (let j = 1; j < steps; j++) path.push(mix(prev, p, j / steps))
    path.push(p)
  }
  for (let i = 1; i < vertices.length - 1; i++) {
    const a = vertices[i - 1],
      p = vertices[i],
      b = vertices[i + 1]
    const l = distance(a, p),
      r = distance(p, b)
    const radius = Math.min(400, l * 0.4, r * 0.4)
    const start = mix(p, a, radius / l),
      end = mix(p, b, radius / r)
    lineTo(start)
    const n = Math.max(8, Math.ceil(radius / 12))
    for (let j = 1; j <= n; j++) {
      const f = j / n
      path.push(mix(mix(start, p, f), mix(p, end, f), f))
    }
  }
  lineTo(vertices.at(-1))
  return path
}
export function previewTrack(w, { from, to, name, type, points = [] }) {
  const net = w.net
  const valid = (id) => net.stops[id] && (id.startsWith('X') || isJapan(id) === w.jp)
  if (!w.flags.build) return { error: '請先開啟自由建設' }
  if (!valid(from) || (to && !valid(to))) return { error: '請選擇同一地區的車站' }
  if (to && (from === to || net.edges[from + '-' + to] || net.edges[to + '-' + from]))
    return { error: '車站相同或已有直連軌道' }
  if (!to && !name?.trim()) return { error: '請輸入站名或選取既有車站' }
  if (!['地面', '高架', '隧道'].includes(type)) return { error: '請選擇軌道形式' }
  const vertices = [net.stops[from].p, ...points]
  if (to) vertices.push(net.stops[to].p)
  if (vertices.length < 2) return { error: '點地圖設定終點或轉彎位置' }
  for (const [i, p] of vertices.entries()) {
    if (!p.every(Number.isFinite) || Math.abs(p[0]) > 180 || Math.abs(p[1]) > 85)
      return { error: '請選擇有效位置' }
    if (i && distance(vertices[i - 1], p) < 10) return { error: '兩點距離太近，請復原後重選' }
  }
  if (distance(vertices[0], vertices.at(-1)) < 50) return { error: '兩站距離至少 50 公尺' }
  const path = smooth(vertices)
  const metres = path.slice(1).reduce((n, p, i) => n + distance(path[i], p), 0)
  const price = Math.ceil(metres * (type === '地面' ? 100 : 200))
  return { path, metres, price, error: w.flags.funds && w.balance < price ? '營運資金不足' : '' }
}
export function buildTrack(w, draft) {
  const { path, price, error } = previewTrack(w, draft)
  if (error) return false
  const { from, to, name, type } = draft
  const net = w.net
  let id = to
  if (!id) {
    let i = Object.keys(net.stops).length
    while (net.stops['X' + i]) i++
    id = 'X' + i
    net.stops[id] = { name: name.trim(), p: path.at(-1) }
  }
  const edge = from + '-' + id
  net.edges[edge] = path
  ;(net.structures ??= {})[edge] = type
  net.lines[type + ' · ' + edge] = [from, id]
  w.balance -= price
  w.cost += price
  w.log.unshift(
    '新建' +
      type +
      ' · ' +
      net.stops[from].name +
      ' → ' +
      net.stops[id].name +
      ' · ' +
      price.toLocaleString(),
  )
  w.log.length = Math.min(25, w.log.length)
  return id
}

// Only use designer-defined curves here. Generalized map vertices on imported
// lines can form sharp angles unrelated to physical railway speed limits.
const restrictions = new WeakMap()
export function curveLimit(path, position, limit, core) {
  if (!path.custom) return limit
  let profile = restrictions.get(path)
  if (!profile) {
    profile = []
    const points = path.points
    for (let i = 1; i < points.length - 1; i++) {
      if (!path.customVertices.has(points[i])) continue
      const a = points[i - 1],
        b = points[i],
        c = points[i + 1]
      const l = distance(a, b),
        r = distance(b, c),
        chord = distance(a, c)
      const cos = Math.max(-1, Math.min(1, (l * l + r * r - chord * chord) / (2 * l * r)))
      const radius = chord / (2 * Math.sqrt(1 - cos * cos))
      if (!Number.isFinite(radius) || radius > 6000) continue
      const speed = Math.max(40, Math.floor(10 * Math.sqrt(1.2 * radius)))
      profile.push({ at: path.arc[i], speed })
    }
    restrictions.set(path, profile)
  }
  let cap = limit
  for (const { at, speed } of profile) {
    const d = at - position
    if (d < -30 || speed >= cap) continue
    if (d > core.braking(limit, 8) + limit / 10) break
    // 0.8 m/s² service braking, one additional second for the controller.
    const available = Math.max(0, d - limit / 10)
    cap = Math.min(cap, Math.floor(Math.sqrt(speed * speed + 160 * available)))
  }
  return cap
}
