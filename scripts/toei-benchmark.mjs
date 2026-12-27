import fs from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { readFeed, timetable, operatingDay } from './toei-static.mjs'
import { updateTrip, scoreToei } from '../src/toei.js'

// Replay only local files. Reconstruct the state from an empty learner in
// ingestion order so that a later revision cannot influence an earlier ETA.
export function compareToei(route, core, report) {
  const files = fs
    .readdirSync('local')
    .filter((f) => /^toei-\d+\.json\.gz$/.test(f))
    .sort()
  if (!files.length || !fs.existsSync('local/toei.zip')) return null
  const feed = readFeed(fs.readFileSync('local/toei.zip'))
  const audit = { pending: {}, bias: {}, history: [], at: 0 }
  let date,
    base,
    accepted = 0
  for (const file of files) {
    const snap = JSON.parse(gunzipSync(fs.readFileSync('local/' + file)))
    if (
      snap.at <= audit.at ||
      snap.at > snap.received ||
      (snap.version && snap.version !== feed.info.feed_version)
    )
      continue
    const when = snap.received * 1000,
      day = operatingDay(when)
    if (day !== date) {
      date = day
      base = timetable(feed, when)
    }
    const midnight = Math.floor((when + 32400000) / 86400000) * 86400 - 32400
    const trips = base
      .filter((t) => snap.trips[t.day + '/' + t.id.replace('⁻', '')])
      .map((t) => updateTrip(t, snap, midnight, audit, core))
      .filter(Boolean)
    scoreToei(audit, trips, snap, midnight, core, snap.received, route)
    accepted++
  }
  return {
    snapshots: accepted,
    source: report(audit.history.map((x) => x.raw)),
    motion: report(audit.history.map((x) => x.error)),
    target: 'later GTFS-RT revision, not verified arrival',
  }
}
