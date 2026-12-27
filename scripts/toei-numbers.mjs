import fs from 'node:fs'
import { sid } from './toei-static.mjs'

const cache = 'local/toei-numbers.json'
const railways = ['', 'Asakusa', 'Mita', 'Shinjuku', 'Oedo', 'NipporiToneri', 'Arakawa']
const calendars = {
  1111100: 'Weekday',
  '0000011': 'SaturdayHoliday',
  '0000010': 'Saturday',
  '0000001': 'Holiday',
}
const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const minute = (s) => Math.floor(s / 60) % 1440

// Use every departure and the final arrival, including repeated stops on loops.
// ODPT wraps at midnight while GTFS can use hours >= 24.
function signature(railway, calendar, calls) {
  if (!railway || !calendar || !calls?.length || calls.some(([s, m]) => !s || !Number.isFinite(m))) return
  return [railway, calendar, ...calls.map(([s, m]) => s + '/' + m)].join('|')
}
function unique(map, key, value) {
  if (key) map.set(key, map.has(key) ? null : value)
}

export function matchNumbers(feed, stations, schedules, platforms = {}) {
  const codes = new Map(stations.map((s) => [s['owl:sameAs'], s['odpt:stationCode']]))
  const stops = new Map(feed.stations.map((s) => [sid(s.stop_id), s.stop_code]))
  const services = new Map(
    feed.calendar.map((c) => [c.service_id, calendars[days.map((d) => c[d]).join('')]]),
  )
  const numbers = new Map(),
    trips = new Map()
  for (const row of schedules) {
    const calls = row['odpt:trainTimetableObject']?.map((o, i, all) => {
      const end = i === all.length - 1
      const station = codes.get(o['odpt:departureStation'] || o['odpt:arrivalStation'])
      const time = o[end ? 'odpt:arrivalTime' : 'odpt:departureTime']
      const [h, m] = /^\d{1,2}:\d{2}$/.test(time) ? time.split(':').map(Number) : []
      return [station, (60 * h + m) % 1440]
    })
    unique(numbers, signature(row['odpt:railway'], row['odpt:calendar'], calls), {
      number: row['odpt:trainNumber']?.trim(),
      platforms: row['odpt:trainTimetableObject']?.map((o) => o['odpt:platformNumber']),
    })
  }
  for (const trip of feed.trips) {
    const railway = railways[trip.number],
      service = services.get(trip.service)
    if (!railway || !service) continue
    const calls = trip.calls.map(([s, a, d], i, all) => [
      stops.get(s),
      minute(i === all.length - 1 ? a : d),
    ])
    unique(trips, signature('odpt.Railway:Toei.' + railway, 'odpt.Calendar:' + service, calls), trip)
  }
  const result = {}
  for (const [key, trip] of trips) {
    const entry = numbers.get(key)
    if (!trip || !entry) continue
    if (entry.number) result[trip.id] = entry.number
    entry.platforms.forEach((p, i) => {
      const seq = trip.calls[i][3]
      if (seq != null && /^\d{1,2}[AB]?$/.test(p)) (platforms[trip.id] ??= {})[seq] = String(p)
    })
  }
  return result
}

async function rows(type, params) {
  const url = new URL('https://api-public.odpt.org/api/v4/odpt:' + type)
  url.search = new URLSearchParams(params)
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw Error('ODPT ' + res.status)
  const data = await res.json()
  if (!Array.isArray(data) || data.length >= 1000) throw Error('ODPT 資料可能不完整')
  return data
}

async function download(feed) {
  const stations = await rows('Station', { 'odpt:operator': 'odpt.Operator:Toei' })
  const schedules = []
  // Partition by line and service day to stay below ODPT's 1,000-row response limit.
  for (const line of railways.slice(1)) {
    const days = line === 'Arakawa' ? ['Weekday', 'Saturday', 'Holiday'] : ['Weekday', 'SaturdayHoliday']
    const groups = await Promise.all(
      days.map((day) =>
        rows('TrainTimetable', {
          'odpt:railway': 'odpt.Railway:Toei.' + line,
          'odpt:calendar': 'odpt.Calendar:' + day,
        }),
      ),
    )
    schedules.push(...groups.flat())
  }
  const platforms = {}
  return { numbers: matchNumbers(feed, stations, schedules, platforms), platforms }
}

let pending,
  loaded,
  retry = 0
export function syncNumbers(feed) {
  if (loaded === feed || pending || Date.now() < retry) return
  const version = [feed.info.feed_version, feed.info.feed_start_date, feed.info.feed_end_date].join('/')
  const apply = (numbers, platforms) => {
    for (const trip of feed.trips) if (platforms[trip.id]) trip.platforms = platforms[trip.id]
    for (const trip of feed.trips) if (!trip.trainNo && numbers[trip.id]) trip.trainNo = numbers[trip.id]
    loaded = feed
  }
  if (fs.existsSync(cache)) {
    try {
      const saved = JSON.parse(fs.readFileSync(cache))
      if (saved.version === version && saved.numbers && saved.platforms)
        return apply(saved.numbers, saved.platforms)
    } catch {
      /* Replace an unreadable cache without delaying live positions. */
    }
  }
  pending = download(feed)
    .then(({ numbers, platforms }) => {
      if (!Object.keys(numbers).length) throw Error('無法配對都營車次')
      fs.writeFileSync(cache + '.tmp', JSON.stringify({ version, numbers, platforms }))
      fs.renameSync(cache + '.tmp', cache)
      apply(numbers, platforms)
    })
    .catch(() => {
      retry = Date.now() + 3600000
    })
    .finally(() => {
      pending = null
    })
  return pending
}
