import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { asOf, frames, metroAt, tokyoAt, tokyoFiles } from '../scripts/replay.mjs'
const core = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync('public/rail.wasm'))).exports
const frame = (at, received, station) => ({ at, received, rows: [{ id: 'R', kind: 'TRA', station }] })
test('snapshot selection and model learning share a receipt cutoff down to the millisecond', () => {
  const items = [frame(50000, undefined, '1'), frame(100000, 157000, '2'), frame(180000, 179000, '3')]
  const before = asOf(items, 156999, 120000, core)
  assert.equal(before.snap.at, 50000)
  assert.equal(before.next, 157000)
  assert.equal(before.model.samples, 0)
  assert.equal(before.legacy, 1)
  const at = asOf(items, 157000, 120000, core)
  assert.equal(at.snap.at, 100000)
  assert.equal(at.previous, 50000)
  assert.equal(at.next, 180000)
  assert.equal(at.model.samples, 1)
  assert.equal(asOf(items, 179999, 120000, core).model.samples, 1)
  assert.equal(asOf(items, 180000, 120000, core).model.samples, 2)
  assert.equal(asOf(items, 300001, 120000, core).snap, undefined)
  assert.deepEqual(asOf(items, 156999, 120000, core).model, before.model)
})
function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twrail-replay-'))
  t.after(() => {
    for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name))
    fs.rmdirSync(dir)
  })
  return dir
}
test('replay reads large frames in either direction without splitting UTF-8 station names', (t) => {
  const file = path.join(directory(t), 'day.jsonl')
  const rows = [
    { id: 1, name: '臺北' },
    { id: 2, name: '大阪'.repeat(20) },
    { id: 3, name: '新宿' },
  ]
  for (const suffix of ['', '\n']) {
    fs.writeFileSync(file, rows.map((x) => JSON.stringify(x)).join('\r\n') + suffix)
    assert.deepEqual([...frames(file, false, 13)], rows)
    assert.deepEqual([...frames(file, true, 13)], rows.slice().reverse())
  }
})
test('metro replay uses the last received trip set and discards stale positions', (t) => {
  const file = path.join(directory(t), 'metro.jsonl')
  fs.writeFileSync(
    file,
    [
      { at: 10000, trips: ['old'] },
      { at: 40000, trips: ['new'] },
    ]
      .map((x) => JSON.stringify(x))
      .join('\n') + '\n',
  )
  assert.equal(metroAt(file, 9999), undefined)
  assert.deepEqual(metroAt(file, 39999).trips, ['old'])
  assert.deepEqual(metroAt(file, 40000).trips, ['new'])
  assert.equal(metroAt(file, 160001), undefined)
})
test('Tokyo replay distinguishes updates within a minute and keeps the matching learned state', (t) => {
  const dir = directory(t)
  const store = (key, stamp, n, version = 'A') =>
    fs.writeFileSync(
      path.join(dir, 'toei-' + key + '.json.gz'),
      gzipSync(JSON.stringify({ at: 600, received: 600, receivedMs: stamp, version, stats: { n } })),
    )
  store('10', undefined, 1)
  store('10-618400', 618400, 2)
  store('10-647800', 647800, 3)
  store('10-649800', 649800, 4, 'B')
  assert.equal(tokyoFiles(dir).length, 4)
  assert.equal(tokyoAt(dir, 600999, 'A').snap, undefined)
  assert.equal(tokyoAt(dir, 618399, 'A').snap.stats.n, 1)
  assert.equal(tokyoAt(dir, 618400, 'A').snap.stats.n, 2)
  assert.equal(tokyoAt(dir, 618400, 'A').next, 647800)
  assert.equal(tokyoAt(dir, 650000, 'A').snap.stats.n, 3)
  assert.equal(tokyoAt(dir, 780001, 'A').snap, undefined)
})
