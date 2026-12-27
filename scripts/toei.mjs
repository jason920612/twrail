import fs from 'node:fs'
import { gzipSync, gunzipSync } from 'node:zlib'
import gtfs from 'gtfs-realtime-bindings'
import { url, readFeed, timetable, operatingDay } from './toei-static.mjs'
import { updateTrip, scoreToei, reportToei } from '../src/toei.js'

const archive = 'local/toei.zip',
  state = 'local/toei-model.json'
const root = 'https://api-public.odpt.org/api/v4/gtfs/realtime/toei_odpt_train_'
let feed,
  snap,
  issue = '',
  busy
const audit = fs.existsSync(state)
  ? JSON.parse(fs.readFileSync(state))
  : { at: 0, pending: {}, history: [], bias: {} }
async function bytes(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw Error('HTTP ' + res.status)
  return new Uint8Array(await res.arrayBuffer())
}
let retry = 0
async function schedules() {
  if (!feed && fs.existsSync(archive)) {
    try {
      feed = readFeed(fs.readFileSync(archive))
    } catch {}
  }
  if (Date.now() < retry) return
  if (feed && Date.now() - fs.statSync(archive).mtimeMs < 86400000) return
  retry = Date.now() + 3600000
  const data = await bytes(url)
  const candidate = readFeed(data)
  fs.writeFileSync(archive + '.tmp', data)
  fs.renameSync(archive + '.tmp', archive)
  feed = candidate
}
export function decodeToei(updates, vehicles, now) {
  const decode = (data) => gtfs.transit_realtime.FeedMessage.decode(data).toJSON()
  const u = decode(updates),
    v = vehicles ? decode(vehicles) : null
  const at = +u.header.timestamp
  if (!at || at > now + 5 || now - at > 180) throw Error('都營動態資料過期')
  const trips = {}
  const key = (t) => t.startDate + '/T·' + t.tripId
  for (const { tripUpdate: r } of u.entity || []) {
    if (!r?.trip?.tripId) continue
    trips[key(r.trip)] = {
      cancelled: r.trip.scheduleRelationship === 'CANCELED',
      times: (r.stopTimeUpdate || []).map((x) => [
        x.stopSequence,
        +x.arrival?.time || 0,
        +x.departure?.time || 0,
        x.arrival?.uncertainty ?? null,
        x.scheduleRelationship === 'SKIPPED',
        x.departure?.uncertainty ?? null,
      ]),
    }
  }
  for (const { vehicle: r } of v?.entity || []) {
    if (!r?.trip?.tripId || !r.timestamp || +r.timestamp > now + 5 || now - r.timestamp > 180) continue
    const t = (trips[key(r.trip)] ??= { times: [] })
    t.at = +r.timestamp
    t.seq = r.currentStopSequence
    t.stopped = r.currentStatus === 'STOPPED_AT'
    if (r.position) t.point = [r.position.longitude, r.position.latitude]
  }
  return { at, trips, received: now }
}
function past(sec) {
  for (let i = 0; i <= 3; i++) {
    const path = 'local/toei-' + (Math.floor(sec / 60) - i) + '.json.gz'
    if (!fs.existsSync(path)) continue
    const x = JSON.parse(gunzipSync(fs.readFileSync(path)))
    if (x.version && feed.info.feed_version !== x.version) continue
    if (x.received <= sec && x.at <= sec && sec - x.at <= 180) return x
  }
}
function build(when, latest, core, learn = false) {
  const midnight = Math.floor((when + 32400000) / 86400000) * 86400 - 32400
  const base = timetable(feed, when)
  const trips = base.map((t) => updateTrip(t, latest, midnight, learn ? audit : null, core)).filter(Boolean)
  return { trips, midnight }
}
export function refreshToei(core, route) {
  if (busy) return busy
  busy = (async () => {
    try {
      await schedules()
      const [u, v] = await Promise.all([
        bytes(root + 'trip_update'),
        bytes(root + 'vehicle').catch(() => null),
      ])
      const now = Math.floor(Date.now() / 1000)
      const current = decodeToei(u, v, now)
      issue = ''
      if (snap?.at >= current.at) return
      current.version = feed.info.feed_version
      snap = current
      const path = 'local/toei-' + Math.floor(now / 60) + '.json.gz'
      if (!fs.existsSync(path)) fs.writeFileSync(path, gzipSync(JSON.stringify(current)))
      const { trips, midnight } = build(now * 1000, current, core, true)
      scoreToei(audit, trips, current, midnight, core, now, route)
      fs.writeFileSync(state + '.tmp', JSON.stringify(audit))
      fs.renameSync(state + '.tmp', state)
    } catch (e) {
      issue = '都營動態暫時無法更新'
    }
  })().finally(() => {
    busy = null
  })
  return busy
}
export async function tokyoData(when, core, replay = false) {
  if (!feed) await busy
  if (!feed) throw Error('東京班表尚未取得')
  const live = !replay && Math.abs(Date.now() - when) < 90000
  const current = live ? (snap && when / 1000 - snap.at < 180 ? snap : null) : past(when / 1000)
  const { trips } = build(when, current, core, live)
  return {
    tokyo: true,
    trains: trips,
    day: operatingDay(when),
    model: { sections: {}, version: 1, samples: audit.history.length, tests: 0, mae: 0 },
    toeiStats: reportToei(audit),
    fares: feed.fares,
    version: feed.info.feed_version,
    snap: { at: current?.at * 1000 || 0, issue: !trips.length ? '該日期未涵蓋於班表' : live ? issue : '' },
  }
}
