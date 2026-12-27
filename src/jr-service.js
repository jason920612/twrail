// Preserve the provider's train class independently of the broad model group.
export function serviceClass(t) {
  const label = t.displayType || ''
  if (/新快/.test(label)) return '新快速'
  if (/特急/.test(label)) return '特急'
  if (/大快|大和路快/.test(label)) return '大和路快速'
  if (/丹波路快/.test(label)) return '丹波路快速'
  if (/関空紀州/.test(label)) return '関空・紀州路快速'
  if (/みやこ路快/.test(label)) return 'みやこ路快速'
  if (/区快|区間快/.test(label)) return '区間快速'
  if (/快速/.test(label)) return '快速'
  return /普通/.test(label) ? '普通' : label || '不明'
}
export function expressShift(run, elapsed, metres, delta) {
  const change = Math.max(Math.ceil(metres / 30) - run, Math.min(120, Math.max(-120, delta)))
  return { change, shift: Math.round(change * (1 - Math.max(0, elapsed) / run)) }
}
function inverseMotion(core, fraction) {
  let lo = 0,
    hi = 10000
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (core.motion(mid) < fraction * 10000) lo = mid + 1
    else hi = mid
  }
  return lo / 10000
}
export function patternCalls(t, calls, patterns, route, core, now) {
  if (!patterns || calls.length < 2) return
  const type = t.jrService === '新快速' ? 'special' : t.jrService === '快速' || t.rapidZone ? 'rapid' : null
  const profile = type && patterns[t.dir + type]
  if (!profile) return
  const reverse = patterns[-t.dir + type]
  const extra =
    reverse?.spans
      .filter((x) => x.path.length > 2 && x.path.some((s) => s.startsWith('J')))
      .map((x) => ({ ...x, path: x.path.slice().reverse(), dwell: 30 })) || []
  const candidates = profile.spans.concat(extra)
  let mirrored = false
  const out = [calls[0].slice()]
  let skipped = 0
  for (let i = 0; i < calls.length - 1;) {
    const s = calls[i][0]
    const span = candidates.find(({ path }) => {
      const start = path.indexOf(s)
      if (start < 0 || start === path.length - 1 || (start > 0 && i > 0)) return false
      return path.slice(start).every((x, j) => calls[i + j]?.[0] === x)
    })
    const last = out.at(-1)
    const offset = span?.path.indexOf(s)
    if (
      span &&
      (span.path.length > 2 || i > 0) &&
      route(span.path[0], span.path.at(-1)).sections.join('|') ===
        span.path
          .slice(1)
          .map((x, j) => span.path[j] + '-' + x)
          .join('|')
    ) {
      const end = span.path.at(-1)
      if (extra.includes(span)) mirrored = true
      const full = route(span.path[0], end).len
      const run = Math.max(span.seconds, Math.ceil(full / 30))
      if (!i && (offset > 0 || !t.station)) {
        // A position report inside an express leg is not a passenger stop.
        // Recover the previous departure from the observed track fraction.
        const edge = route(s, calls[1][0]).len
        const progress = t.station
          ? 0
          : Math.max(0, Math.min(1, (now - calls[0][2]) / Math.max(1, calls[1][1] - calls[0][2])))
        const done = full - route(s, end).len + edge * progress
        const elapsed = Math.max(1, Math.min(run - 1, Math.round(run * inverseMotion(core, done / full))))
        last[0] = span.path[0]
        last[2] = Math.floor(now) - elapsed
        last[1] = last[2] - 30
      }
      const arrival = last[2] + run
      out.push([end, arrival, arrival + span.dwell])
      skipped += span.path.length - 2
      i += span.path.length - offset - 1
    } else {
      const [next, a, d] = calls[i + 1]
      const arrival = last[2] + a - calls[i][2]
      out.push([next, arrival, arrival + d - a])
      i++
    }
  }
  if (!skipped) return
  const expressApproach = out[1][0] !== calls[1][0] || out[0][0] !== calls[0][0]
  const result = {
    calls: out,
    skipped,
    patternSource: profile.source,
    reverseSource: mirrored ? reverse.source : null,
    expressApproach,
  }
  if (expressApproach) {
    result.windowShift = 0
    const w = t.window
    if (w?.applied && w.from === out[0][0] && w.to === out[1][0]) {
      // Retain the measured fraction as the projected duration changes.
      const elapsed = Math.max(0, now - out[0][2])
      const run = out[1][1] - out[0][2]
      const { change, shift } = expressShift(run, elapsed, route(w.from, w.to).len, w.runShift ?? w.delta)
      out[0][1] += shift - change
      out[0][2] += shift - change
      for (const c of out.slice(1)) {
        c[1] += shift
        c[2] += shift
      }
      result.windowShift = shift
    }
  }
  return result
}
