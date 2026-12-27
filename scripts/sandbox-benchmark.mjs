import { world, timetable, step } from '../src/sandbox.js'
import { geometry } from '../src/engine.js'
import { experimentStats } from '../src/sandbox-minutes.js'

// Reproducible synthetic runs, disjoint from every real-world metric.
export function simulateMinutes(net, core, offset = 17) {
  const results = {}
  for (const line of ['縱貫線北段', 'JR 京都線', '都營 · 東京さくらトラム（都電荒川線）']) {
    const ids = net.lines[line].slice(0, 7)
    const w = world(line, net, [], 28800, line !== '縱貫線北段', '自由創造')
    w.tokyo = line.startsWith('都營')
    w.flags.demand = false
    const route = geometry(w.net)
    for (let i = 0; i < 12; i++) {
      const [t] = timetable(w, ids, 28800 + offset + i * 437, route, 1, 1, 6)
      if (w.tokyo) {
        t.toei = true
        t.number = 6
        t.cars = 1
      }
    }
    for (let i = 0; i < 9000 && !w.trips.every((t) => w.cars[t.id]?.done); i++) step(w, route, core)
    const { last, ...scores } = experimentStats(w.experiment)
    results[line] = { trips: w.trips.length, stops: w.trips.length * (ids.length - 1), ...scores }
  }
  return results
}
