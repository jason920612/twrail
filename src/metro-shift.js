// Keep separate histories for every input precision. Never train the
// minute-only model on the map's original timestamp differences.
const median = (xs) => {
  if (!xs?.length) return 0
  const a = xs.slice().sort((x, y) => x - y)
  return Math.round((a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2)
}
export function residualKey(from, to, timing) {
  if (!timing) return
  return {
    section: from + '-' + to,
    pool: timing.terminal ? 'terminal' : 'through',
    base: timing.total,
    min: timing.dwell + 15,
  }
}
export function updateShift(history, key, elapsed) {
  if (!key || !Number.isFinite(elapsed) || elapsed < key.min) return
  const delta = Math.round(elapsed - key.base)
  if (Math.abs(delta) > 90) return
  for (const id of [key.pool, key.section]) {
    const xs = (history[id] ??= [])
    xs.push(delta)
    if (xs.length > (id === key.pool ? 120 : 40)) xs.shift()
  }
}
export function shiftedRuntime(history, key, core) {
  if (!key) return
  const shared = history?.[key.pool],
    local = history?.[key.section]
  if (!local?.length && !shared?.length) return
  const pooled = shared?.length >= 4 ? median(shared) : 0
  const shift = core.sectionShift(pooled, median(local), local?.length || 0)
  return Math.max(key.min, key.base + shift)
}
