import test from 'node:test'
import assert from 'node:assert/strict'
import { trainLabel, trainIdentity, matchesTrain } from './train-identity.js'
import { matchNumbers } from '../scripts/toei-numbers.mjs'

test('published numbers retain leading zeroes and suffixes without network keys', () => {
  assert.equal(trainLabel({ id: 123 }), '台鐵 123')
  assert.equal(trainLabel({ id: '123⁻' }), '台鐵 123（前日）')
  const hsr = { id: 'H0108', hsr: true }
  assert.equal(trainLabel(hsr), '台灣高鐵 0108')
  assert.ok(matchesTrain(hsr, '臺灣高鐵０１０８'))
  assert.ok(matchesTrain(hsr, '高速鐵路'))
  assert.equal(trainLabel({ id: 'W·437M' }), 'JR西日本 437M')
  assert.equal(trainLabel({ id: '123C', jrService: '普通' }), 'JR西日本 123C')
  const t = { id: 'T·10312', toei: true, trainNo: '0501T' }
  assert.equal(trainLabel(t), '都營 0501T')
  assert.equal(trainIdentity(t).company, '東京都交通局')
  assert.ok(matchesTrain(t, '東京都交通局 0501t'))
})
test('distinguish replacement identifiers and fictional runs', () => {
  assert.equal(trainLabel({ id: 'T·123', toei: true }), '都營 GTFS 123')
  assert.equal(trainLabel({ id: 'T·123', toei: true, trainNo: 'ODPT0123' }), '都電 代碼 ODPT0123')
  assert.equal(trainLabel({ id: 'O·12', metro: true }), '台北捷運 暫編 O·12')
  assert.equal(
    trainLabel({ id: '模13·1A', simulation: true, line: '東海旅客鉄道 · 東海道新幹線' }),
    'JR東海 模擬 13·1A',
  )
  assert.equal(trainLabel({ id: 'S23', operator: '自營' }), '自營鐵路 模擬 S23')
})
test('Tokyo joins require unique trips in both feeds, day, line and every timed stop', () => {
  const row = {
    'odpt:railway': 'odpt.Railway:Toei.Asakusa',
    'odpt:calendar': 'odpt.Calendar:Weekday',
    'odpt:trainNumber': '005T',
    'odpt:trainTimetableObject': [
      { 'odpt:departureStation': 'a', 'odpt:departureTime': '23:57' },
      { 'odpt:arrivalStation': 'b', 'odpt:departureTime': '00:01' },
      { 'odpt:arrivalStation': 'c', 'odpt:arrivalTime': '00:04', 'odpt:platformNumber': '2' },
    ],
  }
  const stations = ['a', 'b', 'c'].map((x) => ({ 'owl:sameAs': x, 'odpt:stationCode': 'A-' + x }))
  const trip = {
    id: 'T·333',
    number: 1,
    service: 'W',
    calls: [
      ['JTa', 86220, 86220],
      ['JTb', 86445, 86460],
      ['JTc', 86640, 86640, 5],
    ],
  }
  const feed = {
    calendar: [
      {
        service_id: 'W',
        monday: 1,
        tuesday: 1,
        wednesday: 1,
        thursday: 1,
        friday: 1,
        saturday: 0,
        sunday: 0,
      },
    ],
    stations: ['a', 'b', 'c'].map((x) => ({ stop_id: x, stop_code: 'A-' + x })),
    trips: [trip],
  }
  const platforms = {}
  assert.deepEqual(matchNumbers(feed, stations, [row], platforms), { 'T·333': '005T' })
  assert.deepEqual(platforms, { 'T·333': { 5: '2' } })
  for (const change of [
    { 'odpt:calendar': 'odpt.Calendar:Holiday' },
    { 'odpt:railway': 'odpt.Railway:Toei.Mita' },
  ])
    assert.deepEqual(matchNumbers(feed, stations, [{ ...row, ...change }]), {})
  assert.deepEqual(matchNumbers(feed, stations, [row, { ...row, 'odpt:trainNumber': '007T' }]), {})
  assert.deepEqual(matchNumbers({ ...feed, trips: [trip, { ...trip, id: 'T·334' }] }, stations, [row]), {})
  trip.calls[1][2] += 60
  assert.deepEqual(matchNumbers(feed, stations, [row]), {})
})
