import { freezeCohort } from '../src/tra-sync.js'
import { refreshNotices, noticesAt } from './notices.mjs'
import { noticeIndex } from '../src/notices.js'
import { replayDay, metroAt, replayInfo } from './replay.mjs'
import { dailyPatterns } from './jr-patterns.mjs'
import { serviceClass } from '../src/jr-service.js'
import { refreshToei, tokyoData } from './toei.mjs'
import { newWindows, updateWindows, windowStats } from '../src/jr-window.js'
import { newApproach } from '../src/jr-clock.js'
import { newPassages } from '../src/jr-passage.js'
import { replayJR } from './jr-benchmark.mjs'
import { batchStudy, receiptStudy, forwardBatch, forwardStats } from '../src/receipt-study.js'
import { downloadTimes } from './metro-times.mjs'
import { study, distinctUpdates } from '../src/minute-study.js'
import { normalizeHSR } from '../src/hsr.js'
import { blankFilter, updateFilter, distinctReports, strategy } from '../src/quantized.js'
import { lockMethods, methodSummary } from './tra-points.mjs'
import { lockedMinutes, shadowFor } from './tra-locked.mjs'
import { newMetroSpans, updateMetroSpans } from '../src/metro-spans.js'
import { newBlindLive, seedBlindLive, updateBlindLive, blindLiveStats } from './metro-blind-live.mjs'
import { replayMetroSpans } from './metro-spans.mjs'
import { blankMetro, ingestMetro, metroTrips, metroStats } from '../src/metro.js'
import {
  newAudit,
  lockPredictions,
  evaluate,
  liveAudit,
  traValidation,
  previousService,
} from '../src/precision.js'
import { buildTrips, geometry } from '../src/engine.js'
import { jpId, corridors, western, combineReports } from '../src/japan.js'
import { claimDownload, tdxBudget } from '../src/tdx-budget.js'
import { assess, record, predicted, allowed } from '../src/risk.js'
import { fleetDecision, dailyBands, seedBands } from '../src/tra-drift.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import { fresh, observe } from '../src/model.js'
fs.mkdirSync('local', { recursive: true })
const rail = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync('public/rail.wasm'))).exports
const network = JSON.parse(fs.readFileSync('public/network.json'))
const read = (p, d) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p)) : d)
const save = (p, v) => {
  fs.writeFileSync(p + '.tmp', JSON.stringify(v))
  fs.renameSync(p + '.tmp', p)
}
const model = read('local/model.json', fresh())
const points = read('local/tra-points.json', {})
const jrWindows = read('local/jr-windows.json', newWindows())
const date = (ms, h = 8) => new Date(ms + h * 36e5).toISOString().slice(0, 10).replaceAll('-', '')
const ods = 'https://ods.railway.gov.tw'
async function get(url, opts) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000), ...opts })
  if (!res.ok) throw Error('HTTP ' + res.status)
  return res
}
const seconds = (s) => s.split(':').reduce((n, c) => n * 60 + Number(c), 0)
export async function schedule(day) {
  const path = 'local/' + day + '.json'
  if (fs.existsSync(path)) return read(path, [])
  const html = await (
    await get(ods + '/tra-ods-web/ods/download/dataResource/railway_schedule/JSON/list')
  ).text()
  const link = [
    ...html.matchAll(
      /href="(\/tra-ods-web\/ods\/download\/dataResource\/exceptionDataResource\/\w+)">([0-9]+).json/g,
    ),
  ].find((m) => m[2] === day)
  if (!link) throw Error('無此日班表')
  const { TrainInfos } = await (await get(ods + link[1])).json()
  const trains = TrainInfos.map((t) => {
    let last = 0,
      offset = 0
    const calls = t.TimeInfos.filter((x) => network.stops[x.Station]).map((x) => {
      let a = seconds(x.ARRTime) + offset
      if (a < last - 43200) {
        offset += 86400
        a += 86400
      }
      let b = seconds(x.DEPTime) + offset
      if (b < a - 43200) {
        offset += 86400
        b += 86400
      }
      last = b
      return [x.Station, a, Math.max(a, b)]
    })
    return {
      id: t.Train,
      trainNo: t.Train,
      kind:
        {
          1131: '區間',
          1132: '區間快',
          1130: '區間',
          1107: '普悠瑪',
          '110K': '新自強',
          '110G': '新自強',
          '110A': '太魯閣',
          1110: '莒光',
        }[t.CarClass] || '自強',
      coast: t.Line === '2',
      calls,
    }
  }).filter((t) => t.calls.length > 1)
  if (!trains.length) throw Error('空班表')
  save(path, trains)
  return trains
}
let token,
  expire = 0
async function tdx(day, decision, risk) {
  const lock = 'local/tdx.lock',
    cache = day ? 'local/hsr-' + day + '.json' : 'local/tdx-cache.json'
  let fd
  try {
    fd = fs.openSync(lock, 'wx')
  } catch {
    if (Date.now() - fs.statSync(lock).mtimeMs > 120000) fs.unlinkSync(lock)
    throw Error('同步中')
  }
  try {
    const budget = read('local/tdx-limit.json', { next: 0 })
    const now = Date.now()
    const today = date(now)
    const claim = claimDownload(read('local/budget.json', {}), today, now, budget)
    if (today !== date(decision) || !claim || (day && read('local/hsr-attempt.json', {}).day === day))
      throw Error('等待下次同步')
    save('local/budget.json', claim)
    risk.used = claim.used
    risk.quota = tdxBudget(now, claim.used)
    risk.next = claim.next
    if (day) save('local/hsr-attempt.json', { day })
    save('local/tdx-limit.json', { next: now + 60000 })
    try {
      const snap = await requestTDX(day)
      save(cache, snap)
      return snap
    } catch (e) {
      if (e.message === 'HTTP 429') {
        const backoff = Math.min(3600000, (budget.backoff || 60000) * 2)
        const next = Date.now() + backoff
        risk.next = Math.max(risk.next, next)
        save('local/tdx-limit.json', { next, backoff })
      }
      if (day)
        save('local/hsr-attempt.json', {
          day,
          issue: e.message.startsWith('HTTP ') ? e.message : '高鐵班表讀取失敗',
        })
      throw e
    }
  } finally {
    fs.closeSync(fd)
    fs.unlinkSync(lock)
  }
}
async function requestTDX(day) {
  const { TDX_CLIENT_ID, TDX_CLIENT_SECRET } = process.env

  if (Date.now() > expire) {
    let credentials
    if (!TDX_CLIENT_ID || !TDX_CLIENT_SECRET) {
      if (process.platform !== 'win32' || !fs.existsSync(process.env.LOCALAPPDATA + '/TWRAIL/tdx.xml'))
        throw Error('未設定 TDX')
      try {
        credentials = JSON.parse(
          (
            await promisify(execFile)('pwsh', ['-NoProfile', '-File', 'scripts/tdx.ps1', '-Token'], {
              windowsHide: true,
            })
          ).stdout,
        )
      } catch {
        throw Error('TDX 授權失敗')
      }
    } else
      credentials = await (
        await get('https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token', {
          method: 'POST',
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: TDX_CLIENT_ID,
            client_secret: TDX_CLIENT_SECRET,
          }),
        })
      ).json()
    token = credentials.access_token
    expire = Date.now() + (credentials.expires_in - 60) * 1000
  }
  if (day) {
    const iso = day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6)
    const raw = await (
      await get(
        'https://tdx.transportdata.tw/api/basic/v2/Rail/THSR/DailyTimetable/TrainDate/' +
          iso +
          '?$format=JSON',
        { headers: { Authorization: 'Bearer ' + token } },
      )
    ).json()
    return normalizeHSR(raw, day)
  }
  const data = await (
    await get('https://tdx.transportdata.tw/api/basic/v3/Rail/TRA/TrainLiveBoard?$format=JSON', {
      headers: { Authorization: 'Bearer ' + token },
    })
  ).json()
  return {
    at: Date.parse(data.UpdateTime),
    rows: distinctReports(
      data.TrainLiveBoards.map((t) => ({
        id: t.TrainNo,
        kind: 'TRA',
        station: t.StationID,
        delay: t.DelayTime || 0,
      })),
    ),
  }
}
async function japan() {
  const patterns = dailyPatterns(date(Date.now(), 5), network)
  const entries = Object.entries(corridors)
  const all = []
  for (let i = 0; i < entries.length; i += 3) {
    all.push(
      ...(await Promise.allSettled(
        entries.slice(i, i + 3).map(async ([key, line]) => {
          const { update, trains } = await (
            await get('https://www.train-guide.westjr.co.jp/api/v3/' + key + '.json')
          ).json()
          if (!Number.isFinite(Date.parse(update)) || Math.abs(Date.now() - Date.parse(update)) > 300000)
            throw Error('資料過期')
          const ids = network.lines[line]
          return {
            at: Date.parse(update),
            line,
            rows: trains
              .map((t) => {
                const [a, b] = t.pos.split('_').map((code) => jpId(code, key))
                const jrService = serviceClass(t)
                return {
                  id: western[key] ? 'W·' + t.no : t.no,
                  trainNo: t.no,
                  line,
                  station: b === '####' ? a : null,
                  stateSince: Date.parse(t.stopTime) || undefined,
                  a,
                  b,
                  dir: t.direction ? 1 : -1,
                  jrService,
                  rapidZone: /高槻－明石間快速|西明石－高槻間快速/.test(t.typeChange || ''),
                  kind: jrService.includes('快速') ? '快速' : jrService === '特急' ? '特急' : '普通',
                  delay: t.delayMinutes,
                  cars: t.numberOfCars,
                  dest: typeof t.dest === 'string' ? t.dest : t.dest?.text,
                  destLine: t.dest?.line,
                }
              })
              .filter((t) => ids.includes(t.a) && (t.station || ids.includes(t.b))),
          }
        }),
      )),
    )
  }
  const valid = all.filter((x) => x.status === 'fulfilled').map((x) => x.value)
  if (!valid.length) throw Error('JR 資料暫時無法讀取')
  return { ...combineReports(valid, latest.jp), patterns: { ...(await patterns) } }
}
const latest = { tw: read('local/tdx-cache.json', null), jp: read('local/jr-latest.json', null) },
  busy = {}
async function update(region, decisionAt, risk) {
  if (busy[region]) return busy[region]
  busy[region] = (async () => {
    try {
      const cohort = region === 'tw' ? freezeCohort(risk) : undefined
      const snap = await (region === 'jp' ? japan() : tdx(undefined, decisionAt, risk))
      if (!snap.at || Math.abs(Date.now() - snap.at) > 300000) throw Error('來源已過期')
      if (latest[region]?.at >= snap.at) {
        delete latest[region].issue
        return
      }
      observe(model, snap.rows, snap.at, rail)
      snap.received = Date.now()
      if (region === 'tw' && decisionAt) {
        snap.decisionAt = decisionAt
        if (cohort) snap.syncCohort = cohort
      }
      if (region === 'jp') {
        const trips = buildTrips({ model, snap }, true, network, route, rail)
        updateWindows(jrWindows, snap, trips, route, rail, snap.received)
        snap.jrStats = windowStats(jrWindows)
        save('local/jr-windows.json', jrWindows)
        save('local/jr-latest.json', snap)
      }
      save('local/model.json', model)
      fs.appendFileSync(
        'local/' + region + date(snap.at, region === 'jp' ? 9 : 8) + '.jsonl',
        JSON.stringify(snap) + '\n',
      )
      latest[region] = snap
    } catch (e) {
      latest[region] = { ...latest[region], issue: e.message }
    }
  })()
  await busy[region]
  busy[region] = null
}
const route = geometry(network)
// Initialize only the training groups. Live forecasts and their evaluation
// stay separate from historical experiments, including on version upgrades.
if (
  jrWindows.seeded == null ||
  !jrWindows.sections ||
  !jrWindows.stations?.version ||
  !jrWindows.clock?.direct ||
  !jrWindows.clock?.approach ||
  !jrWindows.passages
) {
  const archive = replayJR(network, route, rail, Date.now(), 2)
  // Warm only the paired decision counters. Do not publish replayed
  // outcomes as live scores or replace in-flight station forecasts.
  const clock = (jrWindows.clock ??= { families: {}, segments: {} })
  clock.direct ??= archive.clock?.direct ?? {}
  clock.approach ??= archive.clock?.approach ?? newApproach()
  jrWindows.passages ??= archive.passages ?? newPassages()
  if (!jrWindows.stations?.version && archive.stations)
    jrWindows.stations = { ...archive.stations, history: [], pending: {} }
  if (jrWindows.seeded == null || !jrWindows.sections) {
    jrWindows.groups = { ...jrWindows.groups, ...archive.groups }
    jrWindows.sections = archive.sections
    jrWindows.seeded = Object.values(archive.groups).reduce((n, g) => n + g.n, 0)
  }
  save('local/jr-windows.json', jrWindows)
}
const timingCache = 'local/metro-times.json'
async function refreshTiming() {
  const saved = read(timingCache, null)
  if (saved?.times) route.metroTimes = saved.times
  if (saved && Date.now() - saved.at < 7 * 86400000) return
  try {
    const times = await downloadTimes(network)
    save(timingCache, { at: Date.now(), times })
    route.metroTimes = times
  } catch {
    // Keep the last complete table, or the bundled offline copy.
  }
}
const audits = {
  tw: read('local/precision-tw.json', newAudit()),
  jp: read('local/precision-jp.json', newAudit()),
  tokyo: read('local/precision-tokyo.json', newAudit()),
}
let cacheDay, cacheFilter
function secondsState(day, trains, when) {
  const file = 'local/tw' + day + '.jsonl'
  if (!fs.existsSync(file)) return {}
  const historical = when < Date.now() - 90000
  const key = day + ':' + fs.statSync(file).size
  if (!historical && cacheDay === key && cacheFilter.available <= when) return cacheFilter
  const filter = blankFilter()
  seedBands(
    filter,
    Array.from({ length: 6 }, (_, i) =>
      read('local/tra-bands-' + date(when - (i + 1) * 86400000) + '.json', null),
    ),
  )
  let available = 0
  const batches = []
  for (const line of fs.readFileSync(file, 'utf8').trim().split('\n')) {
    const snap = JSON.parse(line)
    available = Math.max(available, snap.at, snap.received || 0)
    if (snap.at <= when && (snap.received ?? snap.at) <= when) {
      batches.push(snap)
      updateFilter(filter, trains, snap, rail, route)
    }
  }
  if (!historical && available <= when) {
    filter.lockedMinutes = lockedMinutes(audits.tw, day, trains, batches, rail, route)
    if (date(Date.now()) === day && filter.drift)
      save('local/tra-bands-' + day + '.json', dailyBands(filter.drift))
    filter.available = available
    cacheDay = key
    cacheFilter = filter
  }
  return filter
}
function recentTW(snap, when) {
  if (!snap?.at) return snap
  snap = { ...snap, rows: distinctReports(snap.rows) }
  if (date(snap.at) !== date(when)) return
  if (when - snap.at <= 300000) return snap
  return {
    issue: snap.issue || '以歷史偏差推估',
    last: snap.at,
    prior: snap.rows?.map((t) => ({ id: t.id, delay: predicted(t.delay, (when - snap.at) / 60000) })),
  }
}
async function auditPredictions(region) {
  const jp = region === 'jp',
    h = region === 'tw' ? 8 : 9,
    audit = audits[region]
  const file = 'local/arrivals-' + region + '.jsonl'
  const events = []
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      try {
        const e = JSON.parse(line)
        if (e) events.push(e)
      } catch {}
    }
  }
  await busy[region]
  const now = Date.now(),
    day = date(now, h),
    midnight = now - ((now + h * 3600000) % 86400000)
  const snap = jp ? latest.jp : region === 'tw' ? recentTW(latest.tw, now) : null
  evaluate(audit, events, now, rail)
  if (region === 'tokyo') {
    const data = await tokyoData(now, rail)
    const trips = buildTrips({ ...data, bias: audit.bias }, true, network, route, rail)
    const alerts = noticeIndex(noticesAt('tokyo', now, true).items, network, route, trips)
    lockPredictions(
      audit,
      alerts ? trips.filter((t) => !alerts.forTrain(t).cancelled) : trips,
      Date.now(),
      midnight,
      day,
    )
  } else if (!jp || (snap?.at && now - snap.at <= 300000)) {
    const data = {
      model,
      snap,
      calibrated: latest[region]?.at,
      bias: audit.bias,
      trains: jp ? [] : await schedule(day),
    }
    let shadow
    if (!jp) {
      const filter = secondsState(day, data.trains, now)
      shadow = shadowFor(data.trains, filter.lockedMinutes, rail)
      data.delayState = filter.trains
      data.startForecasts = filter.starts?.pending
      const issued = Date.now()
      const changed = lockMethods(points, day, data.trains, filter, latest.tw, issued, rail)
      const scaled = lockMethods(
        (points.scale ??= {}),
        day,
        data.trains,
        filter,
        latest.tw,
        issued,
        rail,
        true,
      )
      if (changed || scaled) save('local/tra-points.json', points)
      const yesterday = date(now - 86400000)
      data.trains = data.trains.concat(previousService(read('local/' + yesterday + '.json', []), yesterday))
      data.hsr = highSpeed(day, yesterday)
      data.when = now
    }
    const trains = buildTrips(data, jp, network, route, rail)
    lockPredictions(audit, trains, Date.now(), midnight, jp ? date(now, 5) : day, shadow)
  }
  save('local/precision-' + region + '.json', audit)
}
function highSpeed(day, yesterday) {
  return read('local/hsr-' + day + '.json', []).concat(
    previousService(read('local/hsr-' + yesterday + '.json', []), yesterday),
  )
}

// Vite can overlap two config loads. Share ingestion, deduplication and
// frozen predictions until the previous request has fully committed.
const metroSession = (globalThis[Symbol.for('twrail.metro.' + process.cwd())] ??= {
  metro: read('local/metro.json', blankMetro()),
  forward: read('local/metro-forward.json', {}),
  requested: 0,
  issue: '',
})
const { metro, forward } = metroSession
if (!metro.spans?.buffers) {
  const file = 'local/metro-' + date(Date.now()) + '.jsonl'
  try {
    const snaps = fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .slice(-480)
      .map((line) => JSON.parse(line))
      .filter((x) => x.at <= Date.now())
    const seeded = replayMetroSpans(snaps, rail, true)
    if (metro.spans) metro.spans.buffers = seeded.buffers
    else metro.spans = seeded
  } catch {
    metro.spans ??= newMetroSpans()
  }
}
if (!forward.multi) {
  const now = Date.now(),
    day = date(now)
  try {
    const snaps = fs
      .readFileSync('local/blind-' + day + '.jsonl', 'utf8')
      .trim()
      .split('\n')
      .slice(-480)
      .map((line) => JSON.parse(line))
      .filter((x) => x.at <= now)
    forward.multi = seedBlindLive(snaps, day, network, route, rail)
  } catch {
    forward.multi = newBlindLive()
  }
}
// Score only closed minutes after the ingestion window.
let lastStudy
function blindStats(now) {
  const day = date(now),
    file = 'local/blind-' + day + '.jsonl'
  if (!fs.existsSync(file)) return
  if (lastStudy?.day === day && now - lastStudy.at < 60000) return lastStudy
  const rows = fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .flatMap((line) => {
      const snap = JSON.parse(line)
      return snap.raw.map((r) => ({ ...r, received: snap.at / 1000 }))
    })
    .filter((r) => r.at < 60 * Math.floor((now / 1000 - 120) / 60))
  const distinct = distinctUpdates(rows)
  const { reports, matched, errors } = study(distinct, route, rail)
  const receipt = receiptStudy(distinct, route, rail)
  const batch = batchStudy(distinct, route, rail)
  const score = (xs) =>
    xs.length
      ? {
          mae: (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2),
          p95: xs.slice().sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1],
          hits: xs.filter((x) => x <= 15).length,
        }
      : null
  lastStudy = {
    day,
    at: now,
    reports,
    matched,
    current: score(errors.current),
    next: score(errors.next),
    baseline: score(errors.midpoint),
    intervalCurrent: score(errors.intervalCurrent),
    intervalNext: score(errors.intervalNext),
    timedCurrent: score(errors.timedCurrent),
    timedNext: score(errors.timedNext),
    batch: {
      n: batch.current.length,
      ...Object.fromEntries(Object.entries(batch).map(([k, v]) => [k, score(v)])),
    },
    receipt: {
      n: receipt.plain.length,
      plain: score(receipt.plain),
      corrected: score(receipt.corrected),
      current: score(receipt.current),
      baseline: score(receipt.baseline),
    },
  }
  return lastStudy
}
async function refreshMetro() {
  if (metroSession.busy) return metroSession.busy
  if (Date.now() - metroSession.requested < 30000) return
  metroSession.requested = Date.now()
  metroSession.busy = (async () => {
    try {
      const rows = await (
        await get('https://tcgmetro.blob.core.windows.net/stationnames/stations.json')
      ).json()
      const now = Date.now(),
        last = metro.at
      const raw = ingestMetro(metro, rows, now, network, route, rail)
      if (raw.length)
        fs.appendFileSync('local/blind-' + date(now) + '.jsonl', JSON.stringify({ at: now, raw }) + '\n')
      if (metro.at > last) updateMetroSpans(metro.spans, metroTrips(metro, now, route, rail), now, rail)
      if (raw.length) save('local/metro.json', metro)
      if (raw.length) {
        forwardBatch(forward, raw, now / 1000, route, rail)
        updateBlindLive(forward.multi, raw, date(now), now, network, route, rail)
        save('local/metro-forward.json', forward)
      }
      if (metro.at > last) {
        fs.appendFileSync(
          'local/metro-' + date(now) + '.jsonl',
          JSON.stringify({
            at: now,
            trips: metroTrips(metro, now, route, rail),
            stats: metroStats(metro),
          }) + '\n',
        )
      }
      metroSession.issue = ''
    } catch {
      metroSession.issue = '暫時無法更新北捷'
    }
  })()
  await metroSession.busy
  metroSession.busy = null
}
export function setup(server) {
  const pollNotices = () => {
    refreshNotices('tw')
    refreshNotices('tokyo')
  }
  pollNotices()
  const noticeTimer = setInterval(pollNotices, 120000)
  noticeTimer.unref()
  server.httpServer?.once('close', () => clearInterval(noticeTimer))
  refreshTiming()
  const timingTimer = setInterval(refreshTiming, 86400000)
  timingTimer.unref()
  server.httpServer?.once('close', () => clearInterval(timingTimer))
  refreshToei(rail, route, audits.tokyo)
  const tokyoTimer = setInterval(() => refreshToei(rail, route, audits.tokyo), 31000)
  tokyoTimer.unref()
  server.httpServer?.once('close', () => clearInterval(tokyoTimer))
  refreshMetro()
  const metroTimer = setInterval(refreshMetro, 31000)
  metroTimer.unref()
  server.httpServer?.once('close', () => clearInterval(metroTimer))

  let risk,
    working = false
  const poll = async () => {
    update('jp')
    if (working) return
    working = true
    try {
      const clock = Date.now(),
        day = date(clock)
      const state = read('local/risk.json', {
        at: latest.tw?.at,
        delays: Object.fromEntries((latest.tw?.rows || []).map((t) => [t.id, t.delay])),
      })
      risk = assess(state, clock, model, rail, traValidation(audits.tw))
      const scheduleNow = await schedule(day)
      const budget = read('local/budget.json', {})
      risk.used = budget.day === day ? budget.used : 0
      risk = fleetDecision(risk, secondsState(day, scheduleNow, clock), scheduleNow, clock, rail)
      risk.next = Math.max(budget.next || 0, read('local/tdx-limit.json', {}).next || 0)
      const needsHSR =
        !fs.existsSync('local/hsr-' + day + '.json') && read('local/hsr-attempt.json', {}).day !== day
      const calibrate = allowed(risk, budget, clock)
      if (!calibrate && (!needsHSR || !risk.quota.available || clock < risk.next)) return
      if (!process.env.TDX_CLIENT_ID && !fs.existsSync(process.env.LOCALAPPDATA + '/TWRAIL/tdx.xml')) {
        risk.unavailable = true
        return
      }
      if (needsHSR && !calibrate) {
        await tdx(day, clock, risk).catch(() => {})
        return
      }
      await update('tw', clock, risk)
      if (latest.tw?.at > (state.at || 0)) {
        const result = secondsState(day, scheduleNow, Date.now())
        const updated = record(state, latest.tw, risk, result.latest ?? {}, result.outcomes)
        save('local/risk.json', updated)
        const now = Date.now()
        risk = fleetDecision(
          { ...risk, ...assess(updated, now, model, rail, traValidation(audits.tw)) },
          secondsState(day, scheduleNow, now),
          scheduleNow,
          now,
          rail,
        )
      } else risk.unavailable = true
    } catch {
      if (risk) risk.unavailable = true
    } finally {
      await Promise.allSettled(['jp', 'tw', 'tokyo'].map(auditPredictions))
      working = false
    }
  }
  poll()
  const timer = setInterval(poll, 61000)
  timer.unref()
  server.httpServer?.once('close', () => clearInterval(timer))
  server.middlewares.use('/api/rail', async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    const params = new URL(req.url, 'http://localhost').searchParams
    const jp = params.get('region') === 'jp',
      r = jp ? 'jp' : 'tw',
      h = jp ? 9 : 8
    const when = Number(params.get('at')) || Date.now()
    try {
      if (Math.abs(when - Date.now()) > 365 * 86400000) throw Error('日期超出範圍')
      const liveView =
        (params.get('live') === '1' || (!params.has('at') && params.get('live') !== '0')) &&
        Math.abs(Date.now() - when) < 90000
      if (params.get('region') === 'tokyo') {
        const result = await tokyoData(when, rail, !liveView)
        if (liveView) {
          result.precision = liveAudit(audits.tokyo, Date.now(), result.day)
          result.bias = audits.tokyo.bias
        }
        result.notices = noticesAt('tokyo', when, liveView)
        return res.end(JSON.stringify(result))
      }
      const day = date(when, h)
      let snap, history, metroFrame
      if (!liveView) {
        const future = when > Date.now()
        history = replayDay('local/' + r + day + '.jsonl', when, jp ? 300000 : 5400000, rail)
        snap = history.snap
        if (jp && (!snap || future)) snap = { issue: '此時間沒有關西回報' }
        if (!jp && !future) metroFrame = metroAt('local/metro-' + day + '.jsonl', when)
      } else {
        await busy[r]
        snap = latest[r]
      }
      const replay = liveView ? undefined : replayInfo(when, snap, history, metroFrame)
      if (!jp) snap = recentTW(snap, when)
      if (jp && liveView && snap?.at && Date.now() - snap.at > 300000) snap = { issue: 'JR 資料已過期' }
      const result = {
        day,
        risk: jp || !liveView ? null : risk,
        replay,
        precision: liveView ? liveAudit(audits[r], Date.now(), jp ? date(when, 5) : day) : undefined,
        jrWindows: jp ? (liveView ? windowStats(jrWindows) : snap.jrStats) : undefined,
        bias: liveView ? audits[r].bias : undefined,
        calibrated: liveView ? latest[r]?.at : replay.source,
        snap,
        model: { ...(history?.model ?? model), last: undefined },
        trains: [],
      }
      if (!jp) {
        result.notices = noticesAt('tw', when, liveView)
        if (liveView) await metroSession.busy
        result.metro = liveView ? metroTrips(metro, when, route, rail) : metroFrame?.trips || []
        result.metroStats = liveView
          ? {
              ...metroStats(metro),
              issue: metroSession.issue,
              blind: blindStats(Date.now()),
              forward: forwardStats(forward),
              blindMulti: blindLiveStats(forward.multi),
            }
          : metroFrame?.stats
        const [today, yesterday] = await Promise.all([
          schedule(day),
          schedule(date(when - 86400000)).catch(() => []),
        ])
        const previous = date(when - 86400000)
        result.hsr = highSpeed(day, previous)
        result.hsrStatus = result.hsr.length
          ? '已快取'
          : read('local/hsr-attempt.json', {}).issue || '無此日快取'
        result.when = when
        const filter = secondsState(day, today, when)
        result.delayState = filter.trains
        result.startForecasts = filter.starts?.pending
        result.intervalScore = { ...filter.losses, latest: filter.latest, method: strategy(filter.losses) }
        if (liveView) {
          result.intervalScore.lockedMinutes = filter.lockedMinutes
          result.intervalScore.forward = methodSummary(points)
          result.intervalScore.scaleForward = methodSummary(points.scale ?? {})
        }
        result.trains = today.concat(previousService(yesterday, previous))
      }
      res.end(JSON.stringify(result))
    } catch (e) {
      res.statusCode = 503
      res.end(JSON.stringify({ issue: e.message }))
    }
  })
}
