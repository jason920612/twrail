import { delayBand } from './tra-intervals.js'

export function serviceBand(t, minute) {
  return (t?.kind?.startsWith('區間') ? 'local' : 'other') + '-' + delayBand(minute)
}

const empty = () => ({ gap: 0, round: 0, truncate: 0, miss: 0 })
function add(stat, delta, core) {
  const loss = core.minuteLoss(delta, 30, 60)
  stat.gap += loss
  stat.round += core.minuteLoss(delta, 30, 30)
  stat.truncate += core.minuteLoss(delta, 0, 60)
  stat.miss += Number(loss > 15)
}

// Require agreement under both minute conventions, even when their union
// admits an apparent gain. Publish the selection only once a batch closes.
export function prefer(group) {
  if (!group || group.n < 50 || group.batches < 3) return
  for (const key of ['filter', 'carry']) {
    const a = group[key],
      b = group[key === 'filter' ? 'carry' : 'filter']
    if (a.gap * 100 < b.gap * 97 && a.round <= b.round && a.truncate <= b.truncate && a.miss <= b.miss)
      return key
  }
}

export function recordMethods(losses, pairs, core) {
  const score = (losses.methods ??= { groups: {}, n: 0, changed: 0, original: empty(), chosen: empty() })
  const seen = new Set()
  for (const pair of pairs) {
    const group = (score.groups[pair.key] ??= { n: 0, batches: 0, carry: empty(), filter: empty() })
    group.n++
    seen.add(group)
    add(group.carry, pair.carry, core)
    add(group.filter, pair.filter, core)
    if (pair.original === pair.chosen) continue
    score.changed++
    add(score.original, pair.original, core)
    add(score.chosen, pair.chosen, core)
  }
  score.n += pairs.length
  for (const group of seen) {
    group.batches++
    group.preferred = prefer(group)
  }
  return score.groups
}
