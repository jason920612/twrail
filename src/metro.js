import { bufferReport } from './metro-buffers.js'
import { applyMetroSpan, spanReport } from './metro-spans.js'
import { residualKey, shiftedRuntime, updateShift } from './metro-shift.js'

// Station feed contains no run ID. Identities below are local correlations,
// never presented as official train numbers. Keep these out of arrival audits.
export const services = {
  板南線: ['BL', '#48b9ff'],
  淡水信義線: ['R', '#ff5968'],
  松山新店線: ['G', '#45d59e'],
  文湖線: ['BR', '#e8a663'],
  '中和新蘆線 · 迴龍': ['O', '#ff9636'],
  '中和新蘆線 · 蘆洲': ['O', '#ff9636'],
  新北投支線: ['RX', '#ff8e98'],
  小碧潭支線: ['GX', '#c1e269'],
}
export const metroLines = Object.keys(services)
export const blankMetro = () => ({ runs: [], sequence: 0, learned: {}, seen: {}, at: 0 })
const clean = (x) => x.replace(/臺/g, '台').replace(/站$/, '').trim()
function resolve(network, row) {
  const key = clean(row.Station),
    dest = clean(row.Destination)
  const possible = []
  for (const line of metroLines) {
    const ids = network.lines[line]
    if (!ids) continue
    const i = ids.findIndex((s) => clean(network.stops[s].name) === key)
    const j = ids.findIndex((s) => clean(network.stops[s].name) === dest)
    if (i < 0 || j < 0 || i === j) continue
    const path = i < j ? ids.slice(i, j + 1) : ids.slice(j, i + 1).reverse()
    if (!possible.some((x) => x.path.join() === path.join())) possible.push({ line, path })
  }
  return possible
}
function offset(x) {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(x)
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 8, +m[5], +m[6]) : NaN
}
export function metroTiming(route, from, to) {
  const key = from + '-' + to
  const travel = route.metroTimes?.travel[key]
  if (!travel) return null
  const terminal = route.metroTerminals?.has(key) ?? false
  const dwell = terminal ? 0 : (route.metroTimes.dwell[key] ?? 30)
  return { travel, dwell, total: travel + dwell, terminal }
}
function section(state, from, to, route, core) {
  const key = from + '-' + to
  const model = state.learned[key]
  const timing = metroTiming(route, from, to)
  if (timing?.terminal) {
    const adjusted = shiftedRuntime(state.originShifts, residualKey(from, to, timing), core)
    if (adjusted != null) return adjusted
  }
  const base = timing?.total ?? Math.round(54 + route(from, to).len / 16)
  return core.forecast(Math.min(600, base), model?.value || 0, Math.min(model?.n || 0, 100), 0)
}
export function ingestMetro(state, rows, now, network, route, core) {
  const blind = []
  const reports = rows.map((row) => ({ ...row, at: offset(row.UpdateTime) })).sort((a, b) => a.at - b.at)
  for (const row of reports) {
    const { at } = row
    if (!Number.isFinite(at) || at > now + 5000 || now - at > 120000) continue
    state.at = Math.max(at, state.at)
    const key = [row.Station, row.Destination, at].join('|')
    if (state.seen[key]) continue
    state.seen[key] = at
    const options = resolve(network, row)
    // Before linking trips or using the exact time to choose a path.
    const pathOnly = options.length === 1 ? options[0].path : null
    blind.push({ at: at / 1000, station: pathOnly?.[0], next: pathOnly?.[1], dest: pathOnly?.at(-1) })
    const matches = []
    for (const option of options) {
      const [s] = option.path
      for (const run of state.runs) {
        if (run.dest !== row.Destination || run.path[1] !== s || run.at >= at) continue
        const elapsed = (at - run.at) / 1000
        const prior = run.eta
        const err = Math.abs(elapsed - prior)
        if (err <= Math.min(70, prior * 0.48)) matches.push({ run, option, elapsed, err })
      }
    }
    matches.sort((a, b) => a.err - b.err)
    const match = matches[0]
    if (!match && options.length !== 1) continue
    const { line, path } = match?.option || options[0]
    if (match) {
      const { run, elapsed, err } = match
      const id = run.path[0] + '-' + run.path[1]
      const m = (state.learned[id] ??= { value: run.eta, n: 0, errors: [] })
      if (matches.length === 1) {
        const [from, to] = run.path
        const timing = metroTiming(route, from, to)
        if (timing?.terminal)
          updateShift((state.originShifts ??= {}), residualKey(from, to, timing), elapsed)
        m.errors = [...m.errors, Math.round(err)].slice(-40)
        if (m.candidate != null && Math.abs(m.candidate - elapsed) < Math.abs(m.value - elapsed))
          m.value = m.candidate
        m.candidate = core.learn(m.value, elapsed, Math.min(12, m.n + 1))
        m.n++
      }
      state.runs = state.runs.filter((t) => t !== run)
    }
    const [code, color] = services[line]
    const id = match?.run.id || code + '·' + ++state.sequence
    state.runs.push({
      id,
      color,
      line,
      path,
      at,
      dest: row.Destination,
      eta: section(state, path[0], path[1], route, core),
    })
  }
  state.runs = state.runs.filter((r) => now - r.at < Math.min(300000, (r.eta + 65) * 1000))
  for (const [k, t] of Object.entries(state.seen)) if (now - t > 300000) delete state.seen[k]
  return blind
}
export function metroTrips(state, now, route, core) {
  if (!state || now < state.at - 5000 || now - state.at > 150000) return []
  const midnight = now - ((now + 28800000) % 86400000)
  return state.runs
    .filter((r) => r.at <= now && now - r.at < (r.eta + 65) * 1000)
    .map((r) => {
      let clock = Math.round((r.at - midnight) / 1000)
      let variance = 0
      const margins = []
      const calls = r.path.map((s, i) => {
        if (i) {
          const key = r.path[i - 1] + '-' + s
          const errors = state.learned[key]?.errors || []
          const fallback = route.metroTerminals?.has(key) ? 60 : 30
          const p90 =
            errors.length >= 10
              ? errors.slice().sort((a, b) => a - b)[Math.ceil(errors.length * 0.9) - 1]
              : fallback
          variance += Math.max(15, p90) ** 2
        }
        margins.push(Math.ceil(Math.sqrt(variance)))
        if (i) clock += i === 1 ? r.eta : section(state, r.path[i - 1], s, route, core)
        const dwell = i === r.path.length - 1 ? 0 : (metroTiming(route, s, r.path[i + 1])?.dwell ?? 30)
        return [s, clock, clock + dwell]
      })
      return applyMetroSpan(
        state.spans,
        {
          id: r.id,
          metro: true,
          kind: '北捷',
          line: r.line,
          color: r.color,
          cars: r.line === '文湖線' ? 4 : 6,
          observed: r.path[0],
          margins,
          calls,
        },
        r.at,
      )
    })
}
export function metroStats(state) {
  const items = Object.values(state.learned)
  const errors = items.flatMap((m) => m.errors)
  return {
    at: state.at,
    sections: items.length,
    buffers: bufferReport(state.spans?.buffers?.history),
    spans: spanReport(state.spans?.history),
    spanPaths: Object.values(state.spans?.paths || {}).filter((xs) => xs.length >= 3).length,
    count: errors.length,
    hits: errors.filter((e) => e <= 15).length,
  }
}
