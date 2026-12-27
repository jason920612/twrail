import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseTRA, parseToeiAlerts, selectNotices } from '../scripts/notices.mjs'
import { noticeIndex } from './notices.js'
import { geometry, plans } from './engine.js'
const net = JSON.parse(readFileSync('public/network.json'))
const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync('public/rail.wasm'))).exports
function html(status, row = '') {
  const dl = (name, state, cells) =>
    '<dl class="now_status"><dt>' +
    name +
    '</dt><dd></dd><label>' +
    state +
    '</label></dl><table>' +
    cells +
    '</table>'
  return (
    dl('西部幹線', status, row) +
    Array.from({ length: 11 }, (_, i) => dl('其他' + i, '全線正常運行', '')).join('')
  )
}
test('TRA notices map only the named section, including passing services in either direction', () => {
  assert.throws(() => parseTRA('unavailable'))
  assert.equal(parseTRA(html('全線正常運行')).items.length, 0)
  const { items } = parseTRA(
    html('列車延誤', '<tr><td>今日</td><td>台北站至板橋站</td><td>測試</td><td>未知</td></tr>'),
  )
  const route = geometry(net)
  const train = {
    id: 'A',
    kind: '自強',
    calls: [
      ['0990', 0, 10],
      ['1000', 100, 120],
      ['1020', 340, 350],
      ['1040', 510, 550],
    ],
  }
  const reverse = { ...train, calls: train.calls.slice().reverse() }
  const index = noticeIndex(items, net, route, [train, reverse])
  assert.equal(index.paths.length, 2)
  assert.equal(index.forTrain(train).segment(0, 1).length, 0)
  assert.equal(index.forTrain(reverse).segment(1, 2).length, 1)
  assert.equal(index.forTrain(train).segment(1, 2).length, 1)
  assert.equal(index.forTrain(train).segment(2, 3).length, 0)
  assert.equal(index.forTrain({ ...train, hsr: true }).all.length, 0)
  route.notices = index
  assert.equal(plans([train], '1000', '1020', 0, route, core)[0].exposure, 1)
  assert.equal(plans([train], '1020', '1040', 0, route, core)[0].exposure, 0)
})
test('Toei scopes trip suspension to its service date and direction, never to a whole line by inference', () => {
  const now = 1700000000000
  const feed = {
    header: { timestamp: String(now / 1000) },
    entity: [
      {
        alert: {
          effect: 'NO_SERVICE',
          informedEntity: [{ routeId: '3', directionId: 0, trip: { tripId: 'X', startDate: '20261227' } }],
          headerText: { translation: [{ language: 'ja', text: 'テスト' }] },
          activePeriod: [{ start: now / 1000, end: now / 1000 + 60 }],
        },
      },
    ],
  }
  const snap = { ...parseToeiAlerts(feed, now), received: now }
  assert.equal(selectNotices(snap, now - 1).unavailable, true)
  assert.equal(selectNotices(snap, now).items.length, 1)
  assert.equal(selectNotices(snap, now + 60000).items.length, 0)
  assert.ok(selectNotices(snap, now + 360001).unavailable)
  assert.throws(() => parseToeiAlerts(feed, now + 360001))
  const t = {
    id: 'T·X',
    day: '20261227',
    toei: true,
    kind: '都營地下鐵',
    direction: 0,
    number: 3,
    calls: [
      ['JT301', 0, 60, 1],
      ['JT302', 180, 200, 2],
    ],
  }
  const route = geometry(net)
  route.notices = noticeIndex(snap.items, net, route, [t])
  assert.equal(plans([t], 'JT301', 'JT302', 0, route, core).length, 0)
  assert.equal(route.notices.forTrain({ ...t, direction: 1 }).cancelled, false)
  assert.equal(route.notices.forTrain({ ...t, day: '20261228' }).cancelled, false)
  const scoped = { ...snap.items[0], selectors: [{ route: '3', stop: 'JT302' }] }
  route.notices = noticeIndex([scoped], net, route, [t])
  assert.equal(route.notices.stations.length, 1)
  assert.equal(plans([t], 'JT301', 'JT302', 0, route, core).length, 1)
})
test('Robust itineraries keep unaffected alternatives when an earlier feeder has a notice', () => {
  const route = geometry(net)
  const t = {
    id: 'T·X',
    toei: true,
    kind: '都營地下鐵',
    number: 3,
    calls: [
      ['JT301', 0, 10, 1],
      ['JT302', 90, 100, 2],
    ],
  }
  const s = {
    ...t,
    id: 'T·Y',
    calls: [
      ['JT301', 30, 50, 1],
      ['JT302', 150, 170, 2],
    ],
  }
  const u = {
    ...t,
    id: 'T·Z',
    calls: [
      ['JT302', 600, 610, 1],
      ['JT303', 790, 820, 2],
    ],
  }
  const trips = [t, s, u]
  route.notices = noticeIndex(
    [{ level: 2, title: '測試', effect: 'SIGNIFICANT_DELAYS', selectors: [{ trip: 'T·X' }] }],
    net,
    route,
    trips,
  )
  const first = (robust) => plans(trips, 'JT301', 'JT303', 0, route, core, 120, robust)[0]
  assert.equal(first(false).legs[0].id, t.id)
  assert.equal(first(true).legs[0].id, s.id)
  assert.equal(first(true).exposure, 0)
})
