import { newStopWindows, observeStopWindows } from '../src/toei-windows.js'
import { tokyoFiles } from './replay.mjs'
import { operatingDay, timetable } from './toei-static.mjs'
import fs from 'node:fs'
import { gunzipSync } from 'node:zlib'

// Reuse saved immutable issue times. Never reconstruct an ETA with a model
// trained on reports that were received after issue.
export function replayStopWindows(feed, precision, core, until) {
  const state = newStopWindows()
  const locked = { ...Object.fromEntries(precision.history.map((f) => [f.id, f])), ...precision.pending }
  let date, trips
  for (const file of tokyoFiles('local').slice(-720)) {
    let snap
    try {
      snap = JSON.parse(gunzipSync(fs.readFileSync('local/' + file)))
    } catch {
      state.last = {}
      continue
    }
    if (snap.at > until || snap.version !== feed.info.feed_version) continue
    const when = snap.received * 1000
    if (date !== operatingDay(when)) {
      date = operatingDay(when)
      trips = timetable(feed, when)
    }
    observeStopWindows(state, snap, trips, locked, core)
  }
  return state
}
