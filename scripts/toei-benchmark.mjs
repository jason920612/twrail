import { newGaps, updateGaps, gapStats } from '../src/toei-gap.js'
import { replayStopWindows } from './toei-windows.mjs'
import { stopWindowReport } from '../src/toei-windows.js'
import { tokyoFiles } from './replay.mjs'
import fs from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { readFeed, timetable, operatingDay } from './toei-static.mjs'
import { updateTrip, scoreToei, motionTimes, reportToei } from '../src/toei.js'
import { newTram } from '../src/toei-tram.js'
import { newPaths } from '../src/toei-path.js'

// Replay only local files. Reconstruct the state from an empty learner in
// ingestion order so that a later revision cannot influence an earlier ETA.
export function compareToei(route, core, report, seed) {
  const files = tokyoFiles('local').slice(seed ? -240 : 0)
  if (!files.length || !fs.existsSync('local/toei.zip')) return null
  const feed = seed?.feed ?? readFeed(fs.readFileSync('local/toei.zip'))
  const audit = { pending: {}, bias: {}, history: [], at: 0, pathModel: newPaths(), tramModel: newTram() }
  const gaps = newGaps()
  const baseline = { pending: {}, bias: {}, history: [], at: 0 }
  const trials = new Map(),
    paired = []
  const stops = { n: 0, conflicts: 0 }
  let date,
    base,
    accepted = 0
  for (const file of files) {
    const snap = JSON.parse(gunzipSync(fs.readFileSync('local/' + file)))
    if (
      snap.at <= audit.at ||
      (seed && snap.at > seed.until) ||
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
    updateGaps(gaps, snap, base, midnight, route, core)
    const active = base.filter((t) => snap.trips[t.day + '/' + t.id.replace('⁻', '')])
    const trips = active.map((t) => updateTrip(t, snap, midnight, audit, core)).filter(Boolean)
    if (seed) {
      scoreToei(audit, trips, snap, midnight, core, snap.received, route)
      continue
    }
    // Fix the comparison cohort using the former map's issue times. A
    // shifted ETA outside 1–5 minutes must not silently drop a hard case.
    const original = active
      .filter((t) => t.number === 6)
      .map((t) => updateTrip(t, snap, midnight, baseline, core))
      .filter(Boolean)
      .map((t) => ({ ...t, tramFloor: undefined, tramTimes: undefined }))
    scoreToei(baseline, original, snap, midnight, core, snap.received, route)
    for (const t of trips) {
      if (t.atSequence != null) {
        const index = t.calls.findIndex((c) => c[3] === t.atSequence)
        if (index >= 0) {
          const [, arrival, departure] = motionTimes(t, route, core)[index]
          stops.n++
          if (t.measured < midnight + arrival || t.measured > midnight + departure) stops.conflicts++
        }
      }
      if (t.number !== 6) continue
      const id = t.day + '/' + t.id.replace('⁻', '')
      const events = new Map(snap.trips[id].times.map((x) => [x[0], x]))
      const motion = motionTimes(t, route, core)
      for (const [i, c] of t.calls.entries()) {
        const key = id + '/' + c[3],
          f = baseline.pending[key]
        if (!f) continue
        if (!f.done && f.issued === snap.received) trials.set(key, midnight + motion[i][1])
        if (f.done && trials.has(key)) {
          const actual = events.get(c[3])[1]
          paired.push([Math.abs(actual - f.eta), Math.abs(actual - trials.get(key))])
          trials.delete(key)
        }
      }
    }
    scoreToei(audit, trips, snap, midnight, core, snap.received, route)
    accepted++
  }
  if (seed)
    return {
      gaps,
      pathModel: { ...audit.pathModel, history: [] },
      tramModel: { ...audit.tramModel, history: [] },
    }
  return {
    snapshots: accepted,
    gaps: gapStats(gaps),
    stopWindows: fs.existsSync('local/precision-tokyo.json')
      ? stopWindowReport(
          replayStopWindows(
            feed,
            JSON.parse(fs.readFileSync('local/precision-tokyo.json')),
            core,
            audit.at,
          ),
        )
      : undefined,
    stops,
    spans: reportToei(audit).spans,
    spanTrials: reportToei(audit).spanTrials,
    paths: reportToei(audit).paths,
    transfers: reportToei(audit).transfers,
    tramAtNewIssue: reportToei(audit).tram,
    tramAtOriginalIssue: {
      original: report(paired.map((x) => x[0])),
      candidate: report(paired.map((x) => x[1])),
    },
    source: report(audit.history.map((x) => x.raw)),
    motion: report(audit.history.map((x) => x.error)),
    target: 'later GTFS-RT revision, not verified arrival',
  }
}
