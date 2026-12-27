import { trainLabel } from './train-identity.js'
import { inRegion } from './japan.js'

// Demand is synthetic. Both companies draw from the same directed track
// queues. No passenger or financial state leaves the sandbox.
export function market(w) {
  return (w.market ??= {
    queues: {},
    routes: {},
    minute: null,
    company: {
      balance: 10000000,
      count: 0,
      income: 0,
      cost: 0,
      fare: 50,
      frequency: 600,
      departures: 0,
      history: [],
      status: '等待首次排班',
    },
  })
}
export const account = (w, t) => (t.operator === 'AI' ? market(w).company : w)
const local = (w, id) => inRegion(id, w.jp, w.tokyo)
function corridors(w) {
  return Object.entries(w.net.lines).filter(([, ids]) => ids.length >= 2 && ids.every((s) => local(w, s)))
}
export function refreshDemand(w, core) {
  const m = market(w),
    minute = Math.floor(w.now / 60)
  if (m.minute === minute) return
  const steps = m.minute == null ? 6 : Math.min(30, minute - m.minute)
  m.minute = minute
  const edges = new Map()
  for (const key of Object.keys(w.net.edges)) {
    const [a, b] = key.split('-')
    if (!local(w, a) || !local(w, b)) continue
    for (const [s, d] of [
      [a, b],
      [b, a],
    ]) {
      if (!edges.has(s)) edges.set(s, new Set())
      edges.get(s).add(d)
    }
  }
  for (const [s, links] of edges)
    for (const d of links) {
      const k = s + '-' + d
      let q = m.queues[k] || 0
      if (!w.flags.demand || w.closed.includes(s) || w.closed.includes(d)) q = 0
      else
        for (let i = steps - 1; i >= 0; i--) {
          const peak = +[7, 8, 9, 17, 18, 19].includes(Math.floor((minute - i) / 60) % 24)
          q = core.queue(q, Math.min(12, links.size), peak)
        }
      m.queues[k] = q
    }
}
export function expense(core, cars, metres, wear = 0) {
  return (
    300 +
    cars * 55 +
    core.cost(Math.min(30, cars), Math.min(5000000, Math.round(metres)), Math.floor(wear)) * 18
  )
}
export function boardPassengers(w, t, c, path, core) {
  const m = market(w),
    owner = account(w, t)
  const key = path.sections[0]
  const q = key && w.flags.demand ? m.queues[key] || 0 : 0
  const late = Math.min(86400, Math.max(0, w.now - t.calls[c.i][2]))
  const n = Math.min(t.cars * 120, core.demand(q, owner.fare, late, 0))
  if (q) m.queues[key] -= n
  c.people = n
  c.sales = n * owner.fare
  c.boarded = true
  owner.count += n
  owner.income += c.sales
  owner.balance += c.sales
}
export function settle(w, t, c, path, core) {
  const owner = account(w, t),
    cost = expense(core, t.cars, path.len, c.wear)
  owner.cost += cost
  owner.balance -= cost
  // Copied live runs already in transit have no observed departure here.
  if (c.boarded && t.operator === 'AI') {
    const company = owner
    const key = t.marketKey || t.id
    const stats = (market(w).routes[key] ??= { n: 0, load: 0, delay: 0, income: 0, cost: 0, people: 0 })
    const load = Math.round((100 * c.people) / (120 * t.cars))
    const delay = Math.min(14400, Math.max(0, w.now - t.calls[c.i][1]))
    const update = (prev, x) => (stats.n ? core.learn(prev, x, Math.min(8, stats.n)) : x)
    stats.load = update(stats.load, load)
    stats.delay = update(stats.delay, delay)
    stats.n++
    stats.income += c.sales
    stats.cost += cost
    stats.people += c.people
    company.load = company.load == null ? load : core.learn(company.load, load, 4)
    company.frequency = core.frequency(company.load, +(stats.cost > stats.income))
    if (w.flags.rival && company.lastDispatch != null)
      w.nextAI = Math.max(w.now + 1, company.lastDispatch + company.frequency)
  }
  const riders = c.people
  c.people = 0
  c.sales = 0
  c.boarded = false
  return riders
}
export function dispatchCompany(w, route, core, addTrip) {
  const m = market(w),
    co = m.company
  w.nextAI = w.now + 60
  if (!w.flags.demand) {
    co.status = '乘客需求已關閉'
    return
  }
  const active = w.trips.filter((t) => t.operator === 'AI' && !w.cars[t.id]?.done)
  if (active.length >= 6) {
    co.status = '6 組列車皆在營運'
    return
  }
  const busy = new Set()
  for (const t of active) {
    for (let i = w.cars[t.id]?.i || 0; i < t.calls.length - 1; i++)
      busy.add(t.calls[i][0] + '-' + t.calls[i + 1][0])
  }
  let best
  const fare = Math.max(25, Math.min(90, Math.round(35 + 0.25 * w.fare + (co.load ?? 50) * 0.12)))
  for (const [line, stations] of corridors(w))
    for (const ids of [stations, stations.slice().reverse()]) {
      // Compare overlapping local services up to five sections long.
      const size = Math.min(ids.length, 6)
      for (let i = 0; i <= ids.length - size; i++) {
        const stops = ids.slice(i, i + size)
        if (stops.some((s) => w.closed.includes(s) || w.red.includes(s))) continue
        const key = stops.join('-')
        const stats = m.routes[key]
        let value = 0,
          totalCost = 0,
          riders = 0,
          seconds = 0,
          valid = true
        const cars = (stats?.load ?? 50) > 80 ? 6 : 3
        for (let j = 1; j < size; j++) {
          const a = stops[j - 1],
            b = stops[j],
            k = a + '-' + b
          if (busy.has(k) || m.queues[k] == null) {
            valid = false
            break
          }
          const path = route(a, b, false, line)
          const board = Math.min(120 * cars, core.demand(m.queues[k], fare, stats?.delay || 0, 0))
          const cost = expense(core, cars, path.len)
          const time = Math.ceil(path.len / 22) + 55
          seconds += time
          totalCost += cost
          riders += board
        }
        if (!valid || co.balance < totalCost) continue
        value = core.yieldRate(
          riders,
          fare,
          Math.min(10000000, totalCost),
          Math.min(500000, seconds),
          stats?.delay || 0,
        )
        if (stats?.n) {
          const learned = (stats.income - stats.cost) / stats.n
          value = 0.75 * value + (0.25 * learned * 60 * (size - 1)) / seconds
        }
        if (value > 0 && (!best || value > best.value)) best = { stops, line, key, value, cars, riders }
      }
    }
  if (!best) {
    co.status = co.balance <= 0 ? '資金不足' : '等待有需求且可通行的路段'
    return
  }
  const t = addTrip(w, best.stops, w.now, route, 'AI', best.line)
  if (!t) return
  t.marketKey = best.key
  t.cars = best.cars
  co.fare = fare
  co.lastDispatch = w.now
  co.departures++
  co.status = '營運中'
  w.nextAI = w.now + co.frequency
  const run = {
    at: w.now,
    id: t.id,
    line: t.line,
    from: best.stops[0],
    to: best.stops.at(-1),
    cars: t.cars,
    expected: best.riders,
    key: best.key,
  }
  co.history.unshift(run)
  co.history.length = Math.min(8, co.history.length)
  w.log.unshift(trainLabel(t) + ' 加開 ' + w.net.stops[run.from].name + ' → ' + w.net.stops[run.to].name)
  w.log.length = Math.min(25, w.log.length)
}
