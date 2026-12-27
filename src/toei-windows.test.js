import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { newStopWindows, observeStopWindows, stopWindowReport } from './toei-windows.js'
import { newAudit, lockPredictions } from './precision.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync('public/rail.wasm'))).exports
const t = {
  id: 'T·x⁻',
  line: '都營 · 大江戸線',
  number: 4,
  toei: true,
  day: '20261227',
  calls: [
    ['A', 0, 0, 1],
    ['B', 100, 100, 2],
    ['A', 200, 200, 3],
  ],
}
const key = '20261227/T·x'
function run(expected, rows, issued = 1000000) {
  const audit = newAudit(),
    state = newStopWindows()
  lockPredictions(
    audit,
    [
      {
        ...t,
        motion: [
          ['A', 0],
          ['B', 10],
          ['A', expected],
        ],
      },
    ],
    issued,
    1000000,
    '20261228',
  )
  const before = structuredClone(audit)
  for (const [at, seq, extra = {}] of rows) {
    const row = { at, seq, stopped: true, ...extra }
    const snap = { at, received: at, trips: seq ? { [key]: row } : {} }
    observeStopWindows(state, snap, [t], audit.pending, core)
  }
  assert.deepEqual(audit, before)
  return state
}
test('stop windows use the frozen map prediction and prior service day even on a loop', () => {
  const state = run(115, [
    [1090, 2],
    [1100, 2],
    [1130, 3],
    [1140, 3],
  ])
  assert.equal(state.history[0].id, '20261227|T·x|A|3')
  const s = stopWindowReport(state)
  assert.equal(s.n, 1)
  assert.equal(s.width, 30)
  assert.equal(s.inside, 1)
  assert.equal(s.lines[0].inside, 1)
  assert.equal(s.inputs[0].key, 'schedule')
})
test('report uncertainty and strict 15-second boundaries are retained in both directions', () => {
  for (const [eta, key] of [
    [84, 'early'],
    [85, 'unknown'],
    [115, 'inside'],
    [145, 'unknown'],
    [146, 'late'],
  ]) {
    const s = stopWindowReport(
      run(eta, [
        [1100, 2],
        [1130, 3],
      ]),
    )
    assert.equal(s[key], 1)
    assert.equal(s.gap, Math.max(0, 100 - eta, eta - 130))
  }
})
test('missing, cancelled, skipped, stale, future and nonconsecutive reports cannot create a window', () => {
  for (const rows of [
    [
      [1100, 2],
      [1120, null],
      [1130, 3],
    ],
    [
      [1100, 1],
      [1130, 3],
    ],
    [
      [1100, 2],
      [1161, 3],
    ],
    ...[
      { cancelled: true },
      { at: 1131 },
      { at: 1050 },
      { stopped: false },
      { times: [[3, 1130, 1130, 30, true]] },
    ].map((extra) => [
      [1100, 2],
      [1130, 3, extra],
    ]),
  ])
    assert.equal(run(115, rows).history.length, 0)
  assert.equal(
    run(
      150,
      [
        [1100, 2],
        [1130, 3],
      ],
      1040001,
    ).history.length,
    0,
  )
  assert.equal(
    run(
      150,
      [
        [1100, 2],
        [1130, 3],
      ],
      1040000,
    ).history.length,
    1,
  )
})
test('a restart, repeated snapshot or regressing vehicle sequence cannot score the same forecast twice', () => {
  const first = run(115, [
    [1100, 2],
    [1130, 3],
    [1140, 2],
    [1170, 3],
  ])
  assert.equal(first.history.length, 1)
  const state = JSON.parse(JSON.stringify(first))
  for (const [at, seq] of [
    [1170, 3],
    [1180, 2],
    [1210, 3],
  ]) {
    observeStopWindows(
      state,
      { at, received: at, trips: { [key]: { at, seq, stopped: true } } },
      [t],
      { [first.history[0].id]: { issued: 1000000, expected: 1115000 } },
      core,
    )
  }
  assert.deepEqual(state.history, first.history)
})
