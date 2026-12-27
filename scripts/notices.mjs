import fs from 'node:fs'
import gtfs from 'gtfs-realtime-bindings'
const urls = {
  tw: 'https://www.railway.gov.tw/tra-tip-web/tip/tip007/tip711/blockList',
  tokyo: 'https://api-public.odpt.org/api/v4/gtfs/realtime/toei_odpt_train_alert',
}
const clean = (s) =>
  s
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 480)
export function parseTRA(html) {
  const blocks = [
    ...html.matchAll(
      /<dl\b[^>]*class=["']now_status["'][^>]*>([\s\S]*?)<\/dl>\s*<table\b[^>]*>([\s\S]*?)<\/table>/gi,
    ),
  ]
  if (!blocks.length) throw Error('Missing TRA status')
  const items = [],
    seen = new Set()
  for (const [, header, table] of blocks) {
    const corridor = clean(header.match(/<dt\b[^>]*>([\s\S]*?)<\/dt>/i)?.[1] || '')
    const status = clean(header.match(/<label\b[^>]*>([\s\S]*?)<\/label>/i)?.[1] || '')
    if (!corridor) continue
    seen.add(corridor)
    const records = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
      .map((x) => [...x[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => clean(m[1])))
      .filter((c) => c.length)
    if (/^(全線正常運行|已恢復正常)$/.test(status) && !records.length) continue
    if (!status && !records.length) throw Error('Unknown TRA status')
    for (const cells of records.length ? records : [[]]) {
      const range = cells.length >= 3 ? cells[1] : ''
      const text = cells.join(' · ')
      if (/已恢復正常|已解除通阻/.test(text) && !/部分|仍有|預計/.test(text)) continue
      items.push({
        corridor,
        range,
        title: corridor + ' · ' + (status && !status.includes('正常') ? status : '通阻公告'),
        text,
        level: /中斷|停駛|不通|甲級|乙級/.test(status + text) ? 2 : 1,
      })
    }
  }
  if (seen.size < 12) throw Error('Partial TRA status')
  return { items, count: seen.size }
}
function translation(field) {
  const list = field?.translation || []
  return (
    (
      list.find((t) => t.language?.startsWith('zh')) ||
      list.find((t) => t.language?.startsWith('ja')) ||
      list[0]
    )?.text?.slice(0, 600) || ''
  )
}
export function parseToeiAlerts(feed, now) {
  const at = +feed.header.timestamp * 1000
  if (!at || now - at > 360000 || at > now + 5000 || feed.header.incrementality === 'DIFFERENTIAL')
    throw Error('Outdated alert snapshot')
  const items = []
  for (const e of feed.entity || []) {
    const a = e.alert
    if (!a || e.isDeleted || a.effect === 'NO_EFFECT') continue
    const level = ['NO_SERVICE', 'SIGNIFICANT_DELAYS', 'REDUCED_SERVICE', 'DETOUR'].includes(a.effect)
      ? 2
      : 1
    const selectors = (a.informedEntity || []).map((x) => ({
      agency: x.agencyId,
      route: x.routeId || x.trip?.routeId,
      stop: x.stopId ? 'JT' + x.stopId : undefined,
      trip: x.trip?.tripId ? 'T·' + x.trip.tripId : undefined,
      day: x.trip?.startDate,
      direction: x.directionId ?? x.trip?.directionId,
      type: x.routeType,
    }))
    items.push({
      effect: a.effect,
      level,
      title: translation(a.headerText) || '都營 · 營運公告',
      text: translation(a.descriptionText),
      selectors,
      periods: (a.activePeriod || []).map((p) => [+p.start * 1000 || 0, +p.end * 1000 || 0]),
    })
  }
  return { items, at }
}
const period = 120000,
  stale = 360000
const sessions = (globalThis[Symbol.for('twrail.notices.' + process.cwd())] ??= {})
const path = (region, now) =>
  'local/notices-' + region + '-' + new Date(now).toISOString().slice(0, 10) + '.jsonl'
export function refreshNotices(region) {
  const state = (sessions[region] ??= {})
  if (state.busy) return state.busy
  if (Date.now() < state.next) return
  state.next = Date.now() + period
  state.busy = (async () => {
    try {
      const res = await fetch(urls[region], { signal: AbortSignal.timeout(10000) })
      if (!res.ok) throw Error('Unavailable')
      const data =
        region === 'tw'
          ? parseTRA(await res.text())
          : parseToeiAlerts(
              gtfs.transit_realtime.FeedMessage.decode(new Uint8Array(await res.arrayBuffer())).toJSON(),
              Date.now(),
            )
      const received = Date.now()
      state.snapshot = { ...data, received }
      fs.appendFileSync(path(region, received), JSON.stringify(state.snapshot) + '\n')
      state.issue = false
    } catch {
      state.issue = true
    } finally {
      state.busy = null
    }
  })()
  return state.busy
}
export function noticesAt(region, when, live) {
  const state = sessions[region]
  const now = live ? Date.now() : when
  let snap = live ? state?.snapshot : null
  if (!snap) {
    for (const file of new Set([path(region, now), path(region, now - stale)])) {
      if (!fs.existsSync(file)) continue
      for (const str of fs.readFileSync(file, 'utf8').trim().split('\n').reverse()) {
        let row
        try {
          row = JSON.parse(str)
        } catch {
          continue
        }
        if (row.received <= now) {
          snap = row
          break
        }
      }
      if (snap) break
    }
  }
  return selectNotices(snap, now, !!(live && state?.issue))
}
export function selectNotices(snap, now, issue = false) {
  if (!snap || now < snap.received || now - snap.received > stale || now - snap.at > stale)
    return { items: [], unavailable: true }
  const items = snap.items.filter(
    (x) => !x.periods?.length || x.periods.some(([a, b]) => a <= now && (!b || b > now)),
  )
  return { received: snap.received, count: snap.count, items, issue }
}
