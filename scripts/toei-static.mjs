import { unzipSync, strFromU8 } from 'fflate'
import { parse } from 'csv-parse/sync'
export const url = 'https://api-public.odpt.org/api/v4/files/Toei/data/Toei-Train-GTFS.zip'
export const sid = (id) => 'JT' + id
export function readFeed(bytes) {
  const zip = unzipSync(bytes)
  const rows = (name) =>
    parse(strFromU8(zip[name + '.txt']), { columns: true, bom: true, skip_empty_lines: true })
  const routes = Object.fromEntries(
    rows('routes').map((r) => [
      r.route_id,
      {
        line: '都營 · ' + r.route_long_name,
        routeType: +r.route_type,
        color: '#' + (r.route_color || (+r.route_id === 5 ? 'e66ca6' : '5ad597')),
      },
    ]),
  )
  const times = Object.groupBy(rows('stop_times'), (x) => x.trip_id)
  const seconds = (s) => s.split(':').reduce((n, x) => 60 * n + Number(x), 0)
  const trips = rows('trips')
    .map((t) => {
      const id = t.trip_id,
        number = +t.route_id
      const all = times[id].sort((a, b) => a.stop_sequence - b.stop_sequence)
      const calls = all
        .filter(
          (r) => r.arrival_time && r.departure_time && (r.pickup_type !== '1' || r.drop_off_type !== '1'),
        )
        .map((r) => [
          sid(r.stop_id),
          seconds(r.arrival_time),
          seconds(r.departure_time),
          +r.stop_sequence,
          +r.pickup_type,
          +r.drop_off_type,
        ])
      return {
        id: 'T·' + id,
        trainNo: t.trip_short_name?.trim() || undefined,
        service: t.service_id,
        number,
        direction: t.direction_id === '' ? null : +t.direction_id,
        toei: true,
        ...routes[t.route_id],
        kind:
          number === 6
            ? '都電'
            : number === 5
              ? '舎人線'
              : calls.length < all.length
                ? '都營快車'
                : '都營地下鐵',
        cars: [0, 8, 8, 10, 8, 5, 1][number],
        dest: t.trip_headsign,
        calls,
      }
    })
    .filter((t) => t.calls.length >= 2)
  const attrs = Object.fromEntries(rows('fare_attributes').map((x) => [x.fare_id, +x.price]))
  const fares = Object.fromEntries(
    rows('fare_rules').map((x) => [x.origin_id + '-' + x.destination_id, attrs[x.fare_id]]),
  )
  const stations = rows('stops')
  return {
    routes,
    stations,
    fares,
    trips,
    info: rows('feed_info')[0],
    calendar: rows('calendar'),
    exceptions: rows('calendar_dates'),
  }
}
const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
export function services(feed, day) {
  const weekday =
    days[new Date(day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6) + 'T00:00:00Z').getUTCDay()]
  const ids = new Set(
    feed.calendar
      .filter((r) => r.start_date <= day && day <= r.end_date && r[weekday] === '1')
      .map((r) => r.service_id),
  )
  for (const x of feed.exceptions)
    if (x.date === day) {
      if (x.exception_type === '1') ids.add(x.service_id)
      if (x.exception_type === '2') ids.delete(x.service_id)
    }
  return ids
}
export const operatingDay = (time) =>
  new Date(time + 32400000).toISOString().slice(0, 10).replaceAll('-', '')
export function timetable(feed, when) {
  const day = operatingDay(when),
    previous = operatingDay(when - 86400000)
  const ids = services(feed, day),
    prior = services(feed, previous)
  const runs = []
  for (const t of feed.trips) {
    if (ids.has(t.service)) runs.push({ ...t, day })
    if (prior.has(t.service) && t.calls.at(-1)[2] >= 86400)
      runs.push({
        ...t,
        day: previous,
        id: t.id + '⁻',
        calls: t.calls.map(([s, a, d, ...rest]) => [s, a - 86400, d - 86400, ...rest]),
      })
  }
  return runs
}
