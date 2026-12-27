import fs from 'node:fs'
import { gzipSync } from 'node:zlib'
import { tokyoAt, replayInfo } from './replay.mjs'
import gtfs from 'gtfs-realtime-bindings'
import { url, readFeed, timetable, operatingDay } from './toei-static.mjs'
import { syncNumbers } from './toei-numbers.mjs'
import { updateTrip, scoreToei, reportToei } from '../src/toei.js'
import { newGaps, updateGaps, gapStats, applyGap } from '../src/toei-gap.js'
import { replayStopWindows } from './toei-windows.mjs'
import { observeStopWindows, newStopWindows } from '../src/toei-windows.js'
import { compareToei } from './toei-benchmark.mjs'
import { newTram } from '../src/toei-tram.js'
import { newPaths } from '../src/toei-path.js'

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
function build(when, latest, core, learner) {
  const midnight = Math.floor((when + 32400000) / 86400000) * 86400 - 32400
  const base = timetable(feed, when)
  const trips = base.map((t) => updateTrip(t, latest, midnight, learner, core)).filter(Boolean)
  if (latest?.projections) for (const t of trips) applyGap(t, latest, when)
  return { trips, midnight, base }
}
export function refreshToei(core, route, precision) {
  if (busy) return busy
  busy = (async () => {
    try {
      await schedules()
      syncNumbers(feed)
      if (precision && !audit.windows) {
        audit.windows = audit.at ? replayStopWindows(feed, precision, core, audit.at) : newStopWindows()
      }
      if (!audit.pathModel || !audit.tramModel || !audit.gaps) {
        let seed
        if (audit.at) {
          try {
            seed = compareToei(route, core, null, { feed, until: audit.at })
          } catch {
            // A damaged local archive must not block live ingestion.
          }
        }
        audit.gaps ??= seed?.gaps ?? newGaps()
        audit.pathModel ??= seed?.pathModel ?? newPaths()
        audit.tramModel ??= seed?.tramModel ?? newTram()
      }
      const [u, v] = await Promise.all([
        bytes(root + 'trip_update'),
        bytes(root + 'vehicle').catch(() => null),
      ])
      const receivedMs = Date.now(),
        now = Math.floor(receivedMs / 1000)
      const current = decodeToei(u, v, now)
      issue = ''
      if (snap?.at >= current.at) return
      current.version = feed.info.feed_version
      snap = current
      current.receivedMs = receivedMs
      if (audit.at > current.at) return
      const path = 'local/toei-' + Math.floor(now / 60) + '-' + receivedMs + '.json.gz'

      const { trips, midnight, base } = build(now * 1000, current, core, audit)
      for (const t of trips) {
        const row = current.trips[t.day + '/' + t.id.replace('⁻', '')]
        if (t.pathTrial?.active) row.pathOffsets = t.offsets
        if (t.tramTimes) row.tramTimes = t.tramTimes
      }
      if (audit.at === current.at) {
        if (audit.gaps.version === current.version) current.projections = audit.projections
        return
      }
      current.gapIssuedMs = Date.now()
      current.projections = audit.projections = updateGaps(audit.gaps, current, base, midnight, route, core)
      if (precision) {
        const locked = {
          ...Object.fromEntries(precision.history.slice(-500).map((f) => [f.id, f])),
          ...precision.pending,
        }
        observeStopWindows(audit.windows, current, trips, locked, core)
      }
      scoreToei(audit, trips, current, midnight, core, now, route)
      current.stats = { ...reportToei(audit), gaps: gapStats(audit.gaps) }
      current.legs = audit.legs
      current.transferProfile = audit.transferProfile
      current.bias = Object.fromEntries(
        Object.entries(audit.bias)
          .filter(([, b]) => b.n >= 5 && b.candidateLoss < b.rawLoss && b.misses <= b.rawMisses)
          .map(([k, b]) => [k, { ...b }]),
      )
      fs.writeFileSync(path + '.tmp', gzipSync(JSON.stringify(current)))
      fs.renameSync(path + '.tmp', path)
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
  const history = live ? null : tokyoAt('local', when, feed.info.feed_version)
  const current = live
    ? snap && when / 1000 - snap.at < 180
      ? snap
      : null
    : when <= Date.now()
      ? history.snap
      : null
  const { trips } = build(
    when,
    current,
    core,
    live ? { ...audit, pathModel: null, tramModel: null } : current,
  )
  const stats = live ? { ...reportToei(audit), gaps: gapStats(audit.gaps) } : current?.stats
  return {
    tokyo: true,
    trains: trips,
    day: operatingDay(when),
    model: { sections: {}, version: 1, samples: stats?.n || 0, tests: 0, mae: 0 },
    toeiStats: stats,
    replay: live
      ? undefined
      : replayInfo(
          when,
          current
            ? { at: current.at * 1000, received: current.receivedMs ?? current.received * 1000 }
            : null,
          { ...history, legacy: current && !current.receivedMs ? 1 : 0 },
        ),
    fares: feed.fares,
    version: feed.info.feed_version,
    snap: { at: current?.at * 1000 || 0, issue: !trips.length ? '該日期未涵蓋於班表' : live ? issue : '' },
  }
}
