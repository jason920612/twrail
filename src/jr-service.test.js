import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildTrips, geometry, locate, plans } from './engine.js'
import { serviceClass } from './jr-service.js'
import { samples, parseProfile } from '../scripts/jr-patterns.mjs'
import { fresh } from './model.js'
import { newWindows, updateWindows } from './jr-window.js'
import { corridors } from './japan.js'
const net = JSON.parse(readFileSync('public/network.json'))
const route = geometry(net)
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
const path = net.lines[corridors.kyoto].slice(1, 9)
const patterns = { '1special': { spans: [{ path, seconds: 720, dwell: 60 }] } }
const at = Date.parse('2026-12-27T10:00:00+09:00')
const train = { id: 'R', jrService: '新快速', kind: '快速', line: corridors.kyoto, dir: 1, dest: '大阪' }
const make = (s, sec = 0, props = {}) => {
  const now = at + 1000 * sec
  const snap = { at: now, rows: [{ ...train, at: now, station: s, a: s, ...props }], patterns }
  const trips = buildTrips({ model: fresh(), snap }, true, net, route, core)
  return { snap, trips }
}
test('JR references must match service day, direction, route and class', () => {
  const links = samples(
    '<td class="hour">13</td><a href="/train-timetable/444?date=20261227"><div><span class="train-type">新</span></div><span class="destination">姫</span></a></tr>',
    '20261227',
  )
  assert.equal(links.special, 'train-timetable/444')
  assert.equal(serviceClass({ displayType: 'A新快○' }), '新快速')
  assert.equal(serviceClass({ displayType: '関空紀州' }), '関空・紀州路快速')
  const html =
    '列車種別<td>新快速</td></tr><tbody class="time-details">' +
    net.lines[corridors.kyoto]
      .slice(1, 18)
      .map(
        (s, i) =>
          '<tr><td class="cell-fixed">' +
          net.stops[s].name +
          '</td><td>' +
          ({ 0: '13:00発', 7: '13:12着13:13発', 16: '13:35着13:36発' }[i] || 'レ') +
          '</td></tr>',
      )
      .join('') +
    '</tbody>'
  assert.equal(parseProfile(html, net, 1, 'special'), undefined)
  const valid = html.replace(
    '</tbody>',
    net.lines[corridors.kyoto]
      .slice(18, 19)
      .map(
        (s, i) =>
          '<tr><td class="cell-fixed">' + net.stops[s].name + '</td><td>' + '13:39着' + '</td></tr>',
      )
      .join('') + '</tbody>',
  )
  assert.deepEqual(parseProfile(valid, net, 1, 'special')[0], patterns['1special'].spans[0])
  assert.equal(parseProfile(valid, net, -1, 'special'), undefined)
  assert.equal(parseProfile(valid, net, 1, 'rapid'), undefined)
})
test('express legs retain all track sections and omit pass-through stations from passenger plans', () => {
  const { trips } = make('0402')
  const t = trips[0]
  assert.equal(t.calls[1][0], '0408')
  assert.equal(t.calls[1][1] - t.calls[0][2], Math.max(720, Math.ceil(route('0402', '0408').len / 30)))
  assert.equal(locate(t, 36360, route, core).path.sections.length, 7)
  assert.equal(plans(trips, '0402', '0404', 36000, route, core).length, 0)
  assert.equal(plans(trips, '0404', '0408', 36000, route, core).length, 0)
  assert.equal(plans(trips, '0402', '0408', 36000, route, core).length, 1)
  assert.equal(make('0402', 0, { jrService: '普通' }).trips[0].calls[1][0], '0404')
  assert.equal(make('0402', 0, { dest: '長岡京' }).trips[0].calls[1][0], '0404')
})
test('pass reports advance an express forecast without closing the arrival window', () => {
  const state = newWindows()
  for (const [s, time] of [
    ['0407', 0],
    ['0461', 60],
    ['0408', 120],
  ]) {
    const { snap, trips } = make(s, time)
    updateWindows(state, snap, trips, route, core, snap.at)
    if (time < 120) {
      assert.equal(state.pending.R.at, at)
      assert.equal(state.pending.R.last, snap.at)
      assert.equal(state.history.length, 0)
      const v = locate(trips[0], 36000 + time, route, core)
      assert.ok(v.speed > 0)
      assert.ok(Math.abs(v.d - route('0402', s).len) < 80)
    }
  }
  assert.equal(state.history.length, 1)
  assert.equal(state.history[0].width, 60000)
})
test('learned express shift matches the live estimate and preserves the reported position', () => {
  const state = newWindows()
  const { snap, trips } = make('0407')
  const original = locate(trips[0], 36000, route, core)
  updateWindows(state, snap, trips, route, core, at)
  const group = state.groups[state.pending.R.key]
  group.n = 20
  group.raw = 1000
  group.weights = group.weights.map((_, i) => Number(i === 60))
  const local = state.sections[state.pending.R.sectionKey]
  local.weights = group.weights.slice()
  local.n = 20
  state.pending = {}
  state.at = 0
  updateWindows(state, snap, trips, route, core, at)
  const adjusted = buildTrips({ model: fresh(), snap }, true, net, route, core)[0]
  assert.ok(adjusted.windowShift > 0)
  assert.equal((adjusted.calls[1][1] - 36000) * 1000 + at, snap.rows[0].window.expected)
  assert.ok(Math.abs(locate(adjusted, 36000, route, core).d - original.d) < 50)
})
