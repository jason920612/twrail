import fs from 'node:fs'
import { geometry } from '../src/engine.js'
const route = geometry(JSON.parse(fs.readFileSync('public/network.json')))
import {
  blankFilter,
  distinctReports,
  profiles,
  updateFilter,
  advance,
  condition,
} from '../src/quantized.js'
import { predicted } from '../src/risk.js'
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
const secondErrors = { zero: [], midpoint: [], sequence: [] }
const records = []
for (const file of fs.readdirSync('local').sort()) {
  const match = /^tw(\d{8})\.jsonl$/.exec(file)
  if (match && fs.existsSync('local/' + match[1] + '.json')) {
    const trips = load('local/' + match[1] + '.json')[0]
    const index = new Map(trips.map((t) => [t.id, t]))
    const state = blankFilter(),
      refs = profiles(trips)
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
        const forecasts = {
          decay: Math.round(predicted(past.minute, age) * 60),
          carry: past.minute * 60,
          filtered: estimated.center,
        }
        for (const k in forecasts) buckets[k].push(forecasts[k] - row.delay * 60)
      }
      updateFilter(state, trips, snap, core)
    }
  }
  if (/^metro-\d+\.jsonl$/.test(file)) {
    const seen = new Set()
    for (const snap of load('local/' + file)) {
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
const incoming = new Map(),
  samples = new Map(),
  future = [],
  pools = new Map(),
  counts = new Map()
const signature = (r) => [r.day, r.dest, r.station, r.minute].join('/')
for (const r of records) counts.set(signature(r), (counts.get(signature(r)) || 0) + 1)
for (const r of records.sort((a, b) => a.day.localeCompare(b.day) || a.minute - b.minute)) {
  // Re-match using only the reporting minute, route and station. The visitor
  // never receives the run ID inferred by the live second-resolution tracker.
  if (counts.get(signature(r)) !== 1) continue
  const keyIn = [r.day, r.dest, r.station].join('/')
  const candidates = (incoming.get(keyIn) || []).filter((p) => {
    const elapsed = (r.minute - p.minute) * 60
    const estimate = 54 + route(p.station, r.station).len / 16
    return elapsed > 0 && Math.abs(elapsed - estimate) <= 85
  })
  const prev = candidates.length === 1 ? candidates[0] : null
  if (prev)
    incoming.set(
      keyIn,
      incoming.get(keyIn).filter((x) => x !== prev),
    )
  let inferred
  if (prev && prev.minute < r.minute) {
    const key = prev.station + '-' + r.station
    const durations = samples.get(key) || []
    const metres = route(prev.station, r.station).len
    const band = Math.round(metres / 500),
      pool = pools.get(band) || []
    const expected = 54 + metres / 16
    const transit =
      (expected * 3 + durations.reduce((x, y) => x + y, 0) + 2 * (pool.length ? mean(pool) : expected)) /
      (5 + durations.length)
    const prior = { center: prev.center + transit, sigma: Math.max(15, Math.hypot(prev.sigma, 18)) }
    future.push(Math.abs(Math.round(prior.center) - r.at))
    pools.set(band, [...pool, (r.minute - prev.minute) * 60].slice(-100))
    inferred = condition(r.minute, prior, core, 1000, false)
    if (prior) {
      secondErrors.zero.push(r.at - r.minute * 60)
      secondErrors.midpoint.push(Math.abs(r.at - (r.minute * 60 + 30)))
      secondErrors.sequence.push(Math.abs(r.at - inferred.center))
    }
    durations.push((r.minute - prev.minute) * 60)
    samples.set(key, durations.slice(-50))
  }
  const keyOut = [r.day, r.dest, r.next].join('/')
  incoming.set(keyOut, [
    ...(incoming.get(keyOut) || []).filter((x) => r.minute - x.minute <= 6),
    {
      station: r.station,
      minute: r.minute,
      center: inferred?.center ?? r.minute * 60 + 30,
      sigma: inferred?.sigma ?? 17.32,
    },
  ])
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
const metro = Object.fromEntries(
  Object.entries(secondErrors).map(([method, errors]) => [method, report(errors)]),
)
console.log(
  JSON.stringify(
    { tdx, metro, metroNextReport: report(future), metroObservations: records.length },
    null,
    2,
  ),
)
