import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stopDetector, rideTarget, rideTrial, compareStop, watchRide } from './ride-check.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const start = 100000,
  target = [121, 25]
function fix(i, meters, speed, accuracy = 5) {
  return {
    timestamp: start + i * 1000,
    coords: { longitude: 121, latitude: 25 + meters / 111320, speed, accuracy },
  }
}
function simulate(transform = (x) => x, neighbours = []) {
  const detector = stopDetector(target, neighbours, start)
  const points = [120, 100, 80, 62, 46, 32, 20, 11, 5, 1, 0, 0, 0, 0, 0, 0, 0]
  const results = []
  for (const [i, m] of points.entries()) {
    const row = transform(fix(i, m, [20, 20, 20, 18, 16, 14, 12, 9, 6, 4, 0, 0, 0, 0, 0, 0, 0][i]), i)
    if (!row) continue
    const result = detector(row, row.timestamp)
    if (result?.left) results.push(result)
  }
  return results
}
test('Device check brackets stopping before confirmation and rejects tunnels, drift, nearby stations and missing speed', () => {
  assert.deepEqual(simulate(), [{ left: 109000, right: 110000 }])
  assert.deepEqual(
    simulate((x, i) => (i >= 6 && i <= 9 ? null : x)),
    [],
  )
  assert.deepEqual(
    simulate((x, i) => (i === 11 ? fix(i, 0, 0, 70) : x)),
    [],
  )
  assert.deepEqual(
    simulate((x, i) => (i === 11 ? fix(i, 200, 0) : x)),
    [],
  )
  assert.deepEqual(
    simulate((x, i) => (i >= 10 ? fix(i, 0, 3) : x)),
    [],
  )
  assert.deepEqual(
    simulate((x, i) => fix(i, 0, null)),
    [],
  )
  assert.deepEqual(
    simulate((x) => x, [[121, 25.00001]]),
    [],
  )
  assert.deepEqual(
    simulate((x, i) => fix(i, 0, 0)),
    [],
  )
})
test('Device comparison keeps ambiguous 15s cases separate and pins the original sequence', () => {
  const t = {
    id: 'T·A',
    toei: true,
    calls: [
      ['B', 0, 0, 1],
      ['A', 0, 0, 2],
      ['B', 0, 0, 3],
    ],
  }
  const audit = { day: '20261227', locked: { '20261227|T·A|B|3': [1000, 110000] } }
  const plan = rideTarget({ t, i: 1 }, audit, { B: { p: target } }, start)
  assert.equal(plan.expected, 110000)
  assert.equal(rideTarget({ t, i: 0 }, audit, { B: { p: target } }, start), undefined)
  assert.equal(
    rideTarget({ t: { ...t, metro: true }, i: 1 }, audit, { B: { p: target } }, start),
    undefined,
  )
  audit.locked[plan.key][1] = 150000
  assert.deepEqual(compareStop(plan, simulate()[0], core), { low: 0, high: 1000, verdict: 'inside' })
  assert.equal(compareStop(plan, { left: 124000, right: 125000 }, core).verdict, 'inside')
  assert.equal(compareStop(plan, { left: 125000, right: 126000 }, core).verdict, 'uncertain')
  assert.equal(compareStop(plan, { left: 126000, right: 127000 }, core).verdict, 'outside')
  assert.equal(compareStop(plan, { left: 20000, right: 28000 }, core), undefined)
})
test('Position watch releases on denial and cancellation and ignores late callbacks', () => {
  let clear = 0,
    displayed = 0,
    onError
  const geo = {
    watchPosition(ok, fail) {
      onError = fail
      return 0
    },
    clearWatch(id) {
      assert.equal(id, 0)
      clear++
    },
  }
  const run = () =>
    watchRide(
      geo,
      { target, neighbours: [] },
      core,
      () => displayed++,
      () => assert.fail(),
    )
  const cancel = run()
  cancel()
  cancel()
  onError({ code: 1 })
  assert.equal(displayed, 0)
  run()
  onError({ code: 1 })
  assert.equal(displayed, 1)
  assert.equal(clear, 2)
})

test('Device comparisons preserve the first forecast and never score an adjustment made under 30s ahead', () => {
  const next = { issued: 100000, expected: 250000 }
  const stop = { left: 154000, right: 155000 }
  const trial = rideTrial({ expected: 134000 }, stop, next, 162000)
  assert.deepEqual(trial, { issued: 162000, expected: 270000 })
  assert.equal(next.expected, 250000)
  assert.equal(rideTrial({ expected: 154500 }, stop, next, 162000).expected, next.expected)
  assert.equal(rideTrial({ expected: 134000 }, stop, next, 250000), undefined)
  const result = compareStop({ ...next, trial }, { left: 269000, right: 270000 }, core)
  assert.equal(result.verdict, 'outside')
  assert.equal(result.trial.verdict, 'inside')
  assert.equal(compareStop({ ...next, trial }, { left: 191999, right: 192000 }, core).trial, undefined)
})

test('A two-stop ride waits for a fresh lock with one watch and freezes the adjusted prediction before stopping', (t) => {
  t.mock.method(Date, 'now', () => start)
  let send,
    cleared = 0,
    lookups = 0
  const geo = {
    watchPosition(fn) {
      send = fn
      return 1
    },
    clearWatch() {
      cleared++
    },
  }
  const rows = []
  const first = { target, neighbours: [], expected: start - 10000, issued: start - 100000 }
  const second = { target, neighbours: [], expected: start + 70000, issued: start }
  const cancel = watchRide(
    geo,
    first,
    core,
    () => {},
    (...args) => rows.push(args),
    () => (rows.length ? undefined : () => (++lookups === 1 ? undefined : second)),
  )
  const approach = (offset) => {
    const points = [120, 100, 80, 62, 46, 32, 20, 11, 5, 1, 0, 0, 0, 0, 0, 0, 0]
    for (const [i, m] of points.entries()) {
      const sample = fix(offset + i, m, [20, 20, 20, 18, 16, 14, 12, 9, 6, 4][i] ?? 0)
      Date.now.mock.mockImplementation(() => sample.timestamp)
      send(sample)
    }
  }
  try {
    approach(0)
    assert.equal(rows.length, 1)
    assert.equal(cleared, 0)
    assert.equal(rows[0][3], false)
    for (let i = 17; i < 19; i++) {
      Date.now.mock.mockImplementation(() => start + i * 1000)
      send(fix(i, 0, 0))
    }
    second.expected += 100000
    approach(80)
    assert.equal(rows.length, 2)
    assert.equal(rows[1][2].expected, start + 70000)
    assert.equal(rows[1][2].trial.expected, start + 89000)
    assert.equal(rows[1][0].trial.verdict, 'inside')
    assert.equal(rows[1][3], true)
    assert.equal(cleared, 1)
  } finally {
    cancel()
  }
})
