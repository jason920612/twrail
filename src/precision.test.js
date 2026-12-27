import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildTrips, geometry } from './engine.js'
import {
  newAudit,
  lockPredictions,
  evaluate,
  previousService,
  liveAudit,
  traValidation,
} from './precision.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const route = geometry(JSON.parse(readFileSync('public/network.json')))
const day = '20261227'
const midnight = Date.parse('2026-12-27T00:00:00+09:00')
test('Tokyo repeat stations score only the locked map times and require the exact sequence', () => {
  const t = {
    day,
    id: 'T·loop',
    toei: true,
    number: 6,
    kind: '都電',
    calls: [
      ['JT601', 0, 0, 1],
      ['JT602', 85, 90, 2],
      ['JT603', 175, 185, 3],
      ['JT602', 278, 290, 4],
    ],
  }
  const original = structuredClone(t.calls)
  const data = { tokyo: true, trains: [t], bias: { '都營6|JT602': { n: 4, value: 7 } } }
  const trips = buildTrips(data, true, null, route, core)
  assert.deepEqual(t.calls, original)
  assert.equal(t.motion[1][1], 92)
  assert.equal(t.motion[3][1], 285)
  const audit = newAudit()
  lockPredictions(audit, trips, midnight, midnight, day)
  assert.equal(Object.keys(audit.pending).length, 3)
  t.motion[1][1] += 30
  lockPredictions(audit, trips, midnight + 1000, midnight, day)
  const first = liveAudit(audit, midnight, day).locked[day + '|T·loop|JT602|2']
  assert.equal(first[1], midnight + 92000)
  const arrival = {
    type: 'arrival',
    train: t.id,
    station: 'JT602',
    actualMs: midnight + 107000,
    day,
    source: 'test',
    precisionMs: 1000,
  }
  const now = midnight + 310000
  evaluate(
    audit,
    [
      arrival,
      { ...arrival, sequence: 3 },
      { ...arrival, sequence: 2, source: ' ' },
      { ...arrival, sequence: 2, precisionMs: '1000' },
    ],
    now,
    core,
  )
  assert.equal(audit.history.length, 0)
  evaluate(
    audit,
    [
      { ...arrival, sequence: 2 },
      { ...arrival, sequence: 4, actualMs: midnight + 301000 },
    ],
    now,
    core,
  )
  const report = liveAudit(audit, now, day)
  assert.deepEqual([report.n, report.hits, report.mae], [2, 1, 15500])
  assert.equal(report.overdue, 1)
  assert.equal(audit.bias['都營6|JT602'].n, 2)
})
test('cross-midnight forecasts keep their operating day and train ID on both sides of midnight', () => {
  const audit = newAudit()
  const t = {
    id: 'H123',
    kind: '高鐵',
    calls: [
      ['H1000', 86280, 86300],
      ['H1010', 86520, 86560],
      ['H1020', 86640, 86640],
    ],
  }
  const next = midnight + 86400000
  lockPredictions(audit, [t], next - 120000, midnight, day)
  const previous = previousService([t], day)
  lockPredictions(audit, previous, next, next, '20261228')
  assert.equal(audit.pending['20261227|H123|H1010'].issued, next - 120000)
  assert.equal(audit.pending['20261227|H123|H1020'].issued, next)
  assert.equal(Object.keys(audit.pending).length, 2)
  evaluate(
    audit,
    [
      {
        train: 'H123',
        station: 'H1010',
        day,
        source: 'fixture',
        type: 'arrival',
        precisionMs: 500,
        actualMs: next + 120000,
      },
    ],
    next + 200000,
    core,
  )
  assert.equal(audit.history[0].error, 0)
  assert.equal(traValidation(audit).n, 0)
})
test('lead boundaries lock eligible later stops and exclude anonymous, cancelled and out-of-window runs', () => {
  const audit = newAudit()
  const t = {
    id: '300',
    kind: '區間',
    calls: [
      ['A', 0, 0],
      ['B', 59, 59],
      ['C', 60, 65],
      ['D', 300, 300],
      ['E', 301, 301],
    ],
  }
  lockPredictions(
    audit,
    [t, { ...t, id: 'X', metro: true }, { ...t, id: 'Y', cancelled: true }],
    midnight,
    midnight,
    day,
  )
  assert.deepEqual(Object.keys(audit.pending), [day + '|300|C', day + '|300|D'])
})
