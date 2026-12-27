import { consistLength } from './fleet.js'
import { trainPath } from './tracks.js'
import { switchedPath, turnoutLocks, turnoutLimit, releaseTurnout } from './turnout.js'
import { trainLabel } from './train-identity.js'
import { maxSpeed } from './toei.js'
import { buildTrack, curveLimit } from './construction.js'
import { refreshDemand, dispatchCompany, boardPassengers, settle } from './operator.js'
import { clamp, locate, pose } from './engine.js'
import { fresh, observe } from './model.js'
import { newExperiment, forecastMinute, observeMinute, scoreStop } from './sandbox-minutes.js'
export const rules = {
  physics: '列車物理',
  signals: '號誌限制',
  demand: '乘客需求',
  ai: '自動調度',
  rival: 'AI 公司',
  weather: '雨天減速',
  events: '隨機事件',
  funds: '有限資金',
  wear: '維修與老化',
  build: '自由建設',
}
export const presets = {
  自由創造: 'physics signals ai demand build',
  真實模擬: 'physics signals demand ai events wear',
  鐵路經營: 'physics signals demand ai rival events funds wear build',
  駕駛體驗: 'physics signals demand ai',
  調度中心: 'physics signals demand events',
  'AI 實驗室': 'physics signals demand ai rival events build',
}
export function world(name, net, trips, now, jp, preset, model = fresh()) {
  const w = {
    name,
    net: structuredClone(net),
    trips: structuredClone(trips),
    now: Math.floor(now),
    jp,
    preset,
    flags: {},
    balance: 10000000,
    income: 0,
    cost: 0,
    count: 0,
    fare: 50,
    closed: [],
    red: [],
    cars: {},
    goal: 0,
    model: structuredClone(model),
    experiment: newExperiment(),
    log: [],
    nextAI: now + 10,
    stats: {},
  }
  w.model.last = {}
  for (const key in rules) w.flags[key] = presets[preset].split(' ').includes(key)
  return w
}
export function addTrip(w, ids, start, route, operator = '自營', line) {
  if (ids.length < 2 || ids.some((s, i) => !w.net.stops[s] || ids[i - 1] === s)) return
  const prefix = operator === '自營' ? 'S' : 'A'
  w.sequence ??= w.trips.length
  let id
  do {
    id = prefix + ++w.sequence
  } while (w.trips.some((t) => t.id === id))
  let clock = Math.floor(start)
  const calls = ids.map((s, i) => {
    if (i) clock += Math.ceil(route(ids[i - 1], s, false, line).len / 22) + 55
    return [s, clock, clock + 25]
  })
  const t = { calls, id, kind: '沙盒', operator, line, cars: 6, delay: 0 }
  w.trips.push(t)
  return t
}
export function addTrack(w, from, p, name, type) {
  return buildTrack(w, { from, name, type, points: [p] })
}
export function positions(w, route, core, fraction = 0, simulation = false) {
  const list = []
  for (const t of w.trips) {
    let c = w.cars[t.id]
    if (!c) {
      const v = locate(t, w.now, route, core)
      if (!v) continue
      c = w.cars[t.id] = {
        i: v.i,
        d: v.d,
        speed: Math.round(v.speed * 10),
        people: 0,
        wait: 0,
        wear: 0,
        doors: false,
        hold: 0,
        manual: false,
        power: 0,
        brake: 0,
        departed: w.now,
      }
    }
    if (c.done) continue
    const a = t.calls[c.i][0],
      b = t.calls[c.i + 1][0]
    const base = trainPath(t, route, c.i)
    let path = switchedPath(base, c.turnout, core)
    if (!path) {
      // A newly built shortcut may change the route of a saved train.
      // A turnout that no longer fits cannot be used on the new alignment.
      delete c.turnout
      path = base
      c.d = Math.min(c.d, path.len)
      c.speed = 0
      c.hold = w.now + 25
      w.log.unshift(trainLabel(t) + ' 路線變更，換軌取消並暫停 25 秒')
      w.log.length = Math.min(w.log.length, 25)
    }
    if (simulation) {
      list.push({ t, a, b, d: c.d, path })
      continue
    }
    const v = pose(t, route, c.i, Math.min(path.len, c.d + (c.speed * fraction) / 10), c.speed / 10, path)
    if (c.clearedLoop) v.clearedSiding = switchedPath(base, c.clearedLoop, core)?.siding
    list.push(v)
  }
  return list
}
export function step(w, route, core) {
  const flags = w.flags
  const experiment = (w.experiment ??= newExperiment())
  w.now++
  refreshDemand(w, core)
  if (flags.rival && w.now >= w.nextAI) dispatchCompany(w, route, core, addTrip)
  const active = positions(w, route, core, 0, true),
    lockedByOther = turnoutLocks(active),
    occupied = new Map(),
    reserved = new Set()
  for (const v of active) if (v.d > 0) occupied.set([v.a, v.b].sort().join(), v.t.id)
  const priority = (v) => {
    const c = w.cars[v.t.id]
    return core.dispatch(
      clamp(w.now - v.t.calls[c.i][2], 0, 86400),
      c.people,
      Math.min(86400, c.wait),
      w.goal,
    )
  }
  if (flags.ai) active.sort((a, b) => priority(b) - priority(a))
  for (const v of active) {
    const { a, b, path, t } = v,
      c = w.cars[t.id],
      key = [a, b].sort().join(),
      dep = t.calls[c.i][2]
    if (flags.events && Math.random() < 0.000003) {
      c.hold = w.now + 180
      w.log.unshift(trainLabel(t) + ' 臨時檢查 3 分鐘')
    }
    const block =
      w.closed.includes(b) ||
      (v.d === 0 && lockedByOther(t, path)) ||
      (v.d === 0 && w.red.includes(a)) ||
      (flags.signals && v.d === 0 && occupied.has(key) && occupied.get(key) !== t.id)
    const stationKey = b + '-' + (path.track?.end ?? 'single')
    const stop =
      block ||
      c.doors ||
      c.hold > w.now ||
      (!c.manual && w.now < dep) ||
      (!flags.ai && !c.manual && !c.go && c.d === 0)
    const left = path.len - c.d,
      approach = flags.signals && reserved.has(stationKey)
    const braking = core.braking(clamp(c.speed, 0, 1400), 10)
    const diverging = path.track?.branches?.some(
      (x) => x >= c.d - consistLength(t, core) - 10 && x <= c.d + braking + 35,
    )
    const maximum = Math.min(speedLimit(w, t, c), diverging ? turnoutLimit : Infinity)
    const limit = flags.physics ? curveLimit(path, c.d, maximum, core) : maximum
    c.curve = limit < maximum ? limit : 0
    c.blocked = block
    c.approach = approach
    const duration = clamp(t.calls[c.i + 1][1] - dep, 1, 14400)
    const m = w.model.sections[t.kind + ':' + a + '-' + b]
    const plan = core.forecast(duration, m?.value || 0, Math.min(100, m?.n || 0), 0)
    const target = Math.min(limit, Math.ceil((path.len * 10) / Math.max(1, plan - 30)))
    const slowing = braking + c.speed / 10 >= left
    const brake =
      stop || (approach && left < 100 + braking)
        ? 15
        : Math.max(slowing ? 10 : 0, c.speed > limit ? 10 : 0, c.manual ? c.brake : 0)
    const power = brake ? 0 : c.manual ? c.power : c.speed < target ? 8 : 0
    c.command = brake ? '煞車 B' + brake : power ? '動力 P' + power : '惰行'
    c.speed = flags.physics
      ? core.drive(clamp(c.speed, 0, 1400), power, brake, clamp(c.speed - 15, limit, 1400))
      : brake
        ? 0
        : c.manual
          ? Math.round((limit * c.power) / 10)
          : target
    if (!c.speed && !stop && !approach && !c.manual) c.speed = 10
    if (!c.speed) {
      c.wait++
      continue
    }
    if (!c.d) {
      occupied.set(key, t.id)
      c.departed = w.now
      const planned = Math.max(0, Math.floor(t.calls[c.i + 1][1] / 60) - Math.floor(dep / 60))
      c.frozen = forecastMinute(
        experiment,
        {
          key: [t.kind, a, b, Math.round(path.len), maximum, Number(flags.physics)].join('|'),
          minute: Math.floor(w.now / 60),
          planned,
          metres: Math.max(1, Math.round(path.len)),
          limit: maximum,
          physics: flags.physics,
        },
        c.previousStop,
        core,
      )
      boardPassengers(w, t, c, path, core)
    }
    if (left < 100 + braking) reserved.add(stationKey)
    c.d += c.speed / 10
    if (c.turnout && c.d >= path.clear) {
      releaseTurnout(w, c, t, path)
      continue
    }
    if (c.d < path.len - 1) continue
    delete c.clearedLoop
    delete c.switchedAt
    c.i++
    c.speed = 0
    c.d = 0
    c.go = false
    c.hold = w.now + 25
    if (c.frozen) {
      c.previousStop = observeMinute(experiment, c.frozen, Math.floor(w.now / 60), core)
      scoreStop(experiment, c.frozen, w.now, t.id, b, core, c.departed)
      delete c.frozen
    } else {
      experiment.unmatched++
    }
    c.wait = 0
    const ride = Math.round(path.len)
    if (flags.wear) c.wear = Math.min(100, c.wear + ride / 25000)
    const board = settle(w, t, c, path, core)
    t.delay = Math.round((w.now - t.calls[c.i][1]) / 60)
    observe(w.model, [{ id: t.id, kind: t.kind, station: b }], w.now * 1000, core)
    if (c.i === t.calls.length - 1) c.done = true
    w.log.unshift(trainLabel(t) + ' 抵達 ' + w.net.stops[b].name + ' · ' + board + ' 人')
    w.log.length = Math.min(25, w.log.length)
  }
}

export function speedLimit(w, t, c) {
  const flags = w.flags
  let limit = t.hsr
    ? flags.weather
      ? 680
      : 833
    : t.metro
      ? flags.weather
        ? 180
        : 220
      : flags.weather
        ? 240
        : 340
  if (t.toei) limit = Math.round(maxSpeed(t) * (flags.weather ? 0.8 : 1))
  if (flags.wear && c.wear >= 100) limit = Math.min(limit, 130)
  return c.turnout ? Math.min(limit, turnoutLimit) : limit
}
export function timetable(w, ids, start, route, repeat, minutes, cars) {
  if (![start, repeat, minutes, cars].every(Number.isFinite) || ids.length < 2) return []
  const count = clamp(Math.floor(repeat), 1, 48)
  const interval = clamp(Math.round(minutes), 1, 180) * 60
  if (ids.some((s, i) => !w.net.stops[s] || (i && !route(ids[i - 1], s).sections.length))) return []
  const runs = []
  for (let i = 0; i < count; i++) {
    const t = addTrip(w, ids, start + i * interval, route)
    t.cars = clamp(Math.round(cars), 1, 12)
    runs.push(t)
  }
  return runs
}
