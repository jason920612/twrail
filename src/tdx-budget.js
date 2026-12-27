// All automatic TDX downloads share one Taiwan calendar day. Unused
// half-hour slots carry forward. Releasing a slot never triggers a call.
export const dailyLimit = 48
const slotMs = 1800000
export function tdxBudget(now, used) {
  const local = now + 8 * 3600000
  const start = now - (local % 86400000)
  const slot = Math.floor((now - start) / slotMs)
  const reserved = dailyLimit - slot - 1
  const remaining = Math.max(0, dailyLimit - used)
  return {
    remaining,
    reserved,
    available: Math.max(0, remaining - reserved),
    release: remaining > reserved ? 0 : start + Math.min(dailyLimit, used) * slotMs,
  }
}
// Recheck persisted limits inside the shared download lock. A previous
// day's cooldown survives midnight, but its download count does not.
export function claimDownload(previous, day, now, limit) {
  const used = previous.day === day ? previous.used : 0
  if (!Number.isInteger(used) || used < 0 || !tdxBudget(now, used).available) return
  if (now < Math.max(previous.next || 0, limit.next || 0)) return
  return { day, used: used + 1, next: now + 300000 }
}
