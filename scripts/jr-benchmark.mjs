import fs from 'node:fs'
import { fresh, observe } from '../src/model.js'
import { buildTrips } from '../src/engine.js'
import { newWindows, updateWindows, windowStats } from '../src/jr-window.js'

export function replayJR(net, route, core, cutoff = Infinity, days = Infinity, legacy = false) {
  const model = fresh(),
    state = newWindows()
  state.legacy = legacy
  for (const file of fs
    .readdirSync('local')
    .filter((x) => /^jp\d{8}\.jsonl$/.test(x))
    .sort()
    .slice(-days)) {
    for (const line of fs
      .readFileSync('local/' + file, 'utf8')
      .trim()
      .split('\n')) {
      if (!line) continue
      let snap
      try {
        snap = JSON.parse(line)
      } catch {
        continue
      }
      if (snap.at <= state.at || snap.at > cutoff || (snap.received ?? snap.at) > cutoff) continue
      for (const row of snap.rows) {
        delete row.window
        delete row.stationSpan
        row.at ??= snap.at
      }
      observe(model, snap.rows, snap.at, core)
      const trips = buildTrips({ snap, model }, true, net, route, core)
      updateWindows(state, snap, trips, route, core, snap.received ?? snap.at)
    }
  }
  return state
}
export function compareJR(net, route, core) {
  const cutoff = Date.now()
  return {
    ...windowStats(replayJR(net, route, core, cutoff)),
    pooled3s: windowStats(replayJR(net, route, core, cutoff, Infinity, true)),
  }
}
