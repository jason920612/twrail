import { distance, point } from './engine.js'
import { consistLength } from './fleet.js'
import { trainLabel } from './train-identity.js'

// Fictional passing loop for sandbox use only. Distances in metres and
// speed limits in tenths of a metre per second, as used by the controller.
export const turnoutLimit = 125
const ramp = 100
const derived = new WeakMap()
const blockKey = (key) => key.split('-').sort().join('-')
const physical = (path) => path.sections.map(blockKey)

function build(base, plan, core) {
  const { start, side, tail } = plan
  const straight = Math.ceil(tail) + 40
  const end = start + 2 * ramp + straight
  const points = [],
    arc = [],
    siding = []
  function append(p) {
    const last = points.at(-1)
    const d = last ? distance(last, p) : 0
    if (last && d < 0.0001) return
    arc.push((arc.at(-1) ?? 0) + d)
    points.push(p)
  }
  let i = 0
  while (i < base.arc.length && base.arc[i] < start) append(base.points[i++])
  // Keep the exact source geometry outside the turnouts. Inside the loop
  // use a metre-based local normal so right/left is relative to travel.
  const samples = new Set([start, start + ramp, end - ramp, end])
  while (i < base.arc.length && base.arc[i] <= end) samples.add(base.arc[i++])
  for (let x = start; x < end; x += 4) samples.add(x)
  const marks = []
  for (const x of [...samples].sort((a, b) => a - b)) {
    const p = point(base, x)
    const a = point(base, x - 10),
      b = point(base, x + 10)
    const scale = Math.cos((p[1] * Math.PI) / 180)
    const dx = (b[0] - a[0]) * scale,
      dy = b[1] - a[1],
      norm = Math.hypot(dx, dy)
    // Avoid offsetting a switchback or a degenerate segment.
    if (norm * 111320 < 18.8) return null
    const phase = Math.round(Math.min(1, (x - start) / ramp, (end - x) / ramp) * 1000)
    const shift = (side * core.turnoutShift(phase)) / 1000
    const q = [p[0] + (dy * shift) / (norm * scale * 111320), p[1] - (dx * shift) / (norm * 111320)]
    append(q)
    siding.push(q)
    if (x === start || x === start + ramp || x === end - ramp || x === end) marks.push(arc.at(-1))
  }
  while (i < base.points.length) append(base.points[i++])
  const [entry, inside, exit, merge] = marks
  if (exit - inside < tail || arc.at(-1) - merge < tail + 100) return null
  return {
    ...base,
    baseLength: base.len,
    points,
    arc,
    len: arc.at(-1),
    siding,
    entry,
    inside,
    exit,
    merge,
    clear: merge + tail + 4,
  }
}

export function switchedPath(base, plan, core) {
  if (!plan) return base
  const cached = derived.get(plan)
  if (cached?.base === base) return cached.path
  const path = build(base, plan, core)
  if (path) derived.set(plan, { base, path })
  return path
}

export function prepareTurnout(t, base, d, speed, side, core) {
  if (!base.sections.length || ![-1, 1].includes(side)) return
  const tail = consistLength(t, core)
  speed = Math.min(1400, Math.max(0, Math.round(speed)))
  const braking = Math.max(0, core.braking(speed, 10) - core.braking(turnoutLimit, 10))
  const minimum = d + braking + speed / 10 + 50
  const latest = base.len - 2 * ramp - 2 * Math.ceil(tail) - 150
  for (let start = minimum; start <= latest; start += 60) {
    const plan = { side, start, tail, blocks: physical(base) }
    const path = switchedPath(base, plan, core)
    if (path) return { plan, path }
  }
}

export function turnoutState(path, d, plan) {
  if (!plan || !path?.siding) return
  const left = d < path.entry ? path.entry - d : path.clear - d
  const text =
    d < path.entry
      ? '接近道岔'
      : d < path.inside
        ? '駛入副線'
        : d < path.exit
          ? '副線行駛'
          : d < path.merge
            ? '切回主線'
            : d < path.clear
              ? '等待車尾通過'
              : '全車回到主線'
  return {
    text,
    left: Math.max(0, Math.ceil(left - 0.001)),
    canCancel: d + 18 < path.entry,
    clear: d >= path.clear,
  }
}

export function switchTrack(w, t, route, core, side) {
  const c = w.cars[t.id]
  if (!c || c.done) return '列車尚未運行'
  const a = t.calls[c.i][0],
    b = t.calls[c.i + 1][0]
  const base = route(a, b, t.coast, t.line)
  if (c.turnout) {
    const active = turnoutState(switchedPath(base, c.turnout, core), c.d, c.turnout)
    if (active && !active.canCancel) return '進路已鎖定，請等車尾離開道岔'
    if (side === 0) {
      delete c.turnout
      log(w, t, '取消換軌')
      return
    }
  }
  if (!side) return '沒有待執行的換軌'
  if (w.closed.includes(b)) return '前方車站已封閉'
  const proposed = prepareTurnout(t, base, c.d, c.speed, side, core)
  if (!proposed) return '前方沒有足夠的換軌與煞車距離，請於下一區間再試'
  const blocks = new Set(proposed.plan.blocks)
  for (const other of w.trips) {
    const car = w.cars[other.id]
    if (!car || car.done || other.id === t.id || (!car.d && !car.turnout)) continue
    const path = route(other.calls[car.i][0], other.calls[car.i + 1][0], other.coast, other.line)
    if (physical(path).some((k) => blocks.has(k))) return trainLabel(other) + ' 正在占用這段軌道'
  }
  delete c.clearedLoop
  delete c.switchedAt
  c.turnout = proposed.plan
  log(w, t, '預約' + (side === 1 ? '右' : '左') + '側副線')
}

function log(w, t, msg) {
  w.log.unshift(trainLabel(t) + ' · ' + msg)
  w.log.length = Math.min(w.log.length, 25)
}

export function turnoutLocks(active) {
  const locks = new Map()
  for (const { t, path, d } of active) {
    if (path.siding && d < path.clear) for (const k of physical(path)) locks.set(k, t.id)
  }
  return (t, path) =>
    locks.size > 0 &&
    path.sections.some((k) => {
      const owner = locks.get(blockKey(k))
      return owner && owner !== t.id
    })
}

export function releaseTurnout(w, c, t, path) {
  if (!c.turnout || c.d < path.clear) return
  // The rear has cleared the frog, so the whole consist is back on
  // the unchanged centreline. Restore base chainage without a jump.
  c.d -= path.len - path.baseLength
  c.clearedLoop = c.turnout
  delete c.turnout
  c.switchedAt = w.now
  log(w, t, '車尾已離開道岔，解除進路鎖定')
}
