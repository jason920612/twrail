import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { newBuffers, bufferProfile, learnBuffers, bufferReport } from './metro-buffers.js'
import { newMetroSpans, updateMetroSpans, applyMetroSpan } from './metro-spans.js'
import { plans, timingBuffer } from './planner.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync('public/rail.wasm'))).exports
const at = (s) => Date.parse('2026-12-27T00:00:00+08:00') + s * 1000
test('separate upper and lower errors require enough prior reports and age out', () => {
  const m = newBuffers()
  const add = (delta, n) =>
    learnBuffers(
      m,
      Array.from({ length: n }, () => ({ i: 1, delta })),
    )
  add(-90, 1)
  add(-25, 18)
  add(50, 20)
  assert.deepEqual(bufferProfile(m), {})
  add(90, 1)
  assert.deepEqual(bufferProfile(m)[1], { late: 50, early: 25 })
  add(0, 200)
  assert.deepEqual(bufferProfile(m)[1], { late: 0, early: 0 })
})
test('directional allowances change robust transfer ranking without shifting trains', () => {
  const state = newMetroSpans()
  state.buffers = newBuffers()
  state.buffers.errors[1] = Array.from({ length: 40 }, (_, i) => (i % 2 ? -25 : 50))
  const train = (id, calls) => ({ id, metro: true, kind: '北捷', margins: [0, 15, 30], calls })
  const feeder = train('a', [
    ['O', 100, 120],
    ['X', 200, 220],
    ['Z', 300, 320],
  ])
  const trains = [
    feeder,
    train('b', [
      ['Q', 100, 120],
      ['X', 225, 245],
      ['D', 330, 330],
    ]),
    train('c', [
      ['P', 100, 120],
      ['X', 270, 290],
      ['D', 390, 390],
    ]),
  ]
  const best = () => plans(trains, 'O', 'D', 105, () => ({ len: 1000 }), core, 0, true)[0].legs[1]
  assert.equal(best().id, 'b')
  updateMetroSpans(state, trains, at(105), core)
  state.buffers.errors[1].fill(0)
  for (const t of trains) applyMetroSpan(state, t, at(100))
  assert.equal(timingBuffer(feeder, 1), 50)
  assert.equal(timingBuffer(feeder, 1, true), 25)
  assert.equal(timingBuffer(feeder, 2), 30)
  assert.equal(feeder.calls[1][1], 200)
  assert.equal(best().id, 'c')
  assert.equal(best().connection.reserve, 75)
  updateMetroSpans(
    state,
    [
      train('a', [
        ['X', 240, 260],
        ['Z', 340, 340],
      ]),
    ],
    at(245),
    core,
  )
  assert.deepEqual(bufferReport(state.buffers.history), {
    n: 1,
    late: { before: 1, after: 0, extra: 35 },
    early: { before: 0, after: 0, extra: 10 },
  })
})
