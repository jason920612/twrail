import { compareBudget } from './tdx-benchmark.mjs'
import { compareBlindSpans } from './metro-blind-spans.mjs'
import { replayMetroSpans } from './metro-spans.mjs'
import { compareMetro } from './metro-benchmark.mjs'
import { simulateMinutes } from './sandbox-benchmark.mjs'
import { compareToei } from './toei-benchmark.mjs'
import { compareJR } from './jr-benchmark.mjs'
import { batchLeadStudy, batchStudy, receiptStudy } from '../src/receipt-study.js'
import { study, distinctUpdates } from '../src/minute-study.js'
import fs from 'node:fs'
import { geometry } from '../src/engine.js'
const net = JSON.parse(fs.readFileSync('public/network.json'))
const route = geometry(net)
import {
  blankFilter,
  distinctReports,
  profiles,
  growingDelay,
  updateFilter,
  advance,
} from '../src/quantized.js'
import { predicted } from '../src/risk.js'
import { driftSummary, fleetDecision, seedBands, dailyBands } from '../src/tra-drift.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync('public/rail.wasm'))).exports
const load = (file) =>
  fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length
const report = (values) =>
  values.length
    ? {
        n: values.length,
        mae: +mean(values).toFixed(2),
        p95: values.slice().sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1],
        within15: +((100 * values.filter((e) => e <= 15).length) / values.length).toFixed(2),
      }
    : null
const buckets = { decay: [], carry: [], filtered: [] }
const traCoverage = { stopsOnly: 0, withPassing: 0, accepted: 0, passing: 0 }
const sync = {}
const traffic = {}
const budgetStress = []
const driftDays = []
const bandHistory = []

const trials = []
const traRanges = []
const traMethods = []
const traScales = []
const metroSpans = []
const records = [],
  blind = []
for (const file of fs.readdirSync('local').sort()) {
  if (/^blind-\d+\.jsonl$/.test(file)) {
    for (const snap of load('local/' + file))
      for (const row of snap.raw) blind.push({ ...row, day: file, received: snap.at / 1000 })
  }
  const match = /^tw(\d{8})\.jsonl$/.exec(file)
  if (match && fs.existsSync('local/' + match[1] + '.json')) {
    const trips = load('local/' + match[1] + '.json')[0]
    budgetStress.push(compareBudget(trips, match[1]))
    const index = new Map(trips.map((t) => [t.id, t]))
    const state = blankFilter(),
      full = blankFilter(),
      refs = profiles(trips)
    let last
    const date = Date.UTC(+match[1].slice(0, 4), +match[1].slice(4, 6) - 1, +match[1].slice(6))
    seedBands(
      full,
      bandHistory.filter((x) => date - x.date <= 6 * 86400000 && x.date < date).map((x) => x.stats),
    )
    for (const snap of load('local/' + file)) {
      if (snap.at <= state.at) continue
      // Select the observed station from a trajectory forecast from older data only.
      for (const row of distinctReports(snap.rows)) {
        const past = state.trains[row.id],
          train = index.get(row.id)
        if (
          !Number.isInteger(row.delay) ||
          row.delay < 0 ||
          row.delay > 240 ||
          !past ||
          !train ||
          past.station === row.station ||
          snap.at - past.at > 5400000
        )
          continue
        const age = (snap.at - past.at) / 60000,
          sec = (snap.at / 1000 + 28800) % 86400
        const target = train.calls.findIndex((x) => x[0] === row.station)
        if (target <= past.index) continue
        const estimated = advance(train, past, target, refs, core)
        const moment = sec - row.delay * 60
        if (
          moment < train.calls[target][1] - 180 ||
          moment > train.calls[target][2] + 1800 ||
          Math.abs(train.calls[target][1] - moment) > 900
        )
          continue
        if (past.growth)
          trials.push(
            [past.minute * 60, estimated.center, growingDelay(train, past, target, core)].map(
              (x) => x - row.delay * 60,
            ),
          )
        const forecasts = {
          decay: Math.round(predicted(past.minute, age) * 60),
          carry: past.minute * 60,
          filtered: estimated.center,
        }
        for (const k in forecasts) buckets[k].push(forecasts[k] - row.delay * 60)
      }
      updateFilter(state, trips, snap, core)
      const before = fleetDecision(
        { used: 0, age: (snap.at - full.at) / 60000, due: false },
        full,
        trips,
        snap.decisionAt ?? snap.at,
        core,
      )
      updateFilter(full, trips, snap, core, route)
      if (full.outcomes.length) {
        const elevated = full.outcomes.filter((x) => before.fleet.perTrain[x.id]?.high)
        last = {
          at: snap.at,
          high: before.fleet.high,
          active: before.active,
          matched: elevated.length,
          miss: elevated.filter((x) => x.miss).length,
          total: full.latest.n,
          totalMiss: full.latest.miss,
        }
      }
      traCoverage.accepted += full.latest.accepted
      traCoverage.passing += full.latest.passing
    }
    traCoverage.stopsOnly += state.losses?.n || 0
    if (full.losses?.ranges) traRanges.push({ day: match[1], ...full.losses.ranges })
    if (full.losses?.methods) traMethods.push({ day: match[1], ...full.losses.methods })
    if (full.losses?.scales) traScales.push({ day: match[1], ...full.losses.scales })
    traCoverage.withPassing += full.losses?.n || 0
    if (full.drift)
      driftDays.push({ day: match[1], ...driftSummary(full.drift), cohort: full.losses?.cohort, last })
    if (full.drift) bandHistory.push({ date, stats: dailyBands(full.drift) })
    for (const [key, value] of Object.entries(full.losses?.sync || {})) sync[key] = (sync[key] || 0) + value
    for (const [key, value] of Object.entries(full.losses?.traffic || {}))
      traffic[key] = (traffic[key] || 0) + value
  }
  if (/^metro-\d+\.jsonl$/.test(file)) {
    const seen = new Set()
    const frames = load('local/' + file)
    metroSpans.push({ file, ...replayMetroSpans(frames, core) })
    for (const snap of frames) {
      for (const t of snap.trips) {
        const [station, at] = t.calls[0],
          id = [file, t.id].join('/')
        const key = [id, station, at].join('/')
        if (seen.has(key)) continue
        seen.add(key)
        records.push({
          station,
          at,
          minute: Math.floor(at / 60),
          day: file,
          next: t.calls[1][0],
          dest: t.calls.at(-1)[0],
        })
      }
    }
  }
}
const tdx = {}
for (const [method, xs] of Object.entries(buckets)) {
  const loss = (a, b) => (xs.length ? +mean(xs.map((x) => Math.max(0, a - x, x - b))).toFixed(2) : null)
  tdx[method] = {
    n: xs.length,
    nearestGap: loss(-30, 30),
    truncatedGap: loss(0, 60),
    unionGap: loss(-30, 60),
  }
}
function measure(rows) {
  const { errors, ...stats } = study(rows, route, core)
  return { ...stats, ...Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, report(v)])) }
}
const growth = Object.fromEntries(
  ['carry', 'filter', 'trend'].map((key, i) => [
    key,
    report(trials.map((row) => Math.max(0, -30 - row[i], row[i] - 60))),
  ]),
)
const updates = distinctUpdates(blind)
const oldRoute = Object.assign((...args) => route(...args), { metroTimes: route.metroTimes })
function compareTerminals(path) {
  const xs = receiptStudy(updates, path, core).corrected
  return { ...report(xs), over30: xs.filter((x) => x > 30).length }
}
console.log(
  JSON.stringify(
    {
      tokyo: compareToei(route, core, report),
      sandboxMinutes: simulateMinutes(net, core),
      jrWindows: compareJR(net, route, core),
      terminalComparison: { fixedDwell: compareTerminals(oldRoute), pooled: compareTerminals(route) },
      metroSpans,
      minuteSpans: compareBlindSpans(updates, net, route, core, report),
      metroRuntime: compareMetro(updates, route, core, report),
      minuteLeadSeconds: Object.fromEntries(
        Object.entries(batchLeadStudy(updates, route, core)).map(([k, x]) => [
          k,
          { tracked: report(x.tracked), bounded: report(x.bounded) },
        ]),
      ),
      minuteBatches: Object.fromEntries(
        Object.entries(batchStudy(updates, route, core)).map(([k, v]) => [k, report(v)]),
      ),
      receipt: Object.fromEntries(
        Object.entries(receiptStudy(distinctUpdates(blind), route, core)).map(([k, v]) => [k, report(v)]),
      ),
      tdx,
      traCoverage,
      traRanges,
      traMethods,
      traScales,
      driftDays,
      budgetStress,
      traffic: traffic.n
        ? {
            ...traffic,
            rawGap: +(traffic.raw / traffic.n).toFixed(2),
            candidateGap: +(traffic.candidate / traffic.n).toFixed(2),
          }
        : null,
      synchronization: sync.n
        ? {
            ...sync,
            baselineGap: +(sync.baseline / sync.n).toFixed(2),
            updatedGap: +(sync.updated / sync.n).toFixed(2),
          }
        : null,
      growth,
      tracked: measure(records),
      beforeTracking: measure(distinctUpdates(blind)),
    },
    null,
    2,
  ),
)
