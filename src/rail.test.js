import { freezeCohort } from './tra-sync.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assess, record, allowed } from './risk.js'
import { fresh, observe, predictNext } from './model.js'
import { geometry, plans, locate, propagate } from './engine.js'
import { world, step, positions, addTrip, addTrack } from './sandbox.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const net = JSON.parse(readFileSync('public/network.json'))
const route = geometry(net)
test('Risk is continuous across sparse age bands, pools reversals and never falls as data ages', () => {
  const state = {
    at: 1000000,
    rapid: 0.4,
    bins: {
      'interval15-10-volatile': { miss: 30, n: 100 },
      'interval15-20-volatile': { miss: 25, n: 100 },
      'interval15-40-volatile': { miss: 48, n: 100 },
    },
  }
  const at = (minutes) => assess(state, state.at + minutes * 60000, fresh(), core)
  assert.equal(at(0).risk, 0)
  assert.equal(at(4).due, false)
  for (let minute = 1; minute <= 120; minute++) assert.ok(at(minute).risk >= at(minute - 1).risk)
  for (const boundary of [5, 10, 20, 40, 80])
    assert.ok(Math.abs(at(boundary).risk - at(boundary - 0.001).risk) < 0.001)
  assert.ok(at(90).due)
})
import { timingBuffer, connection } from './planner.js'
import { terminalRuntime, learnTerminal } from './interval-runtime.js'
test('Terminal reports omit through-station dwell and share only past minute evidence', () => {
  const terminal = metroTiming(route, 'MR28', 'MR27')
  assert.equal(terminal.dwell, 0)
  assert.equal(terminal.total, 175)
  assert.equal(metroTiming(route, 'MR27', 'MR28').dwell, 27)
  const dep = { center: 610, sigma: 7 },
    state = {}
  const first = terminalRuntime(state, 'A', 175, dep)
  const start = terminalRuntime(state, 'B', 168, dep)
  for (let i = 0; i < 6; i++) learnTerminal(state, 'A', 175, dep, 12)
  assert.ok(terminalRuntime(state, 'B', 168, dep).center < start.center)
  assert.equal(Math.round(first.center), 785)
  const when = Date.parse('2026-12-27T14:00:00+08:00')
  const metro = blankMetro()
  ingestMetro(
    metro,
    [{ Station: '淡水站', Destination: '象山站', UpdateTime: '20261227140000' }],
    when,
    net,
    route,
    core,
  )
  const [trip] = metroTrips(metro, when, route, core)
  assert.equal(trip.calls[0][2], trip.calls[0][1])
  assert.equal(trip.margins[1], 60)
  assert.ok(trip.margins[2] > trip.margins[1])
})
test('Robust routing retains a later, more precise feeder and applies both timing buffers', () => {
  const path = () => ({ len: 1000 })
  const feeder = (id, arrival, late) => ({
    id,
    kind: '區間',
    calls: [
      ['A', 10, 20],
      ['B', arrival, arrival],
    ],
    bounds: [
      [10, 10],
      [arrival - 10, arrival + late],
    ],
  })
  const fast = feeder('F', 100, 150),
    safe = feeder('S', 110, 20)
  const onward = {
    id: 'T',
    kind: '區間',
    calls: [
      ['B', 250, 270],
      ['C', 500, 500],
    ],
    bounds: [
      [230, 290],
      [450, 530],
    ],
  }
  const later = {
    ...onward,
    id: 'L',
    calls: [
      ['B', 500, 510],
      ['C', 700, 700],
    ],
    margins: [20, 60],
    bounds: null,
  }
  const search = (trains, robust) => plans(trains, 'A', 'C', 0, path, core, 120, robust)[0]
  assert.equal(search([fast, safe, onward], false).legs[0].id, 'F')
  const best = search([fast, safe, onward], true)
  assert.equal(best.legs[0].id, 'S')
  assert.equal(best.deficit, 0)
  assert.deepEqual(best.legs[1].connection, { slack: 40, reserve: 40, margin: 0 })
  assert.equal(search([fast, onward], true).deficit, 120)
  assert.equal(search([fast, onward, later], true).legs[1].id, 'L')
  assert.equal(timingBuffer(onward, 0, true), 20)
  assert.equal(timingBuffer(later, 1), 60)
  assert.equal(timingBuffer({ calls: [] }, 0), 90)
  assert.equal(connection(core, -1, 120, 10, 20).margin, -151)
})
test('Replanning after a missed connection charges the walk exactly once across platforms', () => {
  const path = () => ({ len: 1000 })
  path.transfers = new Map([
    ['D', ['B']],
    ['B', ['D']],
  ])
  const train = {
    id: 'T',
    kind: '區間',
    calls: [
      ['D', 220, 240],
      ['C', 500, 500],
    ],
    margins: [20, 60],
  }
  const search = (now) => plans([train], 'B', 'C', now, path, core, 120, true, true)
  assert.equal(search(100)[0].deficit, 0)
  assert.equal(search(110)[0].deficit, 10)
  assert.equal(search(121).length, 0)
})
test('TDX only for elevated drift, active services and remaining budget', () => {
  const at = 100000000,
    model = fresh(),
    state = { at, delays: { 1: 0, 2: 4 } }
  const low = assess(state, at + 600000, model, core)
  const high = assess({ ...state, rapid: 0.9 }, at + 900000, model, core)
  assert.equal(low.due, false)
  assert.equal(high.due, true)
  const sample = { ...high, active: 10, used: 1 }
  assert.equal(allowed(sample, {}, at), true)
  assert.equal(allowed({ ...sample, active: 0 }, {}, at), false)
  assert.equal(allowed({ ...sample, used: 48 }, {}, at), false)
  assert.equal(allowed(sample, { next: at + 1 }, at), false)
  const updated = record(
    state,
    {
      at: at + 900000,
      rows: [
        { id: 1, delay: 5 },
        { id: 2, delay: 3 },
      ],
    },
    high,
  )
  assert.equal(updated.rapid, 0.5)
  assert.equal(updated.bins[high.key].n, 2)
  assert.equal(record(updated, { at, rows: [{ id: 1, delay: 0 }] }, high), updated)
})
test('online update waits for a distinct observation before replacing the model', () => {
  const model = fresh()
  for (const [i, t] of [100, 160, 180].entries()) {
    const row = { id: String(i), kind: '普通' }
    observe(model, [{ ...row, station: 'a' }], 1000, core)
    observe(model, [{ ...row, station: 'b' }], 1000 + t * 1000, core)
    if (i < 2) assert.equal(model.version, 1)
  }
  assert.equal(model.version, 2)
  assert.equal(model.tests, 2)
})
test('station paths, bounded position and timed transfer', () => {
  const a = {
    id: '1',
    kind: '區間',
    calls: [
      ['1000', 0, 5],
      ['1010', 200, 230],
    ],
  }
  const b = {
    id: '2',
    kind: '區間',
    calls: [
      ['1010', 300, 400],
      ['1020', 600, 625],
    ],
  }
  assert.ok(route('1000', '1010').points.length > 3)
  assert.ok(route('0402', '0416').points.length > 3)
  assert.equal(plans([a, b], '1000', '1020', 0, route, core, 300).length, 0)
  assert.equal(plans([a, b], '1000', '1020', 0, route, core, 120)[0].legs.length, 2)
  const v = locate(a, 103, route, core)
  assert.ok(Math.abs(v.d / v.path.len - 0.5) < 0.02)
  assert.throws(() => core.progress(2, 0))
})
test('sandbox keeps its own track, budget, signals and observations', () => {
  const model = fresh(),
    w = world('test', net, [], 0, false, '自由創造', model)
  const id = addTrack(w, '1000', [121.519, 25.05], '試驗站', '地面')
  assert.ok(!net.stops[id])
  const r = geometry(w.net),
    t = addTrip(w, ['1000', id], 0, r)
  w.red.push('1000')
  for (let i = 0; i < 50; i++) step(w, r, core)
  assert.equal(positions(w, r, core)[0].d, 0)
  w.red = []
  for (let i = 0; i < 200; i++) step(w, r, core)
  assert.equal(w.cars[t.id].done, true)
  assert.ok(w.count > 0)
  assert.deepEqual(model, fresh())
})

test('a reported train takes precedence over predicted headway delays', () => {
  const original = [
    {
      id: 'A',
      calls: [
        ['x', 10, 20],
        ['y', 100, 115],
      ],
    },
    {
      id: 'B',
      calls: [
        ['x', 130, 140],
        ['y', 220, 235],
      ],
    },
  ]
  const trains = structuredClone(original)
  trains[0].calls[1] = ['y', 240, 255]
  const live = structuredClone(trains)
  live[1].observed = 'x'
  assert.equal(propagate(trains, original, core)[1].calls[1][1], 315)
  assert.equal(propagate(live, original, core)[1].calls[1][1], 220)
})

test('route observation probabilities are directional and require three independent transitions', () => {
  const m = fresh(),
    train = { kind: '快速', line: 'JR 京都線', dir: 1 }
  for (let i = 0; i < 3; i++) {
    assert.equal(predictNext(m, train, '0401', ['0402']), null)
    observe(m, [{ ...train, id: String(i), station: '0401' }], 1000, core)
    observe(m, [{ ...train, id: String(i), station: '0402' }], 185000, core)
  }
  assert.deepEqual(predictNext(m, train, '0401', ['0402']), { station: '0402', confidence: 100, n: 3 })
  assert.equal(predictNext(m, { ...train, dir: -1 }, '0401', ['0402']), null)
})

import { newAudit, lockPredictions, evaluate, summary, applyBias } from './precision.js'
test('locked forecasts use only independent arrivals, with an inclusive 15 second boundary', () => {
  const audit = newAudit()
  const day = '20261227',
    station = '1000',
    midnight = 1700000000000
  const trips = ['a', 'b', 'c', 'd'].map((id) => ({
    id,
    kind: '區間',
    calls: [
      ['0990', 0, 0],
      [station, 200, 225],
    ],
  }))
  lockPredictions(audit, trips, midnight + 10000, midnight, day)
  trips[0].calls[1][1] = 215
  lockPredictions(audit, trips, midnight + 20000, midnight, day)
  const event = (train, delta) => ({
    type: 'arrival',
    source: 'independent-test-fixture',
    train,
    day,
    station,
    precisionMs: 1000,
    actualMs: midnight + 200000 + delta,
  })
  const now = midnight + 300000
  const events = [
    event('a', 15000),
    event('a', 15000),
    event('b', -15001),
    { ...event('c', 0), precisionMs: 60000 },
    { ...event('d', 0), type: 'feedUpdate' },
  ]
  evaluate(audit, events, now, core)
  evaluate(audit, events, now, core)
  assert.deepEqual(summary(audit, now), {
    n: 2,
    hits: 1,
    p95: 15001,
    mae:15001,
    max: 15001,
    overdue: 2,
    pending: 0,
    recentMiss: 0.5,
  })
  assert.equal(audit.history[0].expected, midnight + 200000)
  assert.equal(summary(newAudit(), now).p95, null)
})
test('validated station corrections preserve arrival order and overrun risk raises calibration priority', () => {
  const trips = [
    {
      kind: '區間',
      calls: [
        ['0990', 100, 120],
        ['1000', 160, 170],
        ['1010', 180, 195],
      ],
    },
  ]
  applyBias(trips, { '區間|1000': { n: 4, value: 80 } })
  assert.equal(trips[0].calls[1][2], 179)
  const state = { at: 1000000 }
  assert.equal(assess(state, 1600000, fresh(), core).due, false)
  assert.equal(assess(state, 1600000, fresh(), core, { n: 8, recentMiss: 1 }).due, true)
})

import { condition, blankFilter, updateFilter, distinctReports, gap, strategy } from './quantized.js'
import { reportPoint, advance, inferCalls } from './quantized.js'
import { trafficAhead, trafficDelay, trafficSample, useTraffic } from './tra-traffic.js'
const expressTest = {
  id: 'E',
  kind: '自強',
  calls: [
    ['A', 28710, 28800],
    ['D', 29400, 29430],
    ['E', 29580, 29580],
  ],
}
const testTrack = (a, b) => {
  const names = 'ABCDE',
    start = names.indexOf(a),
    end = names.indexOf(b)
  const sections = []
  for (let i = start; i !== end; i += Math.sign(end - start))
    sections.push(names[i] + '-' + names[i + Math.sign(end - start)])
  return { sections, len: 1000 * sections.length }
}
test('TRA through reports advance in order without creating a passenger stop or double counting dwell', () => {
  const t = expressTest,
    f = blankFilter()
  const feed = (station, at, delay = 0) =>
    updateFilter(f, [t], { at: at * 1000, rows: [{ id: t.id, station, delay }] }, core, testTrack)
  const b = reportPoint(t, 'B', testTrack, core)
  const c = reportPoint(t, 'C', testTrack, core)
  assert.ok(b.offset > 200 && b.offset < 230 && c.offset > b.offset)
  assert.equal(reportPoint(t, 'X', testTrack, core), null)
  feed('B', b.offset)
  assert.equal(f.latest.passing, 1)
  feed('C', c.offset)
  assert.equal(f.latest.n, 1)
  assert.equal(f.trains.E.station, 'C')
  feed('B', c.offset + 30)
  assert.equal(f.latest.accepted, 0)
  const state = { ...f.trains.E, center: 120, method: 'filter' }
  const projected = advance(t, state, 1, new Map(), core)
  assert.equal(projected.center, 120)
  const { calls } = inferCalls(t, state, new Map(), core, f.at)
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['A', 'D', 'E'],
  )
  assert.equal(calls[1][1], 29520)
  assert.equal(plans([{ ...t, calls }], 'A', 'B', 0, testTrack, core).length, 0)
})
test('Matched changes alone score the TDX gate and the no-sync comparison is frozen before the following update', () => {
  const t = expressTest,
    f = blankFilter()
  const feed = (station, at, delay) =>
    updateFilter(f, [t], { at: at * 1000, rows: [{ id: 'E', station, delay }] }, core, testTrack)
  feed('A', 10, 0)
  feed('C', 630, 4)
  assert.equal(f.losses.sync.n, 0)
  feed('D', 850, 4)
  assert.equal(f.losses.sync.n, 1)
  assert.ok(f.losses.sync.updated < f.losses.sync.baseline)
  const state = record(
    { at: 630000, delays: { E: 4, F: 0 } },
    {
      at: 850000,
      rows: [
        { id: 'E', delay: 4 },
        { id: 'F', delay: 70 },
      ],
    },
    { age: 5, key: 'test', risk: 0.61 },
    f.latest,
  )
  assert.equal(state.bins.test.n, 1)
  assert.equal(state.bins.test.miss, f.latest.miss)
  assert.equal(state.last.risk, 0.61)
})
test('Only previous trains on the same directed track can contribute spillover', () => {
  const a = { index: 0, station: 'A', minute: 0 }
  const sample = trafficSample(expressTest, a, { station: 'D', index: 1, minute: 6 }, testTrack)
  const next = { ...expressTest, id: 'next' }
  assert.equal(trafficAhead(expressTest, a, [sample], testTrack, core), null)
  const traffic = trafficAhead(next, a, [sample], testTrack, core)
  assert.equal(trafficDelay({ ...a, traffic }, 0, 'B'), 60)
  assert.equal(trafficDelay({ ...a, traffic }, 1, 'D'), 180)
  const reversed = {
    ...next,
    calls: [
      ['D', 28800, 28800],
      ['A', 29400, 29400],
    ],
  }
  assert.equal(trafficAhead(reversed, { ...a, station: 'D' }, [sample], testTrack, core), null)
  assert.equal(core.sharedDelay(14400, 1000000, 1000000), 300)
  const score = { n: 20, raw: 500, candidate: 400, miss: 3, rawMiss: 2, better: 10, worse: 2 }
  assert.equal(useTraffic(score), false)
  assert.equal(useTraffic({ ...score, miss: 2 }), true)
})
import { blankMetro, ingestMetro, metroTrips } from './metro.js'
test('minute interval inference respects known truncation, unknown rounding, and independent evidence', () => {
  const earliest = condition(2, { center: 123, sigma: 7 }, core, 1000, false)
  const latest = condition(2, { center: 176, sigma: 7 }, core, 1000, false)
  assert.ok(earliest.center >= 120 && earliest.center < 135)
  assert.ok(latest.center > 160 && latest.center < 180)
  assert.equal(core.minuteWeight(-30, 500), 500)
  assert.equal(core.minuteWeight(30, 500), 500)
  assert.equal(core.minuteWeight(0, 500), 1000)
  assert.equal(core.minuteWeight(60, 500), 0)
  assert.equal(gap(175, 2), 0)
  assert.equal(gap(195, 2), 15)
  assert.equal(strategy({ n: 25, filtered: 100, carry: 90 }), 'carry')
  assert.equal(strategy({ n: 25, filtered: 80, carry: 90 }), 'filter')
})
test('repeated or inconsistent reports do not multiply evidence', () => {
  const a = { id: '7', station: '1000', delay: 2 }
  assert.deepEqual(distinctReports([a, a]), [a])
  assert.deepEqual(distinctReports([a, { ...a, station: '1010' }]), [])
  const filter = blankFilter()
  const trips = [
    {
      id: '7',
      kind: '區間',
      calls: [
        ['1000', 28800, 28830],
        ['1010', 29000, 29030],
      ],
    },
  ]
  updateFilter(filter, trips, { at: 120000, rows: [a, a] }, core)
  updateFilter(filter, trips, { at: 180000, rows: [a] }, core)
  assert.equal(filter.trains['7'].count, 1)
  updateFilter(filter, trips, { at: 320000, rows: [{ ...a, station: '1010' }] }, core)
  assert.equal(filter.trains['7'].count, 2)
  assert.equal(filter.losses.n, 1)
})
test('metro arrival reports remain separate from TRA, and route changes require walking', () => {
  const metro = blankMetro(),
    when = Date.parse('2026-12-27T14:00:00+08:00')
  const row = { Station: '忠孝新生站', Destination: '頂埔站', UpdateTime: '20261227140000' }
  ingestMetro(metro, [row, row], when, net, route, core)
  const tr = metroTrips(metro, when, route, core)
  assert.equal(tr.length, 1)
  const taipei = tr[0].calls.find((c) => c[0] === net.transfers['1000'])
  assert.ok(taipei)
  const onward = {
    id: '123',
    kind: '區間',
    calls: [
      ['1000', taipei[1] + 80, taipei[1] + 200],
      ['1030', taipei[1] + 400, taipei[1] + 425],
    ],
  }
  const search = (walk) => plans([...tr, onward], tr[0].calls[0][0], '1030', 50400, route, core, walk)
  assert.equal(search(300).length, 0)
  assert.equal(search(120)[0].legs[1].walkFrom, net.transfers['1000'])
  assert.equal(metroTrips(metro, when + 200000, route, core).length, 0)
})
import { normalizeHSR, standardFare, hsrLine } from './hsr.js'
test('official daily high-speed timetable normalizes overnight calls without confusing TRA IDs', () => {
  const input = [
    {
      TrainDate: '2026-12-27',
      DailyTrainInfo: { TrainNo: '1698' },
      StopTimes: [
        { StationID: '1070', DepartureTime: '22:20:00' },
        { StationID: '1000', ArrivalTime: '00:19:00', DepartureTime: '00:22:00' },
        { StationID: '0990', ArrivalTime: '00:30:00' },
      ],
    },
  ]
  const [t] = normalizeHSR(input, '20261227')
  assert.equal(t.id, 'H1698')
  assert.deepEqual(t.calls.at(-1), ['H0990', 88200, 88200])
  assert.throws(() => normalizeHSR(input, '20261226'))
  assert.equal(standardFare(net.fares, 'H1000', 'H1070'), 1490)
  assert.equal(standardFare(net.fares, 'H1040', 'H1000'), 700)
  assert.equal(hsrLine.length, 12)
  assert.ok(route('H0990', 'H1070').len > 340000 && route('H0990', 'H1070').len < 360000)
  for (let i = 1; i < hsrLine.length; i++) assert.ok(route(hsrLine[i - 1], hsrLine[i]).points.length > 5)
  assert.equal(locate(t, 80400, route, core).speed, 0)
  assert.ok(locate(t, 84500, route, core).speed <= 300 / 3.6)
  assert.equal(core.cruise(0, 150000), 0)
  assert.equal(core.cruise(500000, 150000), 500000)
  assert.equal(core.cruise(1000000, 150000), 1000000)
})
test('three-system interchange preserves the fare and walk requirements', () => {
  const rail = {
    hsr: true,
    kind: '高鐵',
    id: 'H001',
    calls: [
      ['H1000', 200, 300],
      ['H1040', 3600, 3700],
    ],
  }
  const local = {
    kind: '區間',
    id: '20',
    calls: [
      ['3340', 3800, 3900],
      ['3300', 4500, 4600],
    ],
  }
  assert.ok(route.transfers.get('H1000').includes('MBL12'))
  const a = plans([rail, local], 'MBL12', '3300', 0, route, core, 300)
  assert.equal(a[0].legs[0].walkFrom, 'MBL12')
  assert.equal(a[0].legs[0].fare, 700)
  assert.equal(a[0].legs[1].walkFrom, 'H1040')
  assert.equal(plans([rail, local], 'MBL12', '3300', 0, route, core, 301).length, 0)
})
test('emergency braking overrides automatic approach and doors inhibit traction', () => {
  const w = world('cab', net, [], 0, false, '自由創造')
  const id = addTrack(w, '1000', [121.519, 25.05], '試驗站', '地面')
  const r = geometry(w.net),
    t = addTrip(w, ['1000', id], 0, r)
  step(w, r, core)
  const c = w.cars[t.id]
  Object.assign(c, { manual: true, power: 10, doors: true })
  step(w, r, core)
  assert.equal(c.speed, 0)
  Object.assign(c, { speed: 100, brake: 15, power: 0, doors: false, d: r('1000', id).len - 40 })
  step(w, r, core)
  assert.equal(c.command, '煞車 B15')
  assert.equal(c.speed, core.drive(100, 0, 15, 300))
})
import { predictMinutes, study } from './minute-study.js'
import { receiptForecasts, receiptStudy, inferReceipt, newLag } from './receipt-study.js'
import { metroLines, metroTiming } from './metro.js'
import { forwardBatch, forwardStats } from './receipt-study.js'
test('Live minute predictions survive restart, expire and are never scored twice', () => {
  const a = { station: 'A', dest: 'D', next: 'B', at: 615 }
  const b = { station: 'B', dest: 'D', next: 'C', at: 721 }
  const state = {},
    path = () => ({ len: 1056 })
  forwardBatch(state, [a], 618, path, core)
  const restored = JSON.parse(JSON.stringify(state))
  const frozen = restored.pending[0][1][0].corrected.center
  assert.equal(forwardStats(restored).pending, 1)
  forwardBatch(restored, [b], 744, path, core)
  forwardBatch(restored, [b], 744, path, core)
  assert.equal(forwardStats(restored).n, 1)
  assert.equal(restored.history[0][1], Math.abs(721 - Math.round(frozen)))
  forwardBatch(state, [b], 1080, path, core)
  assert.equal(forwardStats(state).n, 0)
})
test('Metro timing covers both directions and keeps line-specific dwell at a shared station', () => {
  for (const line of metroLines) {
    const ids = net.lines[line]
    for (let i = 1; i < ids.length; i++) {
      assert.ok(metroTiming(route, ids[i - 1], ids[i]).travel > 0)
      assert.ok(metroTiming(route, ids[i], ids[i - 1]).travel > 0)
    }
  }
  assert.equal(metroTiming(route, 'MBL12', 'MR11').dwell, 35)
  assert.equal(metroTiming(route, 'MBL12', 'MBL13').dwell, 42)
  assert.equal(metroTiming(route, 'MBL12', 'MBL11').dwell, 42)
  const when = Date.parse('2026-12-27T14:00:00+08:00')
  const state = blankMetro()
  ingestMetro(
    state,
    [{ Station: '台北車站', Destination: '頂埔站', UpdateTime: '20261227140000' }],
    when,
    net,
    route,
    core,
  )
  const [a, b] = metroTrips(state, when, route, core)[0].calls
  assert.equal(a[2] - a[1], 42)
  assert.equal(b[1] - a[2], net.metroTimes.travel['MBL12-MBL11'])
})
test('Receipt model freezes forecasts, masks source seconds and excludes insufficient lead time', () => {
  const path = () => ({ len: 1056 })
  const a = { id: 0, station: 'A', dest: 'D', next: 'B', minute: 10, received: 618, at: 615 }
  const b = { id: 1, station: 'B', dest: 'D', next: 'C', minute: 12, received: 744, at: 721 }
  const predict = (rows) => receiptForecasts(rows, path, core).get(1)
  const p = predict([a, b])
  assert.equal(p.plain, 750)
  assert.ok(p.corrected < 740)
  assert.deepEqual(
    p,
    predict([
      { ...b, at: 730 },
      { ...a, at: 606 },
    ]),
  )
  assert.equal(p.corrected, predict([a, { ...b, minute: 13, received: 795 }]).corrected)
  assert.equal(predict([a, { ...b, received: a.received }]), undefined)
  assert.equal(receiptStudy([{ ...a, received: 700 }, b], path, core).plain.length, 0)
  const lag = newLag()
  for (let i = 0; i < 200; i++) {
    const estimate = inferReceipt(lag, 10, 618, null, core)
    assert.ok(estimate.center >= 600 && estimate.center <= 618)
  }
  assert.ok(lag[5] > lag[40])
})
test('minute-only study freezes the next prediction before conditioning and rejects ambiguous matches', () => {
  const a = { id: 0, day: 'D', minute: 10, station: 'A', dest: 'D', next: 'B' }
  const b = { ...a, id: 1, minute: 12, station: 'B', next: 'C' }
  const path = () => ({ len: 1056 })
  const run = (rows) => predictMinutes(rows, path, core)
  const x = run([a, b]).get(1)
  const y = run([a, { ...b, minute: 13 }]).get(1)
  assert.equal(x.next, 750)
  assert.equal(y.next, x.next)
  assert.equal(x.intervalNext, 750)
  assert.equal(y.intervalNext, x.intervalNext)
  assert.notEqual(x.intervalCurrent, y.intervalCurrent)
  assert.notEqual(x.current, y.current)
  assert.deepEqual(run([b, a]).get(1), x)
  assert.equal(run([a, b, { ...b, id: 2 }]).size, 0)
  assert.equal(run([a, { ...a, id: 2, minute: 11 }, b]).size, 0)
  const rows = [
    { ...a, at: 600 },
    { ...b, at: 725 },
  ]
  const z = study(rows, path, core)
  assert.equal(z.errors.next[0], 25)
  assert.equal(study([{ ...a, at: 659 }, rows[1]], path, core).errors.intervalNext[0], 25)
  assert.equal(study([{ ...a, at: 659 }, rows[1]], path, core).errors.next[0], 25)
})
import { useGrowth, growingDelay } from './quantized.js'
test('a lower mean cannot promote worsening 15-second misses, and growth saturates', () => {
  const g = {
    n: 30,
    misses: 7,
    carryMiss: 6,
    filterMiss: 7,
    wins: 19,
    losses: 10,
    trend: 800,
    carry: 1000,
    filter: 950,
  }
  assert.equal(useGrowth(g), false)
  g.misses = 6
  assert.equal(useGrowth(g), true)
  assert.equal(useGrowth({ ...g, n: 29 }), false)
  const t = {
    calls: [
      ['a', 0, 10],
      ['b', 110, 130],
      ['c', 1300, 1300],
    ],
  }
  const state = { minute: 8, index: 0, elapsed: 200, growth: 240 }
  assert.equal(growingDelay(t, state, 0, core), 480)
  assert.equal(growingDelay(t, state, 1, core), 540)
  assert.equal(growingDelay(t, state, 2, core), 780)
})
import { corridors, japanPath, combineReports, isJapan } from './japan.js'
import { newWindows, updateWindows, windowStats } from './jr-window.js'
test('JR interval scoring freezes the first forecast and only narrows the lower bound on repeats', () => {
  const state = newWindows()
  const at = Date.parse('2026-12-27T10:00:00+09:00')
  const row = { id: 'R1', dir: 1, kind: '普通', dest: '大阪' }
  const ingest = (second, station, eta = 100, dir = 1) => {
    const time = at + second * 1000
    const snap = { at: time, rows: [{ ...row, at: time, dir, station }] }
    updateWindows(
      state,
      snap,
      [
        {
          id: row.id,
          calls: [
            ['A', 35940, 35970],
            ['B', 36000 + eta, 36130],
          ],
        },
      ],
      () => ({ len: 1250 }),
      core,
      time,
    )
    return snap.rows[0].window
  }
  const frozen = ingest(0)
  assert.equal(ingest(30, null, 50).expected, frozen.expected)
  ingest(60, 'B')
  ingest(60, 'B')
  assert.equal(windowStats(state).n, 1)
  assert.equal(windowStats(state).error, 40)
  assert.equal(windowStats(state).width, 30)
  assert.equal(windowStats(state).miss, 1)
  const h = {
    ...state,
    history: [
      { error: 0, worst: 15000 },
      { error: 0, worst: 15001 },
      { error: 15000, worst: 30000 },
      { error: 15001, worst: 30001 },
    ],
  }
  const summary = windowStats(h)
  assert.deepEqual([summary.inside, summary.uncertain, summary.miss], [1, 2, 1])
  assert.equal(core.windowLoss(16000, 20000, 40000), 4000)
  assert.equal(core.windowLoss(26000, 20000, 40000), 0)
  ingest(120, null, 180)
  ingest(160, 'C')
  ingest(200, null, 260)
  ingest(250, 'B', 260, -1)
  ingest(300, null, 360)
  ingest(400, 'B')
  assert.equal(windowStats(state).n, 1)
  assert.equal(windowStats(state).unmatched, 3)
})
test('JR correction only activates with prior evidence and survives serialized state', () => {
  let state = newWindows()
  const start = Date.parse('2026-12-27T10:00:00+09:00')
  const t = { id: 'R', line: corridors.kyoto, dir: 1, kind: '普通', dest: '大阪', a: '0415', b: '0416' }
  for (let i = 0; i < 18; i++) {
    const at = start + i * 120000
    const snap = { at, rows: [{ ...t, at }] }
    const model = fresh()
    const trips = buildTrips({ model, snap }, true, net, route, core)
    const base = trips[0].calls[1][1]
    updateWindows(state, snap, trips, route, core, at)
    const w = snap.rows[0].window
    const duplicate = { at, rows: [{ ...t, at }] }
    updateWindows(state, duplicate, trips, route, core, at + 10)
    assert.deepEqual(duplicate.rows[0].window, w)
    if (i < 10) assert.equal(w.applied, false)
    if (i === 17) {
      assert.equal(w.applied, true)
      const adjusted = buildTrips({ model, snap }, true, net, route, core)[0]
      assert.ok(adjusted.calls[1][1] < base)
      assert.equal(adjusted.calls[1][1] - base, w.delta)
      assert.ok(adjusted.calls[1][1] > adjusted.calls[0][2])
    }
    state = JSON.parse(JSON.stringify(state))
    updateWindows(
      state,
      { at: at + 20000, rows: [{ ...t, station: t.b, at: at + 20000 }] },
      [],
      route,
      core,
      at + 20000,
    )
  }
  const stats = windowStats(state)
  assert.ok(stats.error < stats.raw)
  assert.ok(stats.miss <= stats.rawMiss)
})
import { buildTrips } from './engine.js'

test('Japanese corridors follow connected tracks and through trains take the indicated branch', () => {
  const seen = new Set()
  for (const line of Object.values(corridors)) {
    const ids = net.lines[line]
    for (const [i, s] of ids.entries()) {
      seen.add(s)
      assert.ok(isJapan(s))
      if (!i) continue
      const p = route(ids[i - 1], s)
      assert.equal(p.sections.length, 1)
      assert.ok(p.len > 200 && p.len < 15000)
    }
  }
  assert.ok(seen.size >= 228)
  assert.equal(isJapan('0910'), false)
  const through = (line, a, dir, dest, destLine) =>
    japanPath({ line: corridors[line], a, station: a, dir, dest, destLine }, net).path
  const himeji = through('hokurikubiwako', 'J0382', 1, '姫路', 'hokuriku')
  assert.ok(['0402', '0416', '0430', '0452'].every((s) => himeji.includes(s)))
  assert.equal(himeji.at(-1), '0452')
  const east = through('kobesanyo', '0430', -1, '松井山手', 'tozai')
  assert.ok(east.includes('J1503') && !east.includes('0416'))
  assert.equal(east.at(-1), 'J1315')
  const lake = through('kyoto', '0416', -1, '近江舞子', 'kosei')
  assert.equal(lake.at(-1), 'J0611')
  assert.ok(!lake.includes('0400'))
  const branch = through('kyoto', '0408', 1, '新三田', 'takarazuka')
  assert.equal(branch.at(-1), 'J1613')
  const nara = through('nara', '0402', 1, '奈良')
  assert.deepEqual(nara.slice(-3), ['0228', 'J3022', 'J3020'])
  const ring = through('yamatoji', 'J3020', -1, '大阪', 'hokuriku')
  assert.equal(ring.at(-1), '0416')
  assert.ok(!ring.includes('J3002'))
  assert.equal(through('osakaloop', '0416', 1, '桜島', 'yumesaki').at(-1), 'J2553')
})
test('JR overlap takes newest observation, preserves section motion and stops at the terminal', () => {
  const at = Date.parse('2026-12-27T10:00:00+09:00')
  const t = { id: 'A', kind: '普通', line: corridors.kyoto, a: '0415', b: '0416', dir: 1, dest: '大阪' }
  const feed = (at, t) => ({ at, rows: [t], line: t.line })
  const snap = combineReports([
    feed(at, t),
    feed(at - 20000, { ...t, line: corridors.kobesanyo, station: '0415' }),
  ])
  assert.equal(snap.rows.length, 1)
  assert.equal(snap.rows[0].station, undefined)
  const later = combineReports([feed(at + 30000, t)], snap)
  const trip = (snap) => buildTrips({ snap, model: fresh() }, true, net, route, core)[0]
  const a = trip(snap),
    b = trip(later)
  assert.deepEqual(
    b.calls.map((c) => c[0]),
    ['0415', '0416'],
  )
  assert.equal(a.calls[1][1], b.calls[1][1])
  const itinerary = plans([a], '0415', '0416', a.calls[0][1], route, core)
  assert.equal(itinerary[0].legs.length, 1)
})
import { runtimeModel, predictRuntime, learnRuntime } from './interval-runtime.js'
test('interval likelihood learns durations inside minute boundaries without collapsing on outliers', () => {
  const grid = runtimeModel(120),
    dep = { center: 600 + 15, sigma: 4 }
  const initial = predictRuntime(grid, dep)
  for (let i = 0; i < 12; i++) learnRuntime(grid, dep, 13)
  const later = predictRuntime(grid, dep)
  assert.ok(later.center > initial.center + 30)
  assert.ok(later.center < dep.center + 210)
  assert.ok(later.sigma < initial.sigma)
  learnRuntime(grid, dep, 25)
  const updated = predictRuntime(grid, dep)
  assert.ok(Math.abs(updated.center - later.center) < 2)
  assert.ok(Math.abs(grid.reduce((s, g) => s + g.weight, 0) - 1) < 1e-6)
})
import { distinctUpdates } from './minute-study.js'
test('duplicate source batches do not remove distinct same-minute reports', () => {
  const a = { station: 'A', next: 'B', dest: 'C', at: 101, day: 'D' },
    b = { ...a, at: 102 }
  assert.deepEqual(distinctUpdates([a, { ...a }, b, a]), [a, b])
})
import { market, boardPassengers, refreshDemand, dispatchCompany } from './operator.js'
import { timetable } from './sandbox.js'
test('competing services use one directed queue and only collect fares on actual departures', () => {
  const w = world('market', net, [], 8 * 3600, false, '鐵路經營')
  refreshDemand(w, core)
  const path = route('1000', '1010')
  const m = market(w),
    initial = m.queues['1000-1010'],
    opposite = m.queues['1010-1000']
  const a = addTrip(w, ['1000', '1010'], w.now, route)
  const b = addTrip(w, ['1000', '1010'], w.now, route, 'AI')
  const first = { i: 0 },
    second = { i: 0 }
  boardPassengers(w, a, first, path, core)
  boardPassengers(w, b, second, path, core)
  assert.ok(first.people > second.people && second.people > 0)
  assert.equal(initial, m.queues['1000-1010'] + first.people + second.people)
  assert.equal(opposite, m.queues['1010-1000'])
  assert.equal(w.income, first.people * w.fare)
  assert.equal(m.company.income, second.people * m.company.fare)
  assert.ok(core.demand(initial, 5000, 0, 0) < second.people)
})
test('operator respects country, station restrictions and observed occupancy in both worlds', () => {
  for (const jp of [false, true]) {
    const w = world('AI', net, [], 8 * 3600, jp, '鐵路經營')
    w.flags.events = false
    refreshDemand(w, core)
    const co = market(w).company
    w.closed = Object.keys(w.net.stops)
    dispatchCompany(w, route, core, addTrip)
    assert.equal(co.departures, 0)
    w.closed = []
    w.nextAI = w.now + 1
    for (let i = 0; i < 1200; i++) step(w, route, core)
    assert.ok(co.departures >= 2)
    assert.ok(co.income > 0 && co.cost > 0 && co.load > 0)
    assert.ok(w.trips.every((t) => t.calls.every(([s]) => isJapan(s) === jp)))
    assert.ok(Object.values(w.market.routes).some((r) => r.n > 0))
    assert.equal(co.balance, 10000000 + co.income - co.cost)
    assert.equal(w.balance, 10000000)
    assert.equal(co.frequency, core.frequency(co.load, 0))
    w.flags.rival = false
    const n = co.departures
    w.nextAI = w.now
    step(w, route, core)
    assert.equal(co.departures, n)
  }
})
test('repeated departures cross midnight and reject disconnected track', () => {
  const w = world('late', net, [], 86300, false, '自由創造')
  assert.equal(timetable(w, ['1000', '0402'], w.now, route, 3, 10, 4).length, 0)
  const runs = timetable(w, ['1000', '1010'], w.now, route, 3, 10, 4)
  assert.deepEqual(
    runs.map((t) => t.calls[0][2]),
    [86325, 86925, 87525],
  )
  assert.ok(runs.every((t) => t.cars === 4))
  assert.equal(new Set(runs.map((t) => t.id)).size, 3)
  w.red = ['1000']
  for (let i = 0; i < 30; i++) step(w, route, core)
  assert.equal(w.count, 0)
  w.red = []
  for (let i = 0; i < 1800; i++) step(w, route, core)
  assert.ok(w.count > 0 && w.income === w.count * w.fare)
  assert.ok(runs.every((t) => w.cars[t.id].done))
  assert.equal(w.balance, 10000000 + w.income - w.cost)
})
import { buildTrack, previewTrack, curveLimit } from './construction.js'
test('survey is reversible, charges the curved distance and connects existing stations in both directions', () => {
  const w = world('survey', net, [], 0, false, '鐵路經營')
  const a = addTrack(w, '1000', [121.52, 25.06], 'A', '地面')
  const b = addTrack(w, '1000', [121.54, 25.05], 'B', '地面')
  const draft = { from: a, to: b, type: '高架', points: [[121.54, 25.06]] }
  const before = w.balance
  const quote = previewTrack(w, draft)
  assert.ok(quote.path.length > 20 && quote.metres > 2500)
  assert.equal(w.balance, before)
  w.balance = 0
  assert.equal(buildTrack(w, draft), false)
  assert.ok(!w.net.edges[a + '-' + b])
  w.balance = before
  assert.equal(buildTrack(w, draft), b)
  assert.equal(w.balance, before - quote.price)
  assert.equal(buildTrack(w, { ...draft, from: b, to: a }), false)
  assert.equal(w.balance, before - quote.price)
  const r = geometry(w.net),
    forward = r(a, b),
    reverse = r(b, a)
  assert.ok(Math.abs(forward.len - quote.metres) < 0.01)
  assert.ok(Math.abs(reverse.len - forward.len) < 0.01)
  assert.ok(forward.custom && reverse.custom)
  const limits = forward.arc.map((d) => curveLimit(forward, d, 340, core))
  assert.equal(limits[0], 340)
  assert.ok(Math.min(...limits) < 200)
  assert.equal(limits.at(-1), 340)
  assert.ok(limits.some((v, i) => i && v < 340 && v > limits[i + 1]))
  assert.equal(curveLimit(route('1000', '1010'), 0, 340, core), 340)
})
import { motionTimes, updateTrip, scoreToei, reportToei, maxSpeed } from './toei.js'
test('Express passage adjusts motion without creating a passenger stop or changing published times', () => {
  const t = {
    day: 'D',
    id: 'X',
    number: 3,
    calls: [
      ['A', 0, 0, 1],
      ['B', 120, 160, 3],
      ['C', 300, 300, 4],
    ],
  }
  const row = { at: 80, seq: 2, point: [139.005, 35], stopped: false, times: [[2, 80, 0, 30, true]] }
  const snap = { at: 89, trips: { 'D/X': row } }
  const path = () => ({
    points: [
      [139, 35],
      [139.01, 35],
    ],
    arc: [0, 910],
    len: 910,
  })
  const trip = updateTrip(t, snap, 0, null, core)
  assert.deepEqual(motionTimes(trip, path, core), [
    ['A', 0, 20],
    ['B', 140, 160],
    ['C', 300, 300],
  ])
  assert.equal(trip.calls.length, 3)
  assert.equal(trip.calls[1][1], 120)
  row.point = [139.005, 36]
  assert.equal(motionTimes(updateTrip(t, snap, 0, null, core), path, core)[1][1], 120)
  row.at = 90
  assert.equal(updateTrip(t, snap, 0, null, core).passing, undefined)
})
import { timetable as toeiDay } from '../scripts/toei-static.mjs'
import { inRegion } from './japan.js'
test('Toei agency calendar applies exceptions and carries late trains into the following day', () => {
  const feed = {
    calendar: [
      { service_id: 'work', start_date: '20260101', end_date: '20261231', monday: '1', tuesday: '1' },
    ],
    exceptions: [
      { date: '20261229', service_id: 'work', exception_type: '2' },
      { date: '20261229', service_id: 'holiday', exception_type: '1' },
    ],
    trips: [
      {
        service: 'work',
        id: 'W',
        calls: [
          ['JT301', 86340, 86340],
          ['JT302', 86520, 86520],
        ],
      },
      {
        service: 'holiday',
        id: 'H',
        calls: [
          ['JT302', 200, 200],
          ['JT303', 360, 360],
        ],
      },
    ],
  }
  const trains = toeiDay(feed, Date.parse('2026-12-29T00:01:00+09:00'))
  assert.deepEqual(
    trains.map((t) => [t.id, t.day]),
    [
      ['W⁻', '20261228'],
      ['H', '20261229'],
    ],
  )
  assert.equal(trains[0].calls[0][1], -60)
  assert.equal(trains[0].calls[1][1], 120)
})
test('Tokyo rail geometry and fares distinguish metro interchanges from train tracks', () => {
  const tokyo = Object.entries(net.lines).filter(([, line]) => inRegion(line[0], true, true))
  assert.equal(tokyo.length, 6)
  assert.equal(new Set(tokyo.flatMap(([, line]) => line)).size, 149)
  for (const [, line] of tokyo)
    for (let i = 1; i < line.length; i++) {
      assert.equal(route(line[i - 1], line[i]).sections.length, 1)
      assert.ok(!inRegion(line[i], true, false))
    }
  const r = geometry(net)
  r.toeiFares = { '301-306': 220, '301-204': 272, '210-204': 220 }
  const one = {
    id: 'S',
    kind: '都營地下鐵',
    number: 3,
    toei: true,
    calls: [
      ['JT301', 100, 110, 1],
      ['JT306', 600, 600, 2],
    ],
  }
  const two = {
    id: 'M',
    kind: '都營地下鐵',
    number: 2,
    toei: true,
    calls: [
      ['JT210', 900, 901, 1],
      ['JT204', 1100, 1100, 2],
    ],
  }
  const result = plans([one, two], 'JT301', 'JT204', 0, r, core, 300)
  assert.equal(result[0].price, 272)
  assert.equal(result[0].legs[1].walkFrom, 'JT306')
  one.calls[0][4] = 1
  assert.equal(plans([one, two], 'JT301', 'JT204', 0, r, core, 300).length, 0)
})
test('Toei motion obeys physical caps even when published minute bins overlap', () => {
  const t = {
    number: 6,
    calls: [
      ['JT601', 100, 120, 1],
      ['JT602', 120, 120, 2],
      ['JT603', 120, 130, 3],
    ],
  }
  const motion = motionTimes(t, route, core)
  assert.equal(t.calls[1][1], 120)
  for (let i = 1; i < motion.length; i++) {
    const seconds = motion[i][1] - motion[i - 1][2],
      len = route(motion[i - 1][0], motion[i][0]).len
    assert.ok(len / seconds / 0.85 <= maxSpeed(t) / 10)
  }
})
test('Toei revisions are separate from true arrival audits and keyed by stop sequence', () => {
  const t = {
    id: 'T·X',
    number: 4,
    day: 'D',
    calls: [
      ['JT429', 90, 100, 1],
      ['JT402', 210, 220, 2],
      ['JT429', 340, 345, 3],
    ],
  }
  const audit = { at: 0, history: [], bias: {}, pending: {} }
  const row = {
    seq: 1,
    at: 100,
    stopped: true,
    times: [
      [1, 90, 100, 30, false, 45],
      [2, 210, 220, 60, true],
      [3, 340, 345, 60, false],
    ],
  }
  const snap = { at: 100, trips: { 'D/T·X': row } }
  const trip = updateTrip(t, snap, 0, audit, core)
  assert.equal(timingBuffer(trip, 0), 30)
  assert.equal(timingBuffer(trip, 0, true), 45)
  assert.equal(timingBuffer(trip, 1, true), 90)
  assert.deepEqual(
    trip.calls.map((c) => c[3]),
    [1, 3],
  )
  scoreToei(audit, [trip], snap, 0, core, 100)
  assert.equal(reportToei(audit).pending, 1)
  Object.assign(row, { seq: 3, at: 363 })
  row.times[2] = [3, 362, 370, 30, false]
  snap.at = 365
  scoreToei(audit, [trip], snap, 0, core, 365)
  scoreToei(audit, [trip], snap, 0, core, 366)
  assert.equal(reportToei(audit).n, 1)
  assert.equal(reportToei(audit).mae, 22)
  row.cancelled = true
  assert.equal(updateTrip(t, snap, 0, audit, core), null)
})

test('JR section corrections pool sparse observations and round signed medians to seconds', () => {
  for (const pooled of [-120, -31, 0, 29, 120])
    for (const section of [-120, -30, 0, 32, 120])
      for (const n of [0, 1, 4, 17, 1000000]) {
        const expected = Math.round((4 * pooled + n * section) / (4 + n)) || 0
        assert.equal(core.sectionShift(pooled, section, n), expected)
      }
})

import { batchInputs, batchStudy } from './receipt-study.js'
test('Minute batches hide both clocks and preserve forecasts across restarts', () => {
  const group = (minute, received, station, next) =>
    Array.from({ length: 10 }, (_, i) => ({
      at: minute * 60 + (i < 4 ? 58 : 62),
      received,
      station,
      next,
      dest: 'D' + i,
    }))
  const a = group(10, 670, 'A', 'B'),
    b = group(12, 792, 'B', 'C')
  const path = () => ({ len: 1056 })
  const rows = [...a, ...b]
  const masked = batchInputs(rows, core)
  assert.equal(
    batchInputs(
      a.map((r) => ({ ...r, at: 615 })),
      core,
    )[0].stop,
    60,
  )
  const edge = receiptForecasts(
    [
      { ...masked[0], minute: 10, start: 0, stop: 60 },
      { ...masked[10], minute: 11, start: 59, stop: 60 },
    ],
    path,
    core,
    {},
    true,
  )
  assert.equal(edge.get(10).current, 719)
  assert.equal(masked[0].start, 48)
  assert.equal(masked[4].stop, 19)
  assert.deepEqual(
    masked,
    batchInputs(
      rows.map((r) => ({ ...r, at: Math.floor(r.at / 60) * 60 + 15, received: r.received * 3 })),
      core,
    ),
  )
  const state = {}
  forwardBatch(state, a, 670, path, core)
  const restored = JSON.parse(JSON.stringify(state))
  const frozen = restored.batch.pending[0][1][0].corrected.center
  forwardBatch(restored, b, 792, path, core)
  assert.equal(forwardStats(restored).batch.n, 10)
  assert.equal(forwardStats(restored).batch.comparison.n, 10)
  assert.deepEqual(restored.batch.comparison.map(([x])=>x),restored.batch.history.map(([,x])=>x))
  assert.equal(restored.batch.history[0][1], Math.abs(b[0].at - Math.round(frozen)))
  assert.equal(batchStudy(rows, path, core).current.length, 0)
  const warm = [
    { at: 60, received: 61 },
    { at: 120, received: 121 },
    { at: 180, received: 181 },
  ]
  const holdout = batchStudy([...warm, ...rows], path, core)
  assert.equal(holdout.current.length, 10)
  assert.deepEqual(holdout, batchStudy([...warm, ...a.reverse(), ...b.reverse()], path, core))
})

import { residualKey, shiftedRuntime, updateShift } from './metro-shift.js'
test('Metro shifts pool origins separately and only change the first leg on the map', () => {
  const metro = blankMetro()
  const when = Date.parse('2026-12-27T14:00:00+08:00')
  const row = { Station: '淡水站', Destination: '象山站', UpdateTime: '20261227140000' }
  const key = residualKey('MR28', 'MR27', metroTiming(route, 'MR28', 'MR27'))
  const next = residualKey('MR27', 'MR26', metroTiming(route, 'MR27', 'MR26'))
  const history = (metro.originShifts = {})
  updateShift(history, key, 4)
  assert.equal(shiftedRuntime(history, key, core), undefined)
  for (const elapsed of [145, 145, 145, 145, 222]) updateShift(history, key, elapsed)
  assert.equal(shiftedRuntime(history, key, core), 145)
  assert.equal(shiftedRuntime(history, next, core), undefined)
  ingestMetro(metro, [row], when, net, route, core)
  const [a, b, c] = metroTrips(metro, when, route, core)[0].calls
  assert.equal(b[1] - a[1], 145)
  assert.equal(c[1] - b[1], next.base)
  ingestMetro(
    metro,
    [{ ...row, Station: '紅樹林站', UpdateTime: '20261227140224' }],
    when + 144000,
    net,
    route,
    core,
  )
  assert.equal(history.terminal.at(-1), -31)
})

test('Tram motion rebuilds expired stop times and audits without training on expired predictions', () => {
  const train = {
    id: 'T·tram',
    day: '20261227',
    number: 6,
    calls: [
      ['JT601', 100, 100, 1],
      ['JT602', 220, 220, 2],
      ['JT603', 340, 340, 3],
    ],
  }
  const row = {
    seq: 1,
    at: 145,
    stopped: true,
    times: [
      [1, 100, 145, 30, false],
      [2, 145, 145, 60, false],
      [3, 145, 145, 60, false],
    ],
  }
  const snap = { at: 150, trips: { '20261227/T·tram': row } }
  const audit = { at: 0, pending: {}, bias: {}, history: [] }
  const trip = updateTrip(train, snap, 0, audit, core)
  assert.deepEqual(trip.tramFloor, { 2: 220, 3: 340 })
  const motion = motionTimes(trip, route, core)
  assert.equal(motion[1][1], 220)
  assert.equal(motion[2][1], 340)
  assert.equal(trip.calls[2][1], 145)
  assert.equal(updateTrip({ ...train, number: 4 }, snap, 0, audit, core).tramFloor, undefined)
  assert.equal(updateTrip(train, { ...snap, at: 220 }, 0, audit, core).tramFloor, undefined)
  scoreToei(audit, [trip], snap, 0, core, 150, route)
  assert.equal(reportToei(audit).pending, 2)
  row.at = 250
  row.seq = 2
  row.times[1] = [2, 235, 250, 30, false]
  snap.at = 255
  const next = updateTrip(train, snap, 0, audit, core)
  scoreToei(audit, [next], snap, 0, core, 255, route)
  scoreToei(audit, [next], { ...snap, at: 256 }, 0, core, 256, route)
  audit.tram.push({ before: 4, after: 287, collapsed: true })
  const stats = reportToei(audit)
  assert.equal(stats.tram.n, 1)
  assert.equal(stats.tram.expired, 1)
  assert.equal(stats.tram.after.hits, 1)
  assert.equal(stats.tram.after.mae, 15)
  assert.deepEqual(audit.legs['JT601-JT602'],[135])
  assert.equal(stats.n, 0)
  assert.deepEqual(audit.bias, {})
})

test('A high-risk sync only scores once the next batch confirms an outcome for that same train', () => {
  for (const condition of ['eligible', 'low', 'stale', 'empty']) {
    const f = blankFilter()
    const feed = (station, at, delay, syncCohort) =>
      updateFilter(
        f,
        [expressTest],
        { at: at * 1000, rows: [{ id: 'E', station, delay }], syncCohort },
        core,
        testTrack,
      )
    feed('A', 10, 0)
    const risk = {
      fleet: {
        at: condition === 'stale' ? 9000 : f.at,
        perTrain: { E: { high: condition !== 'low' }, F: { high: true } },
      },
    }
    const vote = freezeCohort(risk)
    risk.fleet.perTrain.E.high = false
    feed('C', 630, 4, vote)
    vote.ids.length = 0
    assert.equal(f.losses.cohort.live.n, 0)
    if (condition === 'empty') updateFilter(f, [expressTest], { at: 700000, rows: [] }, core, testTrack)
    feed('D', 850, 4)
    feed('D', 850, 4)
    const live = f.losses.cohort.live
    assert.equal(live.n, condition === 'eligible' ? 1 : 0)
    assert.equal(live.batches, live.n)
    assert.equal(f.losses.cohort.replay.n, 0)
    if (live.n) {
      assert.equal(live.baseline, f.losses.sync.baseline)
      assert.equal(live.updated, f.losses.sync.updated)
      assert.equal(live.avoided, 1)
      assert.equal(live.created, 0)
    }
  }
})
