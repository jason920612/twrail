// Only interpolate within a known, unchanged section. Leave route changes,
// seeks and authoritative corrections to the simulation.
export function canBlend(from, to) {
  return (
    !!from &&
    from.path === to.path &&
    from.t.id === to.t.id &&
    from.i === to.i &&
    to.d > from.d &&
    to.d - from.d < 1000
  )
}

export function betweenPoses(from, to, phase) {
  if (phase >= 1 || !canBlend(from, to)) return to
  const d = from.d + (to.d - from.d) * phase
  // Shift the whole train's distance sampler so all bogies follow the rails.
  const sample = (offset) => to.sample(offset + (d - to.d))
  const rotation = ((to.bearing - from.bearing + 540) % 360) - 180
  return { ...to, d, sample, p: sample(0), bearing: from.bearing + rotation * phase }
}
