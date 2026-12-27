import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { observeTransfers, transferProfile, transferReport } from './toei-connections.js'
import { plans, passengerArrival, timingBuffer } from './planner.js'
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports

const feeder = {
  toei: true,
  id: 'T·A',
  day: '20261227',
  line: '都電',
  number: 6,
  reportSequence: 1,
  sourceSecond: 100,
  transferProfile: { late: 155, early: 12 },
  calls: [
    ['JT601', 90, 110, 1],
    ['JT602', 160, 320, 2],
    ['JT603', 550, 550, 3],
  ],
  motion: [
    ['JT601', 90, 110],
    ['JT602', 260, 330],
    ['JT603', 550, 550],
  ],
  margins: [30, 60, 60],
  departureMargins: [60, 60, 60],
}
test('Toei transfer risk uses frozen estimates and separate directional revision tails', () => {
  const samples = Array.from({ length: 30 }, () => ({ seconds: 155, buffer: 60, base: 60 }))
  const audit = { transferSamples: { 6: { late: samples, early: samples.slice(0, 29) } } }
  const profile = transferProfile(audit.transferSamples)
  assert.deepEqual(profile[6], { late: 155 })
  const push = (at, seq, event) =>
    observeTransfers(audit, feeder, { seq, at }, new Map([[2, event]]), feeder.motion, 0, at, profile[6])
  push(100, 1, [2, 160, 320, 60, false, 60])
  push(120, 1, [2, 160, 320, 60, false, 60])
  push(450, 2, [2, 380, 420, 30, false, 30])
  assert.equal(audit.transferSamples[6].early.length, 29)
  push(510, 3, [2, 380, 420, 30, false, 30])
  push(520, 3, [2, 380, 420, 30, false, 30])
  assert.equal(samples.length, 31)
  assert.deepEqual(samples.at(-1), { seconds: 120, buffer: 155, base: 60 })
  assert.equal(audit.transferSamples[6].early.at(-1).seconds, 0)
  assert.equal(transferReport(audit.transferSamples)[6].late.adjustedMiss, 30)
  assert.deepEqual(audit.transferPending, {})
})
test('Planning uses a later map arrival, keeps the published departure and skips passed stops', () => {
  const route = () => ({ len: 500 })
  const train = (id, dep) => ({
    id,
    kind: '區間',
    calls: [
      ['JT602', dep, dep],
      ['D', dep + 100, dep + 100],
    ],
    margins: [20, 20],
  })
  const trips = [feeder, train('too soon', 300), train('tight', 410), train('safe', 510)]
  const search = (robust) => plans(trips, 'JT601', 'D', 100, route, core, 60, robust)
  assert.equal(passengerArrival(feeder, 1), 260)
  assert.equal(timingBuffer(feeder, 1), 155)
  assert.equal(timingBuffer(feeder, 1, true), 60)
  assert.equal(timingBuffer(feeder, 2), 60)
  assert.equal(search(false)[0].legs[1].id, 'tight')
  const choice = search(true)[0]
  assert.equal(choice.legs[1].id, 'safe')
  assert.equal(choice.legs[0].published, 160)
  assert.equal(choice.legs[1].connection.margin, 15)
  assert.equal(plans([feeder], 'JT602', 'JT603', 321, route, core).length, 0)
  assert.equal(plans([{ ...feeder, reportSequence: 2 }], 'JT601', 'JT602', 100, route, core).length, 0)
  assert.equal(feeder.calls[1][1], 160)
})
