// Freeze train membership before a fleet download. Only source identifiers
// and the prior snapshot time are needed to evaluate it one batch later.
export function freezeCohort(risk) {
  const fleet = risk?.fleet
  if (!fleet?.at) return
  return { at: fleet.at, ids: Object.keys(fleet.perTrain).filter((id) => fleet.perTrain[id].high) }
}
export function syncEvidence() {
  return { batches: 0, n: 0, baseline: 0, updated: 0, avoided: 0, created: 0 }
}
export function scoreCohort(bucket, skip, use) {
  bucket.n++
  bucket.baseline += skip
  bucket.updated += use
  if (skip > 15 && use <= 15) bucket.avoided++
  if (skip <= 15 && use > 15) bucket.created++
}
// A single large download cannot veto future checks. Replay estimates
// are display-only, even after a restart.
export function cohortBenefit(live) {
  return (
    !live ||
    live.batches < 3 ||
    live.n < 30 ||
    (live.updated < live.baseline && live.avoided >= live.created)
  )
}
