import { attachTracks, readTracks, regionalTracks } from './tracks.js'
import { switchTrack, prepareTurnout, turnoutState } from './turnout.js'
import { trainIdentity, matchesTrain, trainLabel } from './train-identity.js'
import { consistLength, fleet, referenceType } from './fleet.js'
import { showroom } from './showroom.js'
import { noticeIndex } from './notices.js'
import { predictionKey } from './precision.js'
import { rideTarget, watchRide } from './ride-check.js'
import { previewTrack, buildTrack } from './construction.js'
import { connection, timingBuffer, passengerArrival, passedStop, boardingDeadline } from './planner.js'
import { savedNames, saveWorld, readWorld } from './saves.js'
import { market, account } from './operator.js'
import { useGrowth } from './quantized.js'
import { useTraffic } from './tra-traffic.js'
import { cockpit, clearCab, setLever } from './cab.js'
import { atlasIndex, atlasTrips, atlasPlan } from './atlas.js'
import { fresh } from './model.js'
import { inRegion, corridors, jrAreas } from './japan.js'
import './style.css'
import {
  createElement,
  Radar,
  Route,
  TrainFront,
  ChartNoAxesCombined,
  Boxes,
  Settings2,
  MapPin,
  Play,
  Pause,
  Plus,
  Minus,
  LocateFixed,
  ArrowRight,
  X,
  Waypoints,
  TimerReset,
  Search,
  PanelLeftClose,
} from 'lucide'
import { createMap, color } from './map.js'
import { geometry, locate, buildTrips, plans, hh, localTime, clamp, distance } from './engine.js'
import { world, positions, step, timetable, presets, rules } from './sandbox.js'
import { experimentStats } from './sandbox-minutes.js'
const $ = (s) => document.querySelector(s)
const icons = new Map()
function ico(i, size = 18) {
  if (!icons.has(i)) icons.set(i, new Map())
  const cache = icons.get(i)
  if (!cache.has(size)) cache.set(size, createElement(i, { width: size, height: size }).outerHTML)
  return cache.get(size)
}
const contents = new WeakMap()
function updateMarkup(el, html) {
  if (contents.get(el) === html) return
  el.innerHTML = html
  contents.set(el, html)
}
const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (s) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s],
  )
const btn = (act, text, cls = '', id = '') =>
  '<button class="' + cls + '" data-act="' + act + '" data-id="' + esc(id) + '">' + text + '</button>'
const opt = (id, label, v) =>
  '<option value="' + esc(id) + '" ' + (id === v ? 'selected' : '') + '>' + esc(label) + '</option>'
const select = (id, list, v) =>
  '<select id="' +
  id +
  '">' +
  list.map((x) => (Array.isArray(x) ? opt(...x, v) : opt(x, x, v))).join('') +
  '</select>'
const field = (label, content) => '<label>' + label + '</label>' + content
const card = (s) => '<div class="card">' + s + '</div>'
const stat = (a, b) => '<div><small>' + a + '</small><b>' + b + '</b></div>'
const stats = (...args) => '<div class="stats">' + args.join('') + '</div>'
const row = (...args) => '<div class="row">' + args.join('') + '</div>'
const group = (a, b = '') => '<div class="group">' + a + '<small>' + b + '</small></div>'
const empty = (s) => '<div class="empty">' + s + '</div>'
let timer
function toast(s) {
  $('#toast').textContent = s
  clearTimeout(timer)
  timer = setTimeout(() => ($('#toast').textContent = ''), 4200)
}
const tabs = [
  ['雷達', Radar],
  ['乘車', Route],
  ['車站', TrainFront],
  ['路線', Waypoints],
  ['分析', ChartNoAxesCombined],
  ['沙盒', Boxes],
  ['資料', Settings2],
]
let focusPoint,
  atlasNet,
  atlas,
  area = 'tw',
  pref = 13
const national = () => area === 'nation' && !w
let regionalLayout, nationwideLayout
let original,
  net,
  route,
  data,
  core,
  trips = [],
  carriedTrams = [],
  list = [],
  selected = '',
  tab = 0,
  jp = false,
  tokyo = false,
  mode = '3d',
  w = null,
  now = 0,
  rate = 1,
  follow = '',
  live = true,
  at = Date.now(),
  station = '1000',
  line = '',
  query = '',
  from = '1000',
  to = '3300',
  walk = 300,
  sort = '最快抵達',
  planHTML = '',
  pending = null,
  request = 0,
  loadingFrame = 0,
  ready = false,
  filter = '',
  lastClock = 0
let options = [],
  journey = null
function stopJourney() {
  journey = null
  view.journey([])
  $('#journey').hidden = true
}
function trackPlan(index) {
  const item = options[index]
  if (!item) return
  if (staleBoarding(item)) {
    plan()
    toast('上車時間已變動，請確認更新後的班次')
    return
  }
  journey = {
    legs: structuredClone(item.legs),
    index: 0,
    walk,
    to,
    warn: false,
    walkTo: item.walkTo,
    finish: item.arrival,
  }
  drawJourney()
  $('#journey').hidden = false
  showTrip()
}
function drawJourney() {
  view.journey(
    journey.legs.slice(journey.index).flatMap((l) => {
      const t = trips.find((t) => t.id === l.id)
      return l.via.slice(1).map((s, i) => route(l.via[i], s, t?.coast, t?.line).points)
    }),
  )
}
function switchConnection() {
  const j = journey
  if (!j?.alt) return
  const expected = j.alt
  showTrip()
  if (
    !journey ||
    !j.alt ||
    j.alt.arrival !== expected.arrival ||
    j.alt.legs.length !== expected.legs.length ||
    j.alt.legs.some(
      (l, i) =>
        l.id !== expected.legs[i].id ||
        l.start !== expected.legs[i].start ||
        l.origin !== expected.legs[i].origin ||
        l.s !== expected.legs[i].s,
    )
  ) {
    toast('班次已有更新，請確認最新建議')
    return
  }
  j.legs.splice(j.index + 1, Infinity, ...structuredClone(expected.legs))
  j.finish = expected.arrival
  j.walkTo = expected.walkTo
  j.alt = null
  j.altKey = null
  drawJourney()
  showTrip()
  toast('已更新後續班次與到站提醒')
}
function showTrip() {
  if (!journey) return
  const j = journey,
    leg = j.legs[j.index],
    next = j.legs[j.index + 1]
  if (!leg) {
    if (j.walkTo && now < j.finish) {
      $('#journey').innerHTML =
        '<div>步行至 ' +
        name(j.walkTo) +
        ' · 預計 ' +
        hh(j.finish) +
        ' 抵達</div>' +
        btn('untrack', ico(X), 'plain')
      return
    }
    toast('已到達目的站')
    stopJourney()
    return
  }
  const t = trips.find((t) => t.id === leg.id)
  const call = t?.calls.find(
    ([s, , , seq]) => s === leg.s && (leg.arrivalSequence == null || leg.arrivalSequence === seq),
  )
  if (call) {
    leg.arr = passengerArrival(t, t.calls.indexOf(call))
    leg.late = timingBuffer(t, t.calls.indexOf(call))
    if (!next) j.finish = leg.arr + (j.walkTo ? j.walk : 0)
  }
  const left = Math.ceil((leg.arr - now) / 60)
  if (left > 0 && left <= 3 && !j.warn) {
    j.warn = true
    toast('即將抵達 ' + net.stops[leg.s].name + '，請準備下車')
  }
  const onward = next && trips.find((t) => t.id === next.id)
  const activeNotice = rideNotices(t, leg)
  const onwardNotice = rideNotices(onward, next)
  const transfer =
    !onwardNotice?.cancelled &&
    onward?.calls.find(
      (c) =>
        !passedStop(onward, c) &&
        c[0] === next.origin &&
        (next.boardingSequence == null || next.boardingSequence === c[3]),
    )
  if (transfer) {
    const index = onward.calls.indexOf(transfer)
    next.start = boardingDeadline(onward, index)
    next.early = timingBuffer(onward, index, true)
  }
  const arrived = now >= leg.arr
  const missed = next && (!transfer || next.start < leg.arr + j.walk)
  if (arrived && !missed) {
    j.index++
    j.alt = null
    j.altKey = null
    j.warn = false
    showTrip()
    return
  }
  let warning = ''
  if (next) {
    const link = connection(core, next.start - leg.arr, j.walk, leg.late, next.early)
    if (!transfer || link.margin < 0 || onwardNotice?.items.length) {
      const ready = arrived ? Math.ceil(now) : leg.arr + leg.late
      const key = [j.index, ready, next.start, link.margin, !!transfer].join('/')
      if (j.altKey !== key || j.altTrips !== trips) {
        j.altKey = key
        j.altTrips = trips
        const used = new Set(j.legs.slice(0, j.index + 1).map((l) => l.id))
        const alt = plans(
          trips.filter((t) => !used.has(t.id)),
          leg.s,
          j.to,
          ready,
          route,
          core,
          j.walk,
          true,
          true,
        ).find((r) => !r.deficit && !r.exposure && r.legs[0].id !== next.id)
        j.alt = alt
      }
      warning = onwardNotice?.cancelled
        ? '後續班次公告停駛'
        : onwardNotice?.items.length
          ? esc(onwardNotice.items[0].title)
          : !transfer
            ? '後續班次待確認'
            : link.slack < 0
              ? '轉乘時間不足'
              : '轉乘緩衝差 ' + duration(-link.margin)
      const option = j.alt?.legs[0]
      warning += option
        ? '，可改搭 ' +
          hh(option.start).slice(0, 5) +
          ' ' +
          platformName(option.origin) +
          ' ' +
          esc(option.trainLabel)
        : '，請重新規劃'
    } else {
      j.alt = null
      j.altKey = null
    }
  }
  $('#journey').innerHTML =
    '<div><b>' +
    esc(t ? trainLabel(t) : leg.trainLabel) +
    ' → ' +
    name(leg.s) +
    '</b>　' +
    (arrived
      ? '請確認轉乘'
      : now < leg.start
        ? hh(leg.start).slice(0, 5) + ' 開車'
        : '約 ' + left + ' 分後下車') +
    (next ? ' · 轉 ' + esc(onward ? trainLabel(onward) : next.trainLabel) : '') +
    (activeNotice?.cancelled
      ? '<p class="warn">本班公告停駛，請重新規劃</p>'
      : noticeLabel(activeNotice?.items)) +
    '<p class="warn">' +
    warning +
    '</p>' +
    (j.alt ? btn('switchConnection', '改搭此班 · ' + hh(j.alt.arrival).slice(0, 5) + ' 抵達') : '') +
    '</div>' +
    btn('untrack', ico(X), 'plain')
}
const view = createMap(
  (type, id) => {
    if (pending && w) {
      if (type === 'ground') {
        if (pending.quick) {
          pending.points = [id]
          finishDraft()
          return
        }
        pending.points.push(id)
      }
      if (type === 'station' && !pending.quick) pending.to = id
      showDraft()
      return
    }
    if (type === 'train') pick(id)
    if (type === 'station') {
      station = id
      openTab(2)
      clear()
    }
  },
  () => core,
)
function cancelDraft() {
  pending = null
  view.preview([], [])
  $('#construction').hidden = true
  document.body.classList.remove('drawing')
}
function showDraft() {
  const { points, to, from, type, quick } = pending
  const preview = previewTrack(w, pending)
  const vertices = [net.stops[from].p, ...points, ...(to ? [net.stops[to].p] : [])]
  view.preview(preview.path || vertices, vertices)
  const el = $('#construction')
  el.hidden = false
  document.body.classList.add('drawing')
  el.innerHTML =
    '<div class="between"><b>' +
    esc(type) +
    ' · ' +
    name(from) +
    ' → ' +
    (to ? name(to) : esc(pending.name || '既有站')) +
    '</b>' +
    btn('cancelTrack', '取消') +
    '</div>' +
    (quick
      ? '<p>在地圖上點一次，立即建站</p>'
      : '<p>點地圖增加轉彎點。點車站接軌，或以最後一點建站。</p>' +
        (preview.path
          ? group((preview.metres / 1000).toFixed(2) + ' km', preview.price.toLocaleString() + ' 模擬幣')
          : '') +
        (preview.error ? '<small class="warn">' + esc(preview.error) + '</small>' : '') +
        row(
          btn('undoTrack', '復原一點'),
          to ? btn('unlink', '取消接軌') : '',
          !preview.error ? btn('buildNow', '確認施工', 'primary') : '',
        ))
}
function finishDraft() {
  const result = previewTrack(w, pending)
  if (result.error) {
    toast(result.error)
    return
  }
  const id = buildTrack(w, pending)
  if (!id) return
  cancelDraft()
  setNet(w.net)
  station = id
  toast('軌道完工 · ' + result.price.toLocaleString() + ' 模擬幣')
  openTab(2)
}
function setNet(n) {
  stopJourney()
  view.notices(null)
  net = n
  route = geometry(n)
  const layout = n.families ? nationwideLayout : regionalLayout
  attachTracks(route, n, layout, core)
  if (w?.tokyo) route.toeiFares = w.fares
  view.setNet(n, layout)
}
function region(value) {
  area = value
  if (national() && !['最快抵達', '最少轉乘'].includes(sort)) sort = '最快抵達'
  tokyo = value === 'tokyo'
  jp = tokyo || !!jrAreas[value] || value === 'nation'
  $('#region').value = value
  station = from = tokyo
    ? 'JT301'
    : (jrAreas[value]?.[1] ?? (value === 'nation' ? atlas?.hub[pref] : '1000'))
  to = tokyo
    ? 'JT306'
    : (jrAreas[value]?.[2] ?? (value === 'nation' ? atlas?.hub[pref === 27 ? 13 : 27] : '3300'))
  line = ''
  filter = query = planHTML = ''
  if (!net.stops[from]) from = Object.keys(net.stops).find(belongs)
  if (!net.stops[to]) to = from
  view.fly(net.stops[from].p, 11.9)
  focusPoint = net.stops[from].p
}
const belongs = (s) => inRegion(s, jp, tokyo)
const name = (s) => esc(net.stops[s]?.name || s)
const platformName = (s) => (net.stops[s]?.code ? esc(net.stops[s].code) + ' ' : '') + name(s)
const lines = () =>
  national() ? atlas.areas[pref] : Object.keys(net.lines).filter((l) => belongs(net.lines[l][0]))
function choose(k, v) {
  if (national()) {
    const p = net.stops[v].pref
    return row(
      select(k + 'Pref', Object.entries(net.prefs), String(p)),
      select(
        k,
        atlas.stations[p].map((id) => [id, net.stops[id].name + ' · ' + id.slice(2)]),
        v,
      ),
    )
  }
  return select(
    k,
    Object.keys(net.stops)
      .filter(belongs)
      .map((s) => [
        s,
        (net.stops[s].code ? net.stops[s].code + ' · ' : net.stops[s].metro ? '捷運 · ' : '') +
          net.stops[s].name,
      ]),
    v,
  )
}
const badge = (t) =>
  '<span class="badge" style="--c:' + color(t) + '">' + esc(t.jrService || t.kind) + '</span>'
const delay = (t) => (t.delay > 0 ? '<small class="warn">晚 ' + t.delay + ' 分</small>' : '')
const source = () =>
  w
    ? '沙盒模擬'
    : national()
      ? '全國路網 · 模擬'
      : !live
        ? '歷史 / 推演'
        : tokyo
          ? data?.snap?.at
            ? '都營動態與班表'
            : '都營班表推估'
          : data?.snap?.rows
            ? jp
              ? 'JR 區間推估'
              : 'TDX 校正'
            : data?.snap?.prior
              ? '模型推估'
              : '班表推估'
function clear() {
  clearCab()
  selected = follow = ''
  view.stop()
  $('#detail').innerHTML = ''
}
function pick(id, fly = true) {
  selected = id
  follow = ''
  view.stop()
  const v = list.find((x) => x.t.id === id)
  if (!v) {
    clear()
    toast('此班次目前未行駛')
    return
  }
  if (fly) view.fly(v.p, 15.3, 60)
  detail()
  radarList()
}
function demo() {
  clear()
  carriedTrams = []
  now = localTime(at, true)
  trips = atlasTrips(net, atlas, pref, now, line)
  data = { model: fresh(), when: at }
  ready = true
  refresh()
}
async function load() {
  if (national()) {
    demo()
    render()
    return
  }
  const key = ++request
  loadingFrame = key
  try {
    const res = await fetch(
      '/api/rail?region=' +
        (tokyo ? 'tokyo' : jp ? 'jp' : 'tw') +
        '&at=' +
        Math.round(at) +
        '&live=' +
        Number(live),
    )
    const d = await res.json()
    if (key !== request || w) return
    if (!res.ok) throw Error(d.issue)
    data = d
    trips = buildTrips(data, jp, net, route, core)
    carriedTrams = tokyo ? trips.filter((t) => t.tramCarry) : []
    route.notices = noticeIndex(d.notices?.items, net, route, trips)
    view.notices(route.notices)
    now = localTime(at, jp)
    ready = true
    refresh()
    if (tab === 1 && planHTML) plan()
    else if (!tab && $('#query')) {
      title()
      const f = $('#filter')
      if (f)
        f.innerHTML = [
          '所有車種',
          ...new Set(trips.map((t) => t.jrService || t.kind)),
          ...(filter ? [filter] : []),
        ]
          .filter((x, i, a) => a.indexOf(x) === i)
          .map((x) => opt(x, x, filter))
          .join('')
      radarList()
    } else if (tab !== 1 || !$('#panel').children.length) render()
    if (selected) detail()
  } catch (e) {
    if (key === request) {
      toast('同步失敗 · ' + e.message)
      if (!live || !data) {
        trips = []
        list = []
        clear()
        refresh()
        ready = false
      }
      if (!ready)
        $('#panel').innerHTML =
          empty('此時間沒有可用資料') + btn('retry', '重新同步') + btn('reset', '回到現在')
    }
  } finally {
    if (loadingFrame === key) loadingFrame = 0
  }
}
function title() {
  document.body.classList.toggle('analytics', tab === 4)
  $('#title').innerHTML =
    '<div class="between"><h1>' +
    ['列車雷達', '乘車規劃', '車站看板', '路線動態', '學習與分析', '沙盒控制台', '資料中心'][tab] +
    '</h1><span class="status">' +
    source() +
    '</span>' +
    btn('collapse', ico(PanelLeftClose, 16), 'plain') +
    '</div>'
  $('#switch button:first-child').textContent = area === 'nation' ? '路網展示' : '即時世界'
  $('#switch button:first-child').className = w ? '' : 'active'
  $('#switch button:last-child').className = w ? 'active' : ''
  document.body.classList.toggle('sandbox', !!w)
  $('#region').disabled = !!w
}
function openTab(i) {
  if (pending) cancelDraft()
  tab = i
  document.body.classList.remove('collapsed')
  if (innerWidth <= 850) clear()
  render()
}
function render() {
  title()
  $('nav').innerHTML = tabs
    .map(([s, i], j) => btn('tab', ico(i, 21) + s, j === tab ? 'active' : '', j))
    .join('')
  const el = $('#panel')
  if (!ready) {
    el.innerHTML = empty('正在同步鐵路資料…')
    return
  }
  if (national() && (tab === 4 || tab === 6)) {
    el.innerHTML = card(
      '<h3>日本全國 · 國土數值情報</h3>' +
        stats(stat('都道府縣', 47), stat('站群', Object.keys(net.stops).length)) +
        group('站間區段', Object.keys(net.edges).length) +
        group('目前地區', esc(net.prefs[pref])) +
        group('區內站群', atlas.stations[pref].length) +
        '<p>依國土交通省 N02-25 軌道和車站資料模擬。都道府縣依 Data of Japan 邊界估算。列車由 Codelang 產生行駛時間，不代表實際營運、停靠或票價。模擬資料不參與實測評分。</p>' +
        '<p>查看有列車回報的路網</p>' +
        liveLinks(),
    )
    return
  }
  if (national() && tab === 1) {
    el.innerHTML =
      field('出發地區與車站', choose('from', from)) +
      field('目的地區與車站', choose('to', to)) +
      row(btn('swap', '交換起訖'), select('sort', ['最快抵達', '最少轉乘'], sort)) +
      field(
        '換線預留時間',
        select(
          'walk',
          [
            [120, '2 分鐘'],
            [300, '5 分鐘'],
            [600, '10 分鐘'],
          ],
          walk,
        ),
      ) +
      btn('plan', ico(Search) + '搜尋路網路徑', 'full primary') +
      '<p>依鐵路連接推算，含逐站停車和換線時間，不含等車。非實際班表，請向營運公司確認。</p><div id="plans">' +
      planHTML +
      '</div>'
    return
  }
  if (!tab) {
    el.innerHTML =
      (national() ? prefPanel() : '') +
      '<input id="query" placeholder="搜尋營運公司、車次、車站、車種" value="' +
      esc(query) +
      '">' +
      row(
        select('line', ['所有路線', ...lines()], line),
        select('filter', ['所有車種', ...new Set(trips.map((t) => t.jrService || t.kind))], filter),
      ) +
      '<div id="radarList"></div>'
    radarList()
  }
  if (tab === 1) {
    el.innerHTML =
      field('出發站', choose('from', from)) +
      field('目的站', choose('to', to)) +
      row(btn('swap', '交換起訖'), select('sort', ['最快抵達', '穩健轉乘', '最少轉乘', '最低估價'], sort)) +
      field(
        '站內步行時間',
        select(
          'walk',
          [
            [120, '2 分鐘'],
            [300, '5 分鐘'],
            [600, '10 分鐘'],
          ],
          walk,
        ),
      ) +
      btn('plan', ico(Search) + '搜尋班次', 'full primary') +
      '<p>' +
      (tokyo
        ? '東京都交通局班表及動態推算，票價取自 GTFS，限都營路網內。'
        : jp
          ? 'JR 西日本依當前區間推演。京都、神戶線等部分快速車依同類班次推估通過站。停靠與時間僅供模擬。'
          : '使用當前時間及當日班表，北捷依近期進站資料推演，最多轉乘兩次。') +
      (jp ? '' : ' 票價為距離試算。') +
      '穩健轉乘優先避開公告區段，再比較首班上車及轉乘緩衝，最後比較抵達時間。同站出發假設已在月台，缺少誤差資料時每班預留 90 秒。</p><div id="plans">' +
      planHTML +
      '</div>'
  }
  if (tab === 2) {
    const board = []
    for (const t of trips)
      for (const [i, call] of t.calls.entries()) {
        const [s, a, d] = call
        if (s === station && d >= now && !passedStop(t, call, i))
          board.push({ t, i, a, d, deadline: boardingDeadline(t, i) })
      }
    el.innerHTML =
      choose('station', station) +
      (national()
        ? group(
            '沿線',
            atlas.adj[station]
              .map((e) => e.family)
              .filter((x, i, a) => a.indexOf(x) === i)
              .map(esc)
              .join('、'),
          )
        : '') +
      row(btn('locate', ico(MapPin) + '定位'), btn('start', '由此出發')) +
      group('到站 / 開車', name(station)) +
      (board
        .sort((a, b) => a.d - b.d)
        .slice(0, 30)
        .map(({ t, i, a, d, deadline }) =>
          card(
            '<div class="between">' +
              badge(t) +
              ' <b>' +
              esc(trainLabel(t)) +
              '</b> → ' +
              name(t.calls.at(-1)[0]) +
              delay(t) +
              '</div>' +
              noticeLabel(route.notices?.forTrain(t).all) +
              '<p class="mono">' +
              hh(a) +
              ' / ' +
              hh(d) +
              (deadline < d
                ? deadline < now
                  ? '<br>已過建議上車時間，請確認月台資訊'
                  : '<br>請於 ' + hh(deadline) + ' 前到月台'
                : '') +
              boardPlatform(t, i) +
              '</p>',
          ),
        )
        .join('') || empty(national() ? '本站尚無模擬班次' : '今日已無已知班次'))
  }
  if (tab === 3) {
    const path = net.lines[line || lines()[0]] || []
    el.innerHTML =
      noticeCard() +
      (national() ? prefPanel() : '') +
      select('line', lines(), line) +
      group('沿線車站', path.length + ' 站') +
      path
        .map((s) =>
          btn(
            'station',
            '<span>' +
              name(s) +
              '</span><small>' +
              list.filter((v) => v.a === s).length +
              ' 班駛往下一站</small>',
            'full between',
            s,
          ),
        )
        .join('')
  }
  if (tab === 4 && tokyo && !w) {
    el.innerHTML =
      replayCard() +
      precisionCard() +
      tokyoCard() +
      card(
        stats(stat('運行中', list.length), stat('營運路線', lines().length)) +
          '<p>依車站和路線學習回報偏差，每組至少五筆且歷史測試有改善才套用校正。官方回報修訂與獨立到站實測分開評分。</p>',
      )
    return
  }
  if (tab === 4) {
    const m = w ? w.model : data.model
    const sections = Object.entries(m.sections).filter(([k]) => w || k.startsWith('TRA:') !== jp)
    el.innerHTML =
      (w ? '<div id="minuteExperiment">' + minuteCard() + '</div>' : '') +
      replayCard() +
      tokyoCard() +
      precisionCard() +
      jrCard() +
      intervalCard() +
      metroCard() +
      riskCard() +
      card(
        stats(stat('模型版本', 'v' + m.version), stat('觀測樣本', m.samples)) +
          group('區間觀測間隔平均誤差', m.tests ? m.mae.toFixed(1) + ' 秒' : '等待重複觀測') +
          (w
            ? '<p>依車種與站間區段學習行駛秒數。候選估計在下一次觀測誤差較低時才採用。</p>'
            : jp
              ? '<p>即時模式的上方統計合併台日觀測。以下只列 JR 西日本的站間觀測間隔。</p>'
              : '<p>即時模式的上方統計合併台日觀測。下方台鐵秒數是兩批回報的間隔，不用來推算行車時間。缺少有效動態時依班表與可用誤點推估。</p>'),
      ) +
      card(
        stats(stat('運行中', list.length), stat('有延誤紀錄', list.filter((v) => v.t.delay > 0).length)),
      ) +
      group('推估受前車影響', list.filter((v) => v.t.constraint).length + ' 班') +
      group(!jp && !w ? '台鐵回報間隔' : '已學習區間', sections.length + ' 組') +
      (sections
        .sort((a, b) => b[1].n - a[1].n)
        .slice(0, 60)
        .map(([k, s]) => {
          const [kind, p] = k.split(':'),
            [a, b] = p.split('-')
          return card(
            name(a) +
              ' → ' +
              name(b) +
              ' · ' +
              esc(kind) +
              '<p>' +
              s.n +
              ' 筆 · ' +
              s.value +
              ' 秒 · 舊版 ' +
              (s.history.join(' / ') || '—') +
              '</p>',
          )
        })
        .join('') || empty('持續收集站間觀測中'))
  }
  if (tab === 5) el.innerHTML = controls()
  if (tab === 6)
    el.innerHTML =
      replayCard() +
      noticeCard() +
      tokyoCard() +
      riskCard() +
      metroCard() +
      card(
        '<h3>' +
          (tokyo
            ? '東京都交通局 · 6 線'
            : jp
              ? 'JR 西日本 · ' + Object.keys(corridors).length + ' 線'
              : '台灣鐵路 · 高鐵與北捷') +
          '</h3>' +
          group('班次資料', trips.length + ' 筆') +
          group('資料日期', esc(data.day)) +
          (jp && data.snap?.feeds
            ? group('回報路線', data.snap.feeds.length + ' / ' + Object.keys(corridors).length)
            : '') +
          (!jp
            ? group('台灣高鐵', data.hsr?.length ? data.hsr.length + ' 班 · 班表推估' : esc(data.hsrStatus))
            : '') +
          group(
            '動態來源',
            esc(data.snap?.issue || (data.snap?.at ? hh(localTime(data.snap.at, jp)) : '無歷史快照')),
          ) +
          (tokyo
            ? '<p>班表與列車動態 © 東京都交通局 · ODPT，CC BY 4.0<br>路網加工自國土交通省 N02-25<br>地圖 © OpenStreetMap 貢獻者</p>'
            : '<p>台鐵 ODS 每日班表 · TDX 即時動態<br>TDX 依風險自動校正<br>JR 西日本列車走行位置 · 每分鐘更新<br>日本路網加工自國土交通省「國土數值情報」鐵道資料 N02-25<br>地圖與路網 © OpenStreetMap 貢獻者</p>'),
      ) +
      card(
        '<h3>位置精度</h3><p>列車沿近似軌跡推算。模型、股道與月台為示意。JR 區間內位置與延伸班次為模擬，不能作為搭乘依據。</p>',
      ) +
      (w ? '' : btn('retry', '立即讀取', 'full'))
}
function matches(v) {
  const t = v.t,
    q = query.trim().toLowerCase().replaceAll('台', '臺')
  return (
    (!filter || (t.jrService || t.kind) === filter) &&
    (!line ||
      (t.line
        ? t.line === line || (jp && net.lines[line]?.includes(v.a) && net.lines[line]?.includes(v.b))
        : net.lines[line]?.includes(v.a) || net.lines[line]?.includes(v.b))) &&
    (!q ||
      matchesTrain(t, q) ||
      t.kind.includes(q) ||
      t.jrService?.includes(q) ||
      (jp && String(t.dest || '').includes(q)) ||
      t.calls.some(([s]) => net.stops[s].name.replaceAll('台', '臺').includes(q)))
  )
}
function rideNotices(t, leg) {
  if (!t || !leg || !route.notices) return null
  const info = route.notices.forTrain(t)
  const i = t.calls.findIndex(
    (c) => c[0] === leg.origin && (leg.boardingSequence == null || c[3] === leg.boardingSequence),
  )
  const j = t.calls.findIndex(
    (c, k) => k >= i && c[0] === leg.s && (leg.arrivalSequence == null || c[3] === leg.arrivalSequence),
  )
  return { cancelled: info.cancelled, items: info.segment(Math.max(0, i), j < 0 ? t.calls.length - 1 : j) }
}
function noticeLabel(items) {
  return items?.length
    ? '<small class="warn service-note">' +
        esc([...new Set(items.map((a) => a.title))].join(' · ')) +
        '</small>'
    : ''
}
function noticeCard() {
  const info = data?.notices
  if (!info || w) return ''
  const provider = tokyo ? '東京都營' : '台鐵'
  const url = tokyo
    ? 'https://www.kotsu.metro.tokyo.jp/'
    : 'https://www.railway.gov.tw/tra-tip-web/tip/tip007/tip711/blockList'
  return card(
    '<div class="between"><h3>' +
      provider +
      ' · 營運公告</h3><a class="notice-source" href="' +
      url +
      '" target="_blank" rel="noopener noreferrer">官方網站 ↗</a></div>' +
      (info.unavailable
        ? '<p>未取得此時段的有效公告，請查閱官方網站。</p>'
        : group(
            (live ? '最近讀取' : '歷史紀錄') + (info.issue ? ' · 更新失敗' : ''),
            hh(localTime(info.received, jp)),
          ) +
          (info.items.length
            ? info.items
                .map(
                  (a) =>
                    '<div class="notice-item"><b>' + esc(a.title) + '</b><p>' + esc(a.text) + '</p></div>',
                )
                .join('') +
              (route.notices?.paths.length || route.notices?.stations.length
                ? btn('noticeMap', '地圖查看公告範圍', 'full') +
                  '<p>虛線或圓點標示公告範圍。區間不明時標示整條路線，實際受影響班次請查閱公告。</p>'
                : '<p>無法定位公告範圍，請查閱官方網站。</p>')
            : '<p>' +
              (info.count ? info.count + ' 組路線 · ' : '') +
              '未見生效公告。個別列車仍可能誤點。</p>')),
  )
}
function alertButton() {
  return route.notices
    ? btn('notices', '營運公告 · ' + route.notices.items.length + ' 則　查看範圍', 'full notice-btn')
    : ''
}
function radarList() {
  const el = $('#radarList')
  if (!el) return
  const center = focusPoint || view.map.getCenter().toArray()
  const items = list
    .filter(matches)
    .map((v) => ({ v, metres: distance(v.p, center) }))
    .sort((a, b) => a.metres - b.metres)
    .map((item) => item.v)
  const inactive =
    !w &&
    !jp &&
    !filter &&
    !line &&
    query.trim() &&
    !items.some((v) => v.t.id === query.trim()) &&
    data?.intervalScore?.latest?.unconfirmed?.find((x) => x.id === query.trim())
  const header =
    alertButton() +
    (national() && query.trim() ? atlasSearch(query) : '') +
    (inactive
      ? card(
          '<h3>' +
            esc(trainLabel(inactive)) +
            ' 次 · 終點狀態未確認</h3>' +
            group('最近回報站點', name(inactive.station)) +
            group('批次時間', hh(localTime(data.intervalScore.latest.at, false))) +
            group('班表加回報誤點的終點時間', hh(inactive.end)) +
            '<p>回報時已超過這個時間，無法確認列車是否仍在行駛。</p>',
        )
      : '') +
    (inactive && !items.length ? '' : group('運行中列車', items.length + ' 班 · 依距離排序')) +
    (!items.length && !inactive ? empty('目前沒有符合條件的列車') : '')
  // Keep the existing buttons when a map move only changes distance order.
  if (!el.firstElementChild) el.append(document.createElement('div'), document.createElement('div'))
  const [info, rows] = el.children
  updateMarkup(info, header)
  const existing = new Map(Array.from(rows.children, (node) => [node.dataset.id, node]))
  let next = rows.firstElementChild
  for (const { t, a, b, speed } of items) {
    const id = String(t.id)
    const node = existing.get(id) || document.createElement('button')
    if (!existing.has(id)) {
      node.dataset.act = 'pick'
      node.dataset.id = id
      node.className = 'trip'
    }
    existing.delete(id)
    node.classList.toggle('active', t.id === selected)
    updateMarkup(
      node,
      '<div class="between"><b>' +
        esc(trainLabel(t)) +
        '</b>' +
        delay(t) +
        '<small>' +
        Math.round(speed * 3.6) +
        ' km/h</small></div><p>' +
        badge(t) +
        name(a) +
        ico(ArrowRight, 14) +
        name(b) +
        '</p>',
    )
    if (node !== next) rows.insertBefore(node, next)
    next = node.nextElementSibling
  }
  for (const node of existing.values()) node.remove()
}
const duration = (s) =>
  s < 60 ? s + ' 秒' : Math.floor(s / 60) + ' 分' + (s % 60 ? ' ' + (s % 60) + ' 秒' : '')
function transferNote(leg, previous) {
  const link = leg.connection
  const detail = previous && (leg.kind === '北捷' || previous.kind === '北捷' || previous.startReserve)
  if (!link) return ''
  return (
    '<small class="' +
    (link.margin < 0 ? 'warn' : '') +
    '">扣除步行餘 ' +
    duration(link.slack) +
    ' · ' +
    (link.margin < 0 ? '緩衝差 ' + duration(-link.margin) : '已預留 ' + duration(link.reserve)) +
    (detail
      ? '<br>前車晚到預留 ' + duration(previous.late) + ' · 接續車提早預留 ' + duration(leg.early)
      : '') +
    '</small>'
  )
}
function staleBoarding(item) {
  const first = item.legs[0]
  const link = first.boarding || first.connection
  const time = first.start - (first.walkFrom ? walk : 0)
  return time < now || (link?.margin >= 0 && time - link.reserve < now)
}
function boardingNote(leg) {
  const link = leg.boarding
  if (!link?.reserve) return ''
  return link.margin < 0
    ? '<small class="warn">可能提早開車，已過建議上車時間 ' +
        hh(leg.start - link.reserve) +
        '，請確認月台資訊</small>'
    : '<small>建議 ' +
        hh(leg.start - link.reserve) +
        ' 前到月台 · 預留 ' +
        duration(link.reserve) +
        '</small>'
}
function atlasSearch(q) {
  const norm = (s) =>
    s
      .normalize('NFKC')
      .replace(
        /[廣島國驛櫻澤濱縣關龍區兒鐵臺]/g,
        (c) => '広島国駅桜沢浜県関竜区児鉄台'['廣島國驛櫻澤濱縣關龍區兒鐵臺'.indexOf(c)],
      )
      .replace(/駅$/, '')
  const term = norm(q.trim())
  if (!term) return ''
  const matches = Object.keys(net.stops).filter((id) => norm(net.stops[id].name).includes(term))
  matches.sort(
    (a, b) =>
      Number(norm(net.stops[b].name) === term) - Number(norm(net.stops[a].name) === term) ||
      atlas.adj[b].length - atlas.adj[a].length,
  )
  return matches.length
    ? group('全國站名', matches.length + ' 站群') +
        matches
          .slice(0, 8)
          .map((id) =>
            btn(
              'atlasStation',
              name(id) + '<small>' + esc(net.prefs[net.stops[id].pref]) + ' · ' + id.slice(2) + '</small>',
              'full between',
              id,
            ),
          )
          .join('')
    : ''
}
function liveLinks() {
  return Object.entries({ ...jrAreas, tokyo: ['日本東京'] })
    .map(([k, [label]]) => btn('jrArea', label.slice(2), '', k))
    .join(' ')
}
function prefPanel() {
  return (
    field('都道府縣 · 47 地區', select('pref', Object.entries(net.prefs), String(pref))) +
    '<p>' +
    esc(net.prefs[pref]) +
    ' · ' +
    atlas.stations[pref].length +
    ' 站群 · 展示車次，非實際班表</p>' +
    '<details><summary>切換至列車回報</summary>' +
    liveLinks() +
    '</details>'
  )
}
function plan() {
  if (national()) {
    options = []
    const path = atlasPlan(atlas, from, to, walk, sort === '最少轉乘')
    planHTML = !path
      ? empty(from === to ? '請選擇不同車站' : '沒有連通的鐵路路徑，未納入渡輪與站外步行。')
      : card(
          stats(
            stat('模擬時間', duration(path.seconds)),
            stat('軌道路程', (path.metres / 1000).toFixed(1) + ' km'),
          ) +
            group('換線', path.legs.length - 1 + ' 次') +
            path.legs
              .map(
                ({ family, ids }) =>
                  '<h3>' +
                  esc(family) +
                  '</h3>' +
                  row(
                    btn('station', name(ids[0]), '', ids[0]),
                    btn('station', name(ids.at(-1)), '', ids.at(-1)),
                  ) +
                  '<details><summary>沿線 ' +
                  ids.length +
                  ' 站</summary><p>' +
                  ids.map(name).join(' → ') +
                  '</p></details>',
              )
              .join(''),
        )
    $('#plans').innerHTML = planHTML
    view.journey(path?.steps.map((e) => net.edges[e.key]) ?? [])
    return
  }
  const results = plans(trips, from, to, now, route, core, walk, sort === '穩健轉乘')
  if (sort === '最少轉乘') results.sort((a, b) => a.legs.length - b.legs.length)
  if (sort === '最低估價') results.sort((a, b) => a.price - b.price)
  options = results.slice(0, 10)
  const fastest = results.reduce((best, r) => (r.arrival < best.arrival ? r : best), results[0])
  const difference = options[0]?.arrival - fastest?.arrival
  planHTML =
    alertButton() +
    (sort === '穩健轉乘' && difference > 0
      ? card(
          '穩健首選比最快方案晚 ' +
            duration(Math.ceil(difference)) +
            ' 抵達。最快方案預計 ' +
            hh(fastest.arrival) +
            ' 抵達。' +
            btn('fastest', '查看最快抵達', 'full'),
        )
      : '') +
    (options
      .map((r, index) =>
        card(
          '<div class="between"><b>' +
            hh(r.arrival) +
            ' 抵達</b><small>' +
            (tokyo && r.legs.every((l) => l.fare != null && l.origin.startsWith('JT')) && r.price > 0 && !w
              ? '約 ¥' + r.price
              : jp
                ? '票價待查'
                : r.legs.every((l) => l.kind === '高鐵')
                  ? '標準對號 NT$' + r.price
                  : '約 NT$' + r.price) +
            '</small></div>' +
            r.legs
              .map(
                (l, i) =>
                  (l.walkFrom
                    ? '<p>步行轉乘 ' + platformName(l.walkFrom) + ' → ' + platformName(l.origin) + '</p>'
                    : '') +
                  '<div class="path">' +
                  esc(l.trainLabel) +
                  (l.kind === '高鐵'
                    ? ''
                    : ' · ' +
                      esc(
                        (tokyo || l.kind === '北捷') && l.line ? l.line.replace(/^都營 · /, '') : l.kind,
                      )) +
                  '<p>' +
                  hh(l.start) +
                  ' ' +
                  platformName(l.origin) +
                  ' → ' +
                  hh(l.arr) +
                  ' ' +
                  platformName(l.s) +
                  '</p>' +
                  (l.arr > l.published
                    ? '<small class="warn">公告到站 ' +
                      hh(l.published) +
                      '，推估晚 ' +
                      duration(l.arr - l.published) +
                      '</small>'
                    : '') +
                  (l.dwellCut
                    ? '<small class="warn">預估縮短停站 ' + l.dwellCut + ' 秒，已計入上車時間</small>'
                    : '') +
                  boardingNote(l) +
                  transferNote(l, r.legs[i - 1]) +
                  noticeLabel(l.notices) +
                  '</div>',
              )
              .join('') +
            (r.walkTo ? '<p>步行至 ' + platformName(r.walkTo) + ' · ' + walk / 60 + ' 分鐘</p>' : '') +
            btn('track', '地圖與到站提醒', 'full', index),
        ),
      )
      .join('') || empty('此時間無可用班次'))
  $('#plans').innerHTML = planHTML
}
function labelById(id) {
  const train = trips.find((t) => t.id === id)
  return train ? trainLabel(train) : '識別碼 ' + id
}
function turnoutPanel(v, c) {
  const box = $('#turnout')
  if (!box || !c) return
  const plan = c.turnout,
    path = v.path
  const state = turnoutState(path, c.d, plan)
  const signature = state ? [plan.side, state.canCancel].join('/') : c.switchedAt == null ? 'ready' : 'done'
  if (box.dataset.mode !== signature) {
    box.dataset.mode = signature
    if (!state) {
      box.innerHTML =
        '<div class="between"><b>另建模擬副線</b><small>' +
        (c.switchedAt != null ? '已回主線 · 已解鎖' : '臨時配置') +
        '</small></div>' +
        row(btn('turnout', '↖ 左側副線', '', '-1'), btn('turnout', '↗ 右側副線', '', '1')) +
        '<small>自動減速至 45 km/h 以下，通過副線後回主線。</small>'
    } else {
      const y = plan.side === 1 ? 30 : 6
      const top = 36 - y
      box.innerHTML =
        '<div class="between"><b>' +
        (plan.side === 1 ? '右' : '左') +
        '側副線</b><small id="switchStatus"></small></div>' +
        '<svg viewBox="0 0 242 38" role="img" aria-label="主線與副線進路示意"><path d="M6 ' +
        top +
        'H236" stroke="#506477" stroke-width="3"/>' +
        '<path id="switchDiagram" d="M6 ' +
        top +
        'H28 C54 ' +
        top +
        ' 54 ' +
        y +
        ' 80 ' +
        y +
        ' H162 C188 ' +
        y +
        ' 188 ' +
        top +
        ' 214 ' +
        top +
        ' H236" fill="none" stroke="#66dfc4" stroke-width="3" stroke-linecap="round"/>' +
        '<circle cx="28" cy="' +
        top +
        '" r="4" fill="#ffca75"/><circle cx="214" cy="' +
        top +
        '" r="4" fill="#ffca75"/>' +
        '<circle id="switchDot" r="5" fill="white" stroke="#142738" stroke-width="2"/></svg>' +
        '<div class="between"><small id="switchDistance"></small><small>限速 45 km/h</small></div>' +
        (state.canCancel
          ? btn('turnout', '取消換軌', 'full', '0')
          : '<small>進路鎖定中 · 車尾通過後解除</small>')
    }
  }
  if (!state) return
  $('#switchStatus').textContent = state.text
  $('#switchDistance').textContent = (c.d < path.entry ? '距道岔 ' : '距解鎖 ') + state.left + ' m'
  const diagram = $('#switchDiagram')
  const marks = [plan.start - 65, path.entry, path.inside, path.exit, path.merge, path.clear]
  const points = [0, 22, 81, 163, 222, diagram.getTotalLength()]
  let i = 0
  while (i < 4 && v.d > marks[i + 1]) i++
  const u = clamp((v.d - marks[i]) / (marks[i + 1] - marks[i]), 0, 1)
  const p = diagram.getPointAtLength(points[i] + u * (points[i + 1] - points[i]))
  $('#switchDot').setAttribute('cx', p.x)
  $('#switchDot').setAttribute('cy', p.y)
}
function followTurnout() {
  mode = '3d'
  follow = 'turnout'
  if (rate > 5) rate = 1
  view.map.stop()
  view.show(list, selected, follow)
  timeline()
  $('#detail').scrollTop = 0
  $('#turnout')?.scrollIntoView({ block: 'nearest' })
}
function trialSection(v) {
  // Prefer the current interval. A short metro hop may require combining
  // adjacent stops for a demonstration run on the same route.
  const t = v.t
  for (let span = 1; span <= 3; span++) {
    for (let j = 0; j < t.calls.length - 1; j++) {
      const i = (v.i + j) % (t.calls.length - 1)
      if (!t.calls[i + span]) continue
      const a = t.calls[i][0],
        b = t.calls[i + span][0]
      if (a === b) continue
      const base = route(a, b, t.coast, t.line)
      if (span > 1) {
        const parts = t.calls
          .slice(i, i + span)
          .flatMap(([s], k) => route(s, t.calls[i + k + 1][0], t.coast, t.line).sections)
        if (parts.join('/') !== base.sections.join('/')) continue
      }
      for (const d of [Math.ceil(consistLength(t, core)) + 10, 0]) {
        const trial = prepareTurnout(t, base, d, 0, 1, core)
        if (trial && prepareTurnout(t, base, d, 0, -1, core)) return { a, b, len: base.len, span, d }
      }
    }
  }
}
function approachDemo(area) {
  if (w) return
  if (!regionalLayout) return toast('尚未取得配線圖資')
  const japan = area === 'jp'
  const ids = japan ? ['0461', '0408', '0409'] : ['1030', '1040', '1050']
  const ref = japan ? '5' : '1A'
  const t = {
    id: japan ? 'JP05' : 'TW1A',
    simulation: true,
    delay: 0,
    kind: japan ? '普通' : '區間',
    line: japan ? '西日本旅客鉄道 · JR 京都線' : '國營臺灣鐵路股份有限公司 · 縱貫線北段',
    cars: japan ? 8 : 10,
    assigned: { 1: ref },
    calls: ids.map((s, i) => [s, 36000 + 180 * i, 36025 + 180 * i]),
  }
  const check = geometry(original)
  attachTracks(check, original, regionalLayout, core)
  const path = check.running(t)[0]
  if (path.track?.platform !== ref) return toast('本站配線未載入')
  const first = path.track.branches[0] ?? path.track.switches[0] ?? path.len - 300
  const start = Math.max(0, Math.min(first - 145, path.len - 370))
  const next = world((japan ? '高槻' : '樹林') + '進站 · ' + ref, original, [t], 36025, japan, '駕駛體驗')
  next.area = area
  next.flags.demand = false
  enter(next)
  Object.assign(w.cars[t.id], { d: start, speed: 100 })
  refresh()
  pick(t.id, false)
  followTurnout()
  $('#detail').scrollTop = 0
}
function offerTrial() {
  const v = list.find((x) => x.t.id === selected)
  if (!v || w) return
  const trial = trialSection(v)
  if (!trial) return toast('這班車沿途沒有足夠的換軌距離，請選擇較長的區間')
  const { t } = v
  const { a, b, len, span, d } = trial
  modal(
    '<h2>模擬換軌</h2>' +
      group(esc(trainLabel(t)), name(a) + ' → ' + name(b)) +
      '<p>在獨立沙盒試跑，從主線駛入副線，再自動回主線。道岔與副線為模擬配置。' +
      (span > 1 ? '試跑途中不停站。' : '') +
      '</p>' +
      row(btn('tryTurnout', '↖ 左側副線', '', '-1'), btn('tryTurnout', '↗ 右側副線', 'primary', '1')),
  )
  for (const button of document.querySelectorAll('#modal [data-act=tryTurnout]'))
    button.onclick = () => {
      const clock = Math.floor(now)
      const end = clock + Math.ceil((len - d) / 12.5) + 20
      // Only copy identity and rolling stock. Live time corrections and
      // station indices refer to a different timetable.
      const run = {
        calls: [
          [a, clock, clock],
          [b, end, end],
        ],
        delay: 0,
      }
      for (const k of [
        'id',
        'trainNo',
        'kind',
        'jrService',
        'line',
        'simulation',
        'metro',
        'toei',
        'number',
        'coast',
        'hsr',
        'cars',
        'modelKey',
        'color',
      ])
        run[k] = t[k]
      const trialWorld = world('換軌試跑 · ' + trainLabel(t), net, [run], clock, jp, '駕駛體驗')
      trialWorld.flags.demand = false
      Object.assign(trialWorld, { area, pref, tokyo, trial: t.id })
      if (tokyo) trialWorld.fares = route.toeiFares
      $('dialog').close()
      enter(trialWorld)
      w.cars[t.id].d = d
      refresh()
      pick(t.id, false)
      requestTurnout(+button.dataset.id)
    }
}
function requestTurnout(side) {
  const v = list.find((x) => x.t.id === selected)
  if (!v || !w) return
  const resume = w.trial === selected && w.cars[selected].switchedAt === w.now
  const error = switchTrack(w, v.t, route, core, side)
  if (error) return toast(error)
  refresh()
  if (side) {
    toast('')
    if (resume && !rate) rate = 1
    followTurnout()
  } else toast('已取消換軌，維持主線')
}
function detail() {
  const v = list.find((v) => v.t.id === selected)
  if (!v) {
    clear()
    return
  }
  const { t, a, b } = v,
    c = w?.cars[t.id]
  const identity = trainIdentity(t)
  const drift = !w && data.risk?.fleet?.perTrain?.[t.id]
  $('#detail').dataset.segment = v.a + '-' + v.b
  $('#detail').innerHTML =
    '<div class="between"><h2>' +
    esc(identity.label) +
    '</h2>' +
    delay(t) +
    btn('close', ico(X), 'plain') +
    '</div><div class="operator-name">' +
    badge(t) +
    ' ' +
    esc(identity.company) +
    (identity.prefix && !t.simulation && !t.operator ? '<br>來源未提供正式車次' : '') +
    '</div><div class="between">' +
    name(a) +
    ico(ArrowRight) +
    name(b) +
    '</div><div id="telemetry"></div>' +
    noticeLabel(route.notices?.forTrain(t).all) +
    row(
      btn('follow', '追蹤', '', 'follow'),
      btn('follow', '看道岔', '', 'turnout'),
      btn('follow', '賞景', 'primary', 'right'),
      btn('follow', '車頭', '', 'cab'),
      btn('follow', '車窗', '', 'window'),
      btn('follow', '自由', '', ''),
    ) +
    (c
      ? platformSelect(v) + '<section id="turnout"></section>'
      : btn('trialSwitch', '模擬換軌 · 沙盒試跑', 'full switchTrial')) +
    '<p>' +
    (t.toei && !w
      ? t.realtime
        ? '都營 GTFS 動態'
        : t.tramCarry
          ? '都電回報中斷 · 沿用近期延誤'
          : '都營班表推估'
      : t.hsr && !w
        ? '台灣高鐵 · 班表推估'
        : t.metro && !w
          ? '北捷進站推算 · 暫編識別碼'
          : w || jp || t.observed
            ? source()
            : data?.snap?.prior
              ? '模型推估'
              : '班表推估') +
    ' · ' +
    t.cars +
    ' 節示意編組' +
    (w && t.operator ? ' · ' + esc(t.operator) + ' 鐵路' : '') +
    (t.toei && !w ? '<br>下一站公告到站 ' + hh(t.calls[v.i + 1][1]) : '') +
    (t.spanOffsets && !w
      ? '<br>北捷多站校正 · 已調整 ' + Object.keys(t.spanOffsets).length + ' 個後續站'
      : '') +
    (t.tramTimes?.[t.calls[v.i + 1][3]] != null && !w
      ? '<br>都電推估採用近期多站回報'
      : t.tramFloor?.[t.calls[v.i + 1][3]] && !w
        ? '<br>都電推估採用車輛回報與班表站間時距'
        : '') +
    (t.toei && t.measured && !w
      ? '<br>車輛回報 ' +
        hh(localTime(t.measured * 1000, true)) +
        (t.uncertainty ? ' · 來源不確定度 ' + t.uncertainty + ' 秒' : '')
      : '') +
    (jp && t.dest
      ? '<br>' + esc(t.line) + ' · 往 ' + esc(t.dest) + ' · 模擬至 ' + name(t.calls.at(-1)[0])
      : '') +
    (t.observed ? ' · 觀測 ' + name(t.observed) : '') +
    (drift
      ? '<br>本班偏移風險 ' +
        Math.round(drift.risk * 100) +
        '% · ' +
        drift.age +
        ' 分鐘前觀測<br>同誤點組 ' +
        drift.n +
        ' 筆 · 比對分鐘回報'
      : '') +
    (!w && t.jrService
      ? '<br>' +
        esc(t.jrService) +
        (t.rapidZone ? ' · 部分區間快速' : '') +
        (t.skipped
          ? ' · 依同類班次推估通過 ' +
            t.skipped +
            ' 站 <a class="notice-source" href="' +
            esc(t.patternSource) +
            '" target="_blank" rel="noopener noreferrer">參考班次 ↗</a>' +
            (t.reverseSource
              ? ' · <a class="notice-source" href="' +
                esc(t.reverseSource) +
                '" target="_blank" rel="noopener noreferrer">含反向推估 ↗</a>'
              : '')
          : ' · 停站待核對')
      : '') +
    (!w && t.quantized
      ? '<br>分鐘回報 ' +
        t.quantized.n +
        ' 筆 · 最近延誤 ' +
        t.quantized.minute +
        ' 分' +
        (t.quantized.methodSamples
          ? '<br>依同組 ' +
            t.quantized.methodSamples +
            ' 筆改用' +
            (t.quantized.method === 'filter' ? '站間追回時間推估' : '沿用最近誤點')
          : '') +
        (t.quantized.passing ? '<br>沿途通過 ' + name(t.quantized.station) + ' · 不停靠' : '')
      : '') +
    (!w && t.startForecast?.shifts[v.i + 1]
      ? '<br>起程推估 +' +
        t.startForecast.shifts[v.i + 1] +
        ' 秒 · 參考當日 ' +
        t.startForecast.n +
        ' 班，請依表定時間上車'
      : '') +
    (!w && t.stationShift
      ? '<br>在站至下一站校正 ' +
        (t.stationShift > 0 ? '+' : '') +
        t.stationShift +
        ' 秒 · 同區間 ' +
        t.stationSpan.samples +
        ' 筆'
      : '') +
    (!w && t.window?.applied
      ? (t.window.directSamples
          ? '<br>同路段中位數校正 '
          : t.window.clockStart
            ? '<br>位置切換時間校正 '
            : '<br>站間校正 ') +
        (t.windowShift > 0 ? '+' : '') +
        t.windowShift +
        (t.window.directSamples ? ' 秒 · 同路段 ' : ' 秒 · 同組 ') +
        (t.window.directSamples || t.window.samples) +
        ' 筆'
      : '') +
    (!w && t.approachShift ? '<br>仍在站間 · 已含續報修正 +' + t.approachShift + ' 秒，依原時間候車' : '') +
    (!w && t.approachShift && t.window?.recheck?.passageSamples
      ? '<br>參考同方向路段 ' + t.window.recheck.passageSamples + ' 筆通過時間範圍'
      : '') +
    (t.prediction
      ? '<br>推測下一個回報站 ' +
        name(t.prediction.station) +
        ' · ' +
        t.prediction.confidence +
        '%（' +
        t.prediction.n +
        ' 筆）'
      : '') +
    (!w && t.sharedDelay
      ? '<br>同向前車增延 × ' + (t.trafficFactor ?? 1) + ' · 後續預留最多 ' + duration(t.sharedDelay)
      : '') +
    (t.constraint
      ? ' · 前車 ' +
        esc(labelById(t.constraint.leader)) +
        ' 影響約 ' +
        Math.ceil(t.constraint.seconds / 60) +
        ' 分'
      : '') +
    '</p>' +
    btn(
      'modelView',
      referenceType(t) ? '查看代表車型 · ' + fleet[referenceType(t)].label : '示意編組 · 查看車模圖鑑',
      'full',
    ) +
    (live && !w && rideTarget(v, data.precision, net.stops, Date.now())
      ? btn('rideCheck', '車上定位核對下一站', 'full')
      : '') +
    (c
      ? '<hr>' +
        row(btn('manual', c.manual ? '自動駕駛' : '手動駕駛'), btn('doors', c.doors ? '關門' : '開門')) +
        (c.manual
          ? field(
              '動力 / 煞車',
              '<input class="full" id="drive" type="range" min="-15" max="10" value="' +
                (c.power - c.brake) +
                '">',
            )
          : '') +
        row(btn('go', '放行'), btn('hold', '延遲 3 分'), btn('remove', '移除')) +
        btn('repair', '維修列車', 'full')
      : '')
  telemetry()
}
function boardPlatform(t, i) {
  const paths = route.running?.(t)
  const ref = t.assigned?.[i] || t.platforms?.[t.calls[i][3]]
  const name = ref || paths?.[i - 1]?.track?.platform || paths?.[i]?.track?.departure
  return name
    ? ' · ' +
        esc(name) +
        (jp ? ' 番線' : ' 月台') +
        (t.assigned?.[i] ? '（沙盒指定）' : ref ? '（班表）' : '（推估）')
    : ''
}
function platformSelect(v) {
  const refs = route.platforms?.(v.path)
  return refs?.length
    ? field('下一站月台', select('platform', [['', '自動選路'], ...refs], v.t.assigned?.[v.i + 1] || ''))
    : ''
}
function trackInfo(v) {
  const plan = v.path.track
  if (v.path.siding) return '<p>沙盒臨時副線 · 模擬換軌</p>'
  if (!plan?.mapped) {
    const scheduled = v.t.platforms?.[v.t.calls[v.i + 1][3]]
    return '<p>' + (scheduled ? '班表 ' + esc(scheduled) + ' 月台 · ' : '') + '配線不足，沿既有路線推估</p>'
  }
  const junction = plan.branches.find((x) => x >= v.d - 10)
  const ahead = plan.switches.find((x) => x > v.d)
  const platform = plan.platform
    ? esc(plan.platform) + (jp ? ' 番線 · ' : ' 月台 · ') + plan.source
    : plan.requested
      ? '班表 ' + esc(plan.requested) + ' 月台 · 尚未對應'
      : '月台未標號'
  return (
    '<p>' +
    name(v.b) +
    ' ' +
    platform +
    '</p><small>' +
    (plan.all === plan.mapped ? '自動進路' : '部分區段推估') +
    ' · ' +
    (junction != null
      ? junction - v.d < 10
        ? '正在換軌'
        : '距換軌 ' + Math.ceil(junction - v.d) + ' m'
      : ahead
        ? '前方道岔 ' + Math.ceil(ahead - v.d) + ' m'
        : '本段通過 ' + plan.switches.length + ' 處道岔') +
    '</small>'
  )
}
function telemetry() {
  const v = list.find((x) => x.t.id === selected)
  if (!v || !$('#telemetry')) return
  if ($('#detail').dataset.segment !== v.a + '-' + v.b) {
    detail()
    return
  }
  const audit = !w && live && data.precision
  if (w) turnoutPanel(v, w.cars[selected])
  const frozen = w?.cars[selected]?.frozen
  const cutIndex =
    !w && v.t.quantized?.dwellCuts
      ? v.t.calls.findIndex((call, i) => i >= v.i && call[2] >= now && v.t.quantized.dwellCuts[i])
      : -1
  const key = audit && predictionKey(v.t, v.i + 1, audit.day)
  const locked = audit?.locked?.[key]
  const near = audit?.revisions?.[key]
  updateMarkup(
    $('#telemetry'),
    stats(
      stat('推估 km/h', Math.round(v.speed * 3.6)),
      stat(
        frozen ? '分鐘盲測 · 鎖定到站' : w ? '表定到站' : '推估到站',
        hh(frozen?.expected ?? (w ? v.t.calls : v.t.motion || v.t.calls)[v.i + 1][1]),
      ),
    ) +
      trackInfo(v) +
      (locked
        ? '<p>首次鎖定 ' +
          hh(localTime(locked[0], jp)) +
          ' · 預估到站 ' +
          hh(localTime(locked[1], jp)) +
          '</p>'
        : '') +
      (near
        ? '<p>進站前再估 ' +
          hh(localTime(near[0], jp)) +
          ' · 預估到站 ' +
          hh(localTime(near[1], jp)) +
          '</p>'
        : '') +
      (!w && v.anchored
        ? '<small>位置依 ' + name(v.t.quantized.station) + ' 的站點回報校正 · 非實測到站時間</small>'
        : '') +
      (cutIndex >= 0
        ? '<p>' +
          name(v.t.calls[cutIndex][0]) +
          ' 預估縮短停站 ' +
          v.t.quantized.dwellCuts[cutIndex] +
          ' 秒 · ' +
          hh(v.t.calls[cutIndex][2]) +
          ' 開車</p>'
        : '') +
      (!w && v.t.bounds ? '<p>推估範圍 ' + v.t.bounds[v.i + 1].map(hh).join(' – ') + '</p>' : '') +
      (!w && v.t.startReserve?.[v.i + 1]
        ? '<p>下一站轉乘預留晚到 ' + duration(v.t.startReserve[v.i + 1]) + '</p>'
        : '') +
      (!w && v.t.quantized?.rangeSamples?.[v.i + 1]
        ? '<small>依 ' + v.t.quantized.rangeSamples[v.i + 1] + ' 筆相近誤點與行程時距回報調整範圍</small>'
        : '') +
      (w
        ? '<br><small>載客 ' +
          w.cars[selected].people +
          ' 人 · 受損 ' +
          Math.floor(w.cars[selected].wear) +
          '%</small>'
        : ''),
  )
}
function minuteCard() {
  const model = w.experiment
  const s = experimentStats(model)
  const rate = (x) => (x.n ? ((100 * x.hits) / x.n).toFixed(1) + '%' : '等待樣本')
  return card(
    '<h3>沙盒 · 分鐘資料盲測</h3>' +
      group(
        '已核對 / 等待到站',
        (model?.scored || 0) + ' / ' + Math.max(0, (model?.issued || 0) - (model?.scored || 0)) + ' 筆',
      ) +
      (s.n
        ? stats(
            stat('誤差 ≤ 15 秒', rate({ ...s.candidate, n: s.n })),
            stat('平均絕對誤差', s.candidate.mae + ' 秒'),
          ) +
          group('已有同路段紀錄 / 總樣本', s.learned + ' / ' + s.n + ' 筆') +
          '<small>分鐘中點基準 → 站間模型</small>' +
          group('平均絕對誤差', s.baseline.mae + ' → ' + s.candidate.mae + ' 秒') +
          group('誤差 P95', s.baseline.p95 + ' → ' + s.candidate.p95 + ' 秒') +
          group('15 秒內', s.baseline.hits + ' → ' + s.candidate.hits + ' 筆') +
          group('提前至少 60 秒 · ' + s.ahead.n + ' 筆', rate(s.ahead)) +
          group(esc(labelById(s.last.id)) + ' · ' + name(s.last.station), s.last.error + ' 秒偏差') +
          group('鎖定 / 模擬到站', hh(s.last.expected) + ' / ' + hh(s.last.actual))
        : '<p>等待列車從車站發車並完成第一段。複製世界時已在途中行駛的區段不計。</p>') +
      group('缺少發車預測，未計分', (model?.unmatched || 0) + ' 筆') +
      '<p>發車時依分鐘班表、站距和限速鎖定預測，停車後核對模擬秒數。統計最近 5,000 筆，不列入真實路網實測。</p>',
  )
}
let saves = []
function controls() {
  const menu =
    row(btn('new', '建立世界', 'primary'), btn('live', '回真實世界')) +
    (saves.length
      ? row(
          select(
            'saveList',
            saves.map((s) => [s, s.slice(5)]),
          ),
          btn('read', '載入'),
        )
      : '')
  if (!w)
    return (
      menu +
      card(
        '<h3>進站換軌 · 實際配線</h3><p>使用模擬班次，沿已繪製的道岔進站。可在通過分岔前變更下一站月台。</p>' +
          row(btn('approach', '樹林 · 1A 月台', '', 'tw'), btn('approach', '高槻 · 5 番線', '', 'jp')),
      ) +
      card(
        '<h3>從這一刻開始</h3><p>複製目前路網和班次，獨立駕駛、調度或經營。可先選擇歷史時間，再從該時刻建立世界。</p>',
      )
    )
  return (
    menu +
    group(esc(w.name), esc(w.preset)) +
    '<div id="money"></div>' +
    btn('business', '候車需求與公司比較', 'full') +
    row(btn('save', '儲存世界'), btn('add', '加開列車')) +
    field(
      '調度優先目標',
      select(
        'goal',
        [
          [0, '降低誤點'],
          [1, '增加通行量'],
          [2, '減少等待'],
          [3, '轉乘銜接'],
          [4, '節能'],
        ],
        w.goal,
      ),
    ) +
    field('票價', '<input id="fare" type="number" min="0" max="5000" value="' + w.fare + '">') +
    group('車站調度') +
    choose('controlStation', station) +
    row(
      btn('red', w.red.includes(station) ? '開放號誌' : '紅燈'),
      btn('closed', w.closed.includes(station) ? '重開車站' : '封站'),
    ) +
    btn('build', '從此站延伸軌道', 'full') +
    group('世界規則') +
    Object.entries(rules)
      .map(
        ([k, v]) =>
          '<label class="toggle">' +
          v +
          '<input type="checkbox" data-rule="' +
          k +
          '" ' +
          (w.flags[k] ? 'checked' : '') +
          '></label>',
      )
      .join('') +
    group('運行紀錄') +
    '<div id="log"></div>'
  )
}
function businessPanel() {
  const m = market(w),
    co = m.company
  const num = (x) => Math.floor(x).toLocaleString()
  const ledger = (label, o) =>
    card(
      '<h3>' +
        label +
        '</h3>' +
        stats(stat('上車人次', num(o.count)), stat('累計損益', num(o.income - o.cost))) +
        group('票價 / 資金', num(o.fare) + ' / ' + num(o.balance)) +
        group('收入 / 支出', num(o.income) + ' / ' + num(o.cost)),
    )
  const queues = Object.entries(m.queues)
    .filter(([, q]) => q > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
  return (
    '<h2>營運概況</h2><small>沙盒時間 ' +
    hh(w.now) +
    ' · 模擬幣</small>' +
    ledger('自營鐵路', w) +
    (w.flags.rival || co.departures
      ? ledger('AI 鐵路', co) +
        group(
          w.flags.rival ? esc(co.status) : '已停止加開',
          co.departures + ' 班 / ' + Object.keys(m.routes).length + ' 條服務',
        ) +
        group(
          '近期載客率 / 發車間隔',
          (co.load == null ? '待到站' : co.load + '%') + ' / ' + Math.round(co.frequency / 60) + ' 分',
        ) +
        (w.flags.rival ? group('下次排班評估', hh(w.nextAI)) : '')
      : '') +
    group('候車最多的方向', '選擇路段加開班次') +
    (w.flags.demand && queues.length
      ? queues
          .map(([k, q]) => {
            const [a, b] = k.split('-')
            return btn(
              'serve',
              '<span class="between">' +
                name(a) +
                ' → ' +
                name(b) +
                '<b class="accent">' +
                num(q) +
                ' 人</b></span>',
              'trip',
              k,
            )
          })
          .join('')
      : '<p>目前沒有候車乘客</p>') +
    (co.history.length
      ? group('AI 近期加班車') +
        co.history
          .slice(0, 4)
          .map((r) => {
            const st = m.routes[r.key]
            return card(
              '<div class="between"><b>' +
                esc(trainLabel({ ...r, operator: 'AI' })) +
                ' · ' +
                esc(r.line) +
                '</b><small>' +
                hh(r.at) +
                '</small></div><p>' +
                name(r.from) +
                ' → ' +
                name(r.to) +
                ' · ' +
                r.cars +
                ' 節</p><small>預估 ' +
                r.expected +
                ' 人次 · ' +
                (st ? '同路段累計損益 ' + num(st.income - st.cost) : '等待結算') +
                '</small>' +
                (w.cars[r.id] && !w.cars[r.id].done ? btn('watchAI', '查看列車', 'full', r.id) : ''),
            )
          })
          .join('')
      : '') +
    '<p>候車量依時段及車站連線數模擬。乘客先搭上可用列車，每段乘車計一次票價，到站結算營運成本。</p>'
  )
}
function modal(html) {
  $('#modal').innerHTML = html
  $('dialog').showModal()
}
const rideChecks = new Map()
const rideRegion = () => (tokyo ? 'tokyo' : jp ? 'jp' : 'tw')
const rideLabels = { inside: '區間全在 15 秒內', outside: '區間全在 15 秒外', uncertain: '跨過 15 秒界線' }
let stopRide
function endRide() {
  stopRide?.()
  stopRide = undefined
}
$('dialog').addEventListener('close', endRide)
window.addEventListener('pagehide', endRide)
document.addEventListener('visibilitychange', () => {
  if (document.hidden && stopRide) {
    endRide()
    $('dialog').close()
  }
})
function checkRide() {
  const v = list.find((x) => x.t.id === selected)
  const target = live && !w && rideTarget(v, data.precision, net.stops, Date.now())
  if (!target) return toast('尚無可核對的下一站預測')
  const region = rideRegion()
  const id = region + '|' + target.key
  const stamp = (ms) => hh(localTime(ms, jp)) + '.' + String(ms % 1000).padStart(3, '0')
  if (rideChecks.has(id)) return toast('本站已核對，請至學習與分析查看')
  const day = data.precision.day
  const following = []
  const seen = new Set([target.station])
  for (let i = v.i + 1; i <= v.i + 2 && v.t.calls[i + 1]; i++) {
    const station = v.t.calls[i + 1][0]
    const key = predictionKey(v.t, i + 1, day)
    if (!key || !net.stops[station]?.p || seen.has(station) || rideChecks.has(region + '|' + key)) break
    seen.add(station)
    following.push({ station, i, key })
  }
  modal(
    '<h2>車上定位核對</h2>' +
      group('車次 / 下一站', esc(trainLabel(v.t)) + ' · ' + name(target.station)) +
      group('首次鎖定的預估到站', hh(localTime(target.expected, jp))) +
      '<p>只在已搭上這班車時啟用。保持此視窗開啟，裝置會依速度和站距辨識停車。關閉、切到背景、偵測完成或滿 10 分鐘就停止。</p>' +
      (following.length
        ? '<label><input type="checkbox" id="rideSeries">連續核對至 ' +
          name(following.at(-1).station) +
          '（最多 ' +
          (following.length + 1) +
          ' 站）</label><p>下一站有鎖定預測時，另用前一站偏差試算。下車前請停止定位。</p>'
        : '') +
      '<p>平台不傳送或儲存定位座標。比較結果只留在這個分頁，重新整理即清除。定位可能誤判臨時停車，不列入正式實測，也不調整全網預測。</p>' +
      '<div id="rideStatus"><div id="rideLog"></div><div id="rideMessage" role="status"></div></div><button class="full primary" id="rideStart">我已上車，啟用定位</button><button class="full" id="rideClose">取消</button>',
  )
  const status = $('#rideMessage'),
    start = $('#rideStart'),
    close = $('#rideClose')
  close.onclick = () => {
    endRide()
    $('dialog').close()
  }
  start.onclick = () => {
    if (stopRide || !live || w || region !== rideRegion() || Date.now() - target.issued > 600000) {
      status.textContent = '這筆預測已過期，請重新選取列車。'
      return
    }
    const series = $('#rideSeries')
    if (!series?.checked) following.length = 0
    if (series) series.disabled = true
    start.remove()
    close.textContent = '停止定位並關閉'
    status.textContent = '等待定位授權與連續定位…'
    stopRide = watchRide(
      navigator.geolocation,
      target,
      core,
      (message, done, active) => {
        status.textContent = active ? net.stops[active.station].name + ' · ' + message : message
        if (active?.trial)
          status.textContent +=
            ' · 原預測 ' + stamp(active.expected) + ' · 前站校正試算 ' + stamp(active.trial.expected)
        if (done) {
          endRide()
          close.textContent = '關閉'
        }
      },
      (result, signal, active, done) => {
        if (done) {
          endRide()
          close.textContent = '關閉'
        }
        rideChecks.set(region + '|' + active.key, { region, ...result })
        const range = (x) => (x.low / 1000).toFixed(3) + ' – ' + (x.high / 1000).toFixed(3) + ' 秒'
        $('#rideLog').innerHTML +=
          group(name(active.station), rideLabels[result.verdict]) +
          group('偵測停車區間', stamp(signal.left) + ' – ' + stamp(signal.right)) +
          group('可能絕對偏差', range(result)) +
          (result.near ? group('進站前再估偏差', range(result.near)) : '') +
          (result.bounded ? group('限幅校正試算偏差', range(result.bounded)) : '') +
          (result.trial ? group('前站校正試算偏差', range(result.trial)) : '')
        status.textContent = done ? '已停止定位。' : '繼續核對下一站…'
      },
      () => {
        const item = following.shift()
        if (!item) return
        return (now) => {
          if (!live || w || region !== rideRegion()) return
          const next = rideTarget({ t: v.t, i: item.i }, data.precision, net.stops, now)
          if (next?.key === item.key) return next
        }
      },
      (key) => (live && !w && region === rideRegion() ? data.precision?.revisions?.[key] : undefined),
    )
  }
}
function create() {
  modal(
    '<h2>建立沙盒世界</h2>' +
      field(
        '世界名稱',
        '<input id="worldName" maxlength="32" value="' +
          (tokyo
            ? '都營東京'
            : national()
              ? net.prefs[pref]
              : jp
                ? jrAreas[area]?.[0] || '日本鐵路'
                : '環島鐵路') +
          ' ' +
          (saves.length + 1) +
          '">',
      ) +
      field('起始資料', select('origin', ['複製目前世界', '空白路網', '自訂世界'])) +
      field('規則', select('preset', Object.keys(presets))) +
      btn('create', '開始模擬', 'full primary'),
  )
}
function enter(world) {
  ++request
  clear()
  w = world
  jp = w.jp
  live = false
  rate = 1
  now = w.now
  trips = w.trips
  setNet(w.net)
  pref = w.pref || 13
  region(w.area ?? (w.tokyo ? 'tokyo' : jp ? 'jp' : 'tw'))
  if (w.tokyo) route.toeiFares = w.fares
  station = from
  refresh()
  openTab(5)
  timeline()
}
function timeBar() {
  return (
    btn('pause', ico(rate ? Pause : Play, 16)) +
    select(
      'speed',
      [
        [1, '1×'],
        [5, '5×'],
        [10, '10×'],
        [60, '60×'],
        [360, '360×'],
      ],
      rate || 1,
    ) +
    '<span id="simclock" class="mono"></span>' +
    (w
      ? '<span style="flex:1" class="sub">沙盒 · ' + esc(w.name) + '</span>' + btn('save', '存檔')
      : '<input aria-label="時間" id="seek" type="range" min="0" max="86399" value="' +
        Math.floor(now) +
        '">' +
        btn('date', ico(TimerReset)) +
        btn('reset', '現在', live ? 'on' : ''))
  )
}
function timeline() {
  $('#time').innerHTML = timeBar()
  $('#tools').innerHTML =
    [
      ['2d', '2D'],
      ['3d', '3D 實景'],
      ['street', '街圖'],
      ['rail', '路網'],
    ]
      .map(([id, s]) => btn('mode', s, mode === id ? 'on' : '', id))
      .join('') +
    btn('minus', ico(Minus, 16)) +
    btn('plus', ico(Plus, 16)) +
    btn('home', ico(LocateFixed, 17))
}
function refresh(fraction = 0) {
  // Enforce expiry even between refreshes or when the browser loses its connection.
  if (!w && tokyo && carriedTrams.length) {
    carriedTrams = carriedTrams.filter((t) => {
      if (at <= (t.tramCarry.at + 180) * 1000) return true
      delete t.tramCarry
      buildTrips({ ...data, trains: [t] }, jp, net, route, core)
      return false
    })
  }
  view.lighting((now / 3600) % 24, w?.flags.weather)
  list = w
    ? positions(w, route, core, fraction)
    : trips
        .map((t) => (route.notices?.forTrain(t).cancelled ? null : locate(t, now, route, core)))
        .filter(Boolean)
  view.show(
    list.filter((v) => matches(v) || v.t.id === selected),
    selected,
    undefined,
    live || rate > 0,
  )
  if (selected && !list.some((v) => v.t.id === selected)) clear()
  telemetry()
  const experiment = w && $('#minuteExperiment')
  if (experiment) {
    const version = [w.experiment?.issued, w.experiment?.scored, w.experiment?.unmatched].join('/')
    if (experiment.dataset.version !== version) {
      experiment.dataset.version = version
      experiment.innerHTML = minuteCard()
    }
  }
  cockpit(
    follow,
    w,
    list.find((x) => x.t.id === selected),
    core,
    net,
  )
  if ($('#money')) {
    if ($('dialog').open && $('#business')) {
      const el = $('#business')
      if (el.dataset.second !== String(w.now) && !el.matches(':has(button:active)')) {
        el.dataset.second = w.now
        el.innerHTML = businessPanel()
      }
    }
    updateMarkup(
      $('#money'),
      card(
        '<small>營運資金</small><div class="big accent">' +
          Math.floor(w.balance).toLocaleString() +
          '</div>' +
          stats(
            stat('上車人次', w.count.toLocaleString()),
            stat('損益', (w.income - w.cost).toLocaleString()),
          ) +
          (w.flags.rival
            ? group('AI 鐵路 · ' + market(w).company.departures + ' 班', market(w).company.status)
            : ''),
      ),
    )
    updateMarkup($('#log'), w.log.map((s) => '<p>' + esc(s) + '</p>').join(''))
  }
}
function seek(sec) {
  stopJourney()
  if (w) return
  at += (sec - now) * 1000
  now = sec
  live = false
  rate = 1
  timeline()
  load()
}
async function back(resetRegion = false) {
  const ticket = ++request
  loadingFrame = 0
  const target = $('#region').value
  if (target === 'nation' && !atlasNet) {
    loadingFrame = ticket
    ready = false
    $('#panel').innerHTML = empty('載入日本全國鐵路圖資…')
    try {
      const res = await fetch('/japan.json')
      if (!res.ok) throw Error('atlas')
      const [n, layout] = await Promise.all([res.json(), readTracks('atlas')])
      nationwideLayout = layout
      if (ticket !== request) return
      atlas = atlasIndex(n, core)
      atlasNet = n
      loadingFrame = 0
    } catch {
      if (ticket !== request) return
      loadingFrame = 0
      $('#region').value = area
      ready = true
      render()
      toast('全國圖資下載失敗，請重試')
      return
    }
  }
  w = null
  clear()
  cancelDraft()
  live = true
  at = Date.now()
  rate = 1
  setNet(target === 'nation' ? atlasNet : original)
  if (resetRegion) region($('#region').value)
  ready = false
  data = null
  trips = []
  list = []
  tab = 0
  render()
  timeline()
  await load()
  render()
}
document.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-act]')
  if (!button || (!ready && !['retry', 'reset', 'live'].includes(button.dataset.act))) return
  const { act, id } = button.dataset,
    c = w?.cars[selected]
  if (act === 'tab') {
    if (document.body.classList.contains('onboard')) clear()
    openTab(+id)
  }
  if (act === 'atlasStation' && national()) {
    pref = net.stops[id].pref
    line = query = filter = ''
    demo()
    station = id
    view.fly(net.stops[id].p, 14)
    openTab(2)
    return
  }
  if (act === 'jrArea') {
    $('#region').value = id
    await back(true)
    return
  }
  if (act === 'retry') load()
  if (act === 'collapse') document.body.classList.add('collapsed')
  if (act === 'live') back(!!w)
  if (act === 'sandbox') w ? openTab(5) : create()
  if (act === 'mode') {
    clearCab()
    mode = id
    view.stop()
    follow = ''
    view.view(id)
    timeline()
  }
  if (act === 'plus') view.map.zoomIn()
  if (act === 'minus') view.map.zoomOut()
  if (act === 'home') view.fly(net.stops[from].p, 11.9)
  if (act === 'pick') pick(id)
  if (act === 'approach') approachDemo(id)
  if (act === 'trialSwitch') offerTrial()
  if (act === 'turnout') requestTurnout(+id)
  if (act === 'close') clear()
  if (act === 'distance') button.textContent = ['近景', '特寫', '遠景'][view.scenicDistance()]
  if (act === 'follow') {
    follow = id
    if (id === 'cab' && w && rate > 1) rate = 1
    if (id) mode = '3d'
    timeline()
    if (id) view.map.stop()
    view.show(list, selected, id)
  }
  if (act === 'station') {
    station = id
    openTab(2)
    view.fly(net.stops[id].p, 15)
  }
  if (act === 'locate') {
    view.fly(net.stops[station].p, 17, 60)
    if (innerWidth <= 850) document.body.classList.add('collapsed')
  }
  if (act === 'start') {
    from = station
    openTab(1)
  }
  if (act === 'modelView') {
    const t = list.find((v) => v.t.id === selected)?.t
    if (!t) return
    const key = referenceType(t)
    modal(
      '<h2>車模圖鑑</h2>' +
        select(
          'stockSelect',
          Object.entries(fleet).map(([id, s]) => [id, s.label]),
          key ?? 'thsr',
        ) +
        '<canvas id="coach" aria-label="拖曳旋轉列車模型"></canvas>' +
        '<div class="row"><button data-shot="front">車頭特寫</button><button data-shot="side">側面全景</button></div>' +
        (w || national()
          ? row(btn('useModel', '套用至此列車', 'primary'), btn('resetModel', '還原外觀'))
          : '') +
        '<p>拖曳旋轉，滾輪縮放。' +
        (key ? '本班以 ' + fleet[key].label + ' 作為外觀參考。' : '本班使用通用示意車模。') +
        '依照片建模，實際配車與編組以營運單位為準。</p>',
    )
    if (w || national()) {
      const modelKey = t.id
      for (const action of ['useModel', 'resetModel'])
        $('#modal [data-act="' + action + '"]').onclick = () => {
          if (w?.cars[modelKey]?.turnout) return toast('出清道岔後可變更車型')
          const train = trips.find((x) => x.id === modelKey)
          if (train) {
            if (action === 'useModel') train.modelKey = $('#stockSelect').value
            else delete train.modelKey
          }
          $('dialog').close()
          refresh()
          detail()
        }
    }
    const close = showroom($('#coach'), $('#stockSelect'))
    $('dialog').addEventListener('close', close, { once: true })
  }
  if (act === 'plan') plan()
  if (act === 'fastest') {
    sort = $('#sort').value = '最快抵達'
    plan()
  }
  if (act === 'track') trackPlan(+id)
  if (act === 'rideCheck') checkRide()
  if (act === 'clearRideChecks') {
    for (const [key, x] of rideChecks) if (x.region === rideRegion()) rideChecks.delete(key)
    render()
  }
  if (act === 'switchConnection') switchConnection()
  if (act === 'untrack') stopJourney()
  if (act === 'notices') {
    openTab(3)
    $('#panel').scrollTop = 0
  }
  if (act === 'noticeMap' && route.notices) {
    clear()
    view.fitPaths([
      ...route.notices.paths.map((x) => x.points),
      ...route.notices.stations.map((x) => [x.point]),
    ])
  }
  if (act === 'swap') {
    if (national()) stopJourney()
    ;[from, to] = [to, from]
    planHTML = ''
    render()
  }
  if (act === 'pause') {
    const leavingLive = live
    rate = rate ? 0 : 1
    live = false
    timeline()
    title()
    if (leavingLive && !w) load()
  }
  if (act === 'frame' && !w && Number.isFinite(+id)) {
    stopJourney()
    at = +id
    now = localTime(at, jp)
    live = false
    rate = 0
    timeline()
    await load()
  }
  if (act === 'reset') back()
  if (act === 'date')
    modal(
      '<h2>選擇回放或推演時間</h2><p>使用當地時間。歷史動態取自本機已保存的快照，無快照時台鐵會用已快取的班表。</p><input type="datetime-local" id="when" value="' +
        new Date(at + (jp ? 9 : 8) * 3600000).toISOString().slice(0, 16) +
        '">' +
        btn('jump', '前往', 'primary full'),
    )
  if (act === 'jump') {
    const ms = Date.parse($('#when').value + (jp ? '+09:00' : '+08:00'))
    if (Number.isFinite(ms)) {
      at = ms
      now = localTime(ms, jp)
      live = false
      rate = 0
      $('dialog').close()
      timeline()
      load()
    }
  }
  if (act === 'new') create()
  if (act === 'create') {
    const origin = $('#origin').value,
      copy = structuredClone(net)
    if (origin === '自訂世界') {
      copy.edges = {}
      copy.lines = {}
      copy.stops = { [from]: copy.stops[from] }
      copy.structures = {}
    }
    const next = world(
      $('#worldName').value || '未命名',
      copy,
      origin === '複製目前世界' ? trips : [],
      now,
      jp,
      $('#preset').value,
      w?.model || data.model,
    )
    $('dialog').close()
    next.area = area
    next.pref = pref
    next.tokyo = tokyo
    if (tokyo) next.fares = route.toeiFares
    enter(next)
  }
  if (act === 'save' && w) {
    try {
      const key = await saveWorld(w)
      saves = [key, ...saves.filter((s) => s !== key)]
      toast('已存入此瀏覽器')
      if (tab === 5) render()
    } catch {
      toast('存檔失敗，請確認瀏覽器允許儲存且空間足夠')
    }
  }
  if (act === 'read') {
    try {
      const loaded = await readWorld($('#saveList').value)
      if (!loaded) return toast('找不到這個存檔')
      if (loaded.net.families && !nationwideLayout) nationwideLayout = await readTracks('atlas')
      enter(loaded)
    } catch {
      return toast('無法讀取存檔')
    }
  }
  if (!w) return
  if (act === 'business') modal('<div id="business">' + businessPanel() + '</div>')
  if (act === 'watchAI') {
    $('dialog').close()
    pick(id)
  }
  if (act === 'add' || act === 'serve') {
    const [start, end] = act === 'serve' ? id.split('-') : [station, to]
    modal(
      '<h2>加開列車</h2>' +
        field('起點', choose('a', start)) +
        field(
          '中途停靠（選填）',
          select(
            'via',
            [
              ['', '直達'],
              ...Object.keys(net.stops)
                .filter(belongs)
                .map((s) => [s, net.stops[s].name]),
            ],
            '',
          ),
        ) +
        field('終點', choose('b', end)) +
        field(
          '幾分鐘後進站（停留 25 秒後開車）',
          '<input id="minutes" type="number" min="0" max="1440" value="0">',
        ) +
        field('班次數（最多 48 班）', '<input id="repeatRuns" type="number" min="1" max="48" value="1">') +
        field('發車間隔（分鐘）', '<input id="frequency" type="number" min="1" max="180" value="10">') +
        field('每班車廂數', '<input id="carCount" type="number" min="1" max="12" value="6">') +
        '<small id="runError" class="warn"></small>' +
        btn('addRun', '確認加開', 'primary full'),
    )
  }
  if (act === 'addRun') {
    const runs = timetable(
      w,
      [$('#a').value, $('#via').value, $('#b').value].filter(Boolean),
      w.now + clamp(+$('#minutes').value, 0, 1440) * 60,
      route,
      +$('#repeatRuns').value,
      +$('#frequency').value,
      +$('#carCount').value,
    )
    const t = runs[0]
    if (!t) {
      $('#runError').textContent = '請選擇不同且有軌道連接的車站'
      return
    }
    if (t) {
      $('dialog').close()
      refresh()
      if (t.calls[0][1] === now) pick(t.id)
      if (runs.length > 1 || t.calls[0][1] !== now)
        toast('已排入 ' + runs.length + ' 班 · 末班 ' + hh(runs.at(-1).calls[0][2]))
    }
  }
  if (act === 'cancelTrack') cancelDraft()
  if (act === 'undoTrack' && pending) {
    pending.points.pop()
    showDraft()
  }
  if (act === 'unlink' && pending) {
    pending.to = ''
    showDraft()
  }
  if (act === 'buildNow' && pending) finishDraft()
  if (act === 'build' && !w.flags.build) return toast('請先開啟自由建設')
  if (act === 'build')
    modal(
      '<h2>從 ' +
        name(station) +
        ' 延伸</h2>' +
        field('新站名稱', '<input id="newStation" maxlength="24" placeholder="請輸入站名">') +
        select('type', ['地面', '高架', '隧道']) +
        btn('draw', '點一下立即建站', 'full') +
        field(
          '或接至現有車站',
          select(
            'connectTo',
            [
              ['', '在地圖上選擇'],
              ...Object.keys(net.stops)
                .filter((s) => belongs(s) && s !== station)
                .map((s) => [s, net.stops[s].name]),
            ],
            '',
          ),
        ) +
        btn('survey', '繪製曲線與預覽造價', 'primary full'),
    )
  if (act === 'draw' || act === 'survey') {
    const quick = act === 'draw',
      label = $('#newStation').value.trim()
    if (quick && !label) {
      $('#newStation').focus()
      return
    }
    pending = {
      from: station,
      name: label,
      type: $('#type').value,
      quick,
      points: [],
      to: quick ? '' : $('#connectTo').value,
    }
    $('dialog').close()
    clear()
    stopJourney()
    if (!quick) view.fly(net.stops[station].p, 14, 0)
    showDraft()
  }
  if (act === 'closed' || act === 'red') {
    w[act] = w[act].includes(station) ? w[act].filter((s) => s !== station) : w[act].concat(station)
    render()
  }
  if (c) {
    if (act === 'repair') {
      const cost = Math.round(c.wear * 100)
      c.wear = 0
      const owner = account(w, list.find((v) => v.t.id === selected).t)
      owner.cost += cost
      owner.balance -= cost
      toast('維修完成 · ' + cost)
    }
    if (act === 'emergency') {
      setLever(c, -15)
      detail()
    }
    if (act === 'manual') {
      c.manual = !c.manual
      c.power = c.brake = 0
      detail()
    }
    if (act === 'doors') {
      if (c.speed) return toast('請先停車')
      if (!c.doors && w.flags.signals && c.d > 0) return toast('請先進站停妥')
      c.doors = !c.doors
      detail()
    }
    if (act === 'hold') c.hold = w.now + 180
    if (act === 'go') {
      c.hold = 0
      c.go = true
      c.doors = false
      detail()
    }
    if (act === 'remove') {
      if (c.turnout) return toast('請先取消換軌或等車尾離開道岔')
      if (c.boarded) return toast('請等列車進站結算後再移除')
      w.trips = trips = trips.filter((t) => t.id !== selected)
      clear()
      refresh()
      render()
    }
  }
})
document.addEventListener('input', (e) => {
  const { id, value } = e.target
  if (id === 'query') {
    query = value
    radarList()
    refresh()
  }
  if (id === 'lever') {
    setLever(w.cars[selected], +value)
    if (!$('#drive')) detail()
  }
  if (id === 'drive') {
    w.cars[selected].power = Math.max(0, +value)
    w.cars[selected].brake = Math.max(0, -value)
  }
})
document.addEventListener('change', (e) => {
  const { value: v, id, dataset } = e.target
  if (id === 'region') {
    back(true)
    return
  }
  if (national() && id === 'pref') {
    pref = +v
    stopJourney()
    region('nation')
    demo()
    render()
    return
  }
  if (national() && ['fromPref', 'toPref', 'stationPref'].includes(id)) {
    const hub = atlas.hub[v]
    if (id === 'fromPref') from = hub
    if (id === 'toPref') to = hub
    if (id === 'stationPref') {
      station = hub
      pref = +v
      line = ''
      demo()
    }
    stopJourney()
    planHTML = ''
    view.fly(net.stops[hub].p, 11)
    render()
    return
  }
  if (id === 'speed') {
    const leavingLive = live
    rate = +v
    live = false
    timeline()
    title()
    if (leavingLive && !w) load()
  }
  if (id === 'seek') seek(+v)
  if (id === 'sort') sort = v
  if (id === 'from') from = v
  if (id === 'to') to = v
  if (id === 'walk') walk = +v
  if (['sort', 'walk', 'from', 'to'].includes(id) && planHTML && tab === 1) plan()
  if (id === 'station' || id === 'controlStation') {
    station = v
    render()
    view.fly(net.stops[v].p, 15)
  }
  if (id === 'line') {
    line = v === '所有路線' ? '' : v
    if (national()) {
      demo()
      if (line) view.fitPaths([net.lines[line].map((id) => net.stops[id].p)])
    } else if (line) view.fly(net.stops[net.lines[line][0]].p, 10)
    render()
  }
  if (id === 'filter') {
    filter = v === '所有車種' ? '' : v
    radarList()
  }
  if (w) {
    if (dataset.rule) {
      w.flags[dataset.rule] = e.target.checked
      if (dataset.rule === 'demand') market(w).minute = null
      if (dataset.rule === 'rival' && e.target.checked) w.nextAI = w.now + 10
    }
    if (id === 'goal') w.goal = +v
    if (id === 'platform') {
      const train = list.find((x) => x.t.id === selected)?.t
      if (train) {
        const error = route.assign(train, w.cars[selected], v)
        if (error) toast(error)
        refresh()
        detail()
      }
    }
    if (id === 'fare') w.fare = clamp(Math.round(+v), 0, 5000)
  }
})
async function init() {
  render()
  timeline()
  ;[original, core, saves, regionalLayout] = await Promise.all([
    fetch('/network.json').then((x) => x.json()),
    fetch('/rail.wasm')
      .then((x) => x.arrayBuffer())
      .then((x) => WebAssembly.instantiate(x))
      .then((x) => x.instance.exports),
    savedNames().catch(() => []),
    regionalTracks(),
  ])
  setNet(original)
  await load()
  timeline()
  view.map.on('moveend', () => {
    focusPoint = null
    if (!follow) radarList()
  })
  let last = performance.now(),
    carry = 0,
    old = 0
  setInterval(() => {
    const t = performance.now(),
      dt = Math.min(1, (t - last) / 1000)
    last = t
    if (!ready) return
    if (w) {
      carry += rate * dt
      while (carry >= 1) {
        step(w, route, core)
        carry--
        if (w.trial && w.cars[w.trial]?.switchedAt === w.now) {
          rate = 0
          carry = 0
          timeline()
          toast('換軌完成 · 試跑已暫停，可繼續行駛或返回原世界')
        }
      }
      now = w.now
    } else {
      at = live ? Date.now() : at + rate * dt * 1000
      now = localTime(at, jp)
      if (old > 86000 && now < 100) load()
      else if (
        !national() &&
        !live &&
        rate &&
        !loadingFrame &&
        (Math.floor(at / 30000) !== Math.floor(data?.replay?.when / 30000) || data?.replay?.next <= at)
      )
        load()
      old = now
    }
    $('#clock').textContent = hh(localTime(Date.now(), jp))
    $('#simclock').textContent = hh(now)
    if ($('#seek') && !$('#seek').matches(':active')) $('#seek').value = Math.floor(now)
    refresh(w ? carry : 0)
    if (national() && rate && trips.some((t) => now > t.calls.at(-1)[2])) {
      const resumed = atlasTrips(net, atlas, pref, now, line)
      trips = trips.map((t, i) => (now > t.calls.at(-1)[2] ? { ...resumed[i], modelKey: t.modelKey } : t))
    }
    if (t - lastClock > 6000) {
      if (tab === 1 && planHTML && options.some(staleBoarding)) plan()
      showTrip()
      radarList()
      lastClock = t
    }
  }, 125)
  setInterval(() => {
    if (live && !w && !national() && !loadingFrame) load()
  }, 31000)
}
init().catch((e) => {
  console.error(e)
  toast('載入失敗，請檢查資料服務')
})

function replayCard() {
  const r = data?.replay
  if (!r || w || live) return ''
  const stamp = (ms) => hh(localTime(ms, jp))
  return card(
    '<h3>回放資料 · ' +
      esc(data.day) +
      '</h3>' +
      group('回放時間', stamp(r.when)) +
      group(
        tokyo ? '都營來源時間' : jp ? 'JR 西日本來源時間' : '台鐵來源時間',
        r.source ? stamp(r.source) : '無有效快照',
      ) +
      (r.received ? group('本機收件', stamp(r.received)) : '') +
      (r.metro ? group('北捷收件', stamp(r.metro)) : '') +
      (r.legacy ? '<p>部分舊紀錄僅精確到秒或缺少收件時間，缺值時採來源時間。</p>' : '') +
      '<p>動態依本機紀錄重建，班表與路網採目前可用版本。</p>' +
      (r.previous || r.next
        ? row(
            r.previous ? btn('frame', '上一筆 ' + stamp(r.previous), '', r.previous) : '',
            r.next ? btn('frame', '下一筆 ' + stamp(r.next), '', r.next) : '',
          )
        : ''),
  )
}
function riskCard() {
  const r = data.risk
  if (!r || jp || w) return ''
  const time = r.last?.at || data.calibrated
  const fleet = r.fleet
  const benefit = (label, x) =>
    x?.n
      ? '<small>' +
        label +
        ' · ' +
        x.n +
        ' 筆 / ' +
        x.batches +
        ' 批</small>' +
        group(
          '平均區間外偏差',
          (x.baseline / x.n).toFixed(1) + ' → ' + (x.updated / x.n).toFixed(1) + ' 秒',
        ) +
        group('避免 / 新增超差', x.avoided + ' / ' + x.created + ' 筆')
      : ''
  const compare = (title, x, label = '原模型 → 混合模型') =>
    x?.n
      ? '<small>' +
        title +
        ' · ' +
        x.n +
        ' 筆 · ' +
        label +
        '</small>' +
        group(
          '機率均方誤差',
          (x.original.loss / x.n).toFixed(4) + ' → ' + (x.adjusted.loss / x.n).toFixed(4),
        ) +
        group(
          '辨識偏移 / 共 ' + x.miss + ' 筆',
          x.original.detected + ' → ' + x.adjusted.detected + ' 筆',
        ) +
        group(
          '誤報',
          x.original.flags - x.original.detected + ' → ' + (x.adjusted.flags - x.adjusted.detected) + ' 筆',
        )
      : ''
  const status =
    r.used >= 48
      ? '已達今日上限'
      : !r.active
        ? '無行駛中班次'
        : r.quota?.release > Date.now()
          ? '保留額度至 ' + hh(localTime(r.quota.release, false))
          : r.unavailable
            ? '暫時無法校正'
            : r.next > Date.now()
              ? '冷卻至 ' + hh(localTime(r.next, false))
              : r.due
                ? '等待同步'
                : '本機推算中'
  return card(
    '<h3>自動校正 · TDX</h3>' +
      stats(stat('偏移風險', Math.round(r.risk * 100) + '%'), stat('自動請求', r.used + ' / 48')) +
      group('後端狀態', status) +
      (r.quota
        ? group(
            '目前可用 / 後續時段保留',
            r.quota.available + ' / ' + Math.min(r.quota.remaining, r.quota.reserved) + ' 次',
          )
        : '') +
      group('最近觀測', time ? hh(localTime(time, false)) : '無紀錄') +
      group('全網校正門檻', Math.round(100 * r.threshold) + '%') +
      (fleet?.validated
        ? group('高風險班次 / 運行中', fleet.high + ' / ' + r.active + ' 班') +
          group('提前同步條件', Math.round(fleet.threshold * 100) + '% 以上達 ' + fleet.required + ' 班') +
          group('逐班比較樣本', fleet.n + ' 筆 · ' + fleet.batches + ' 批') +
          group('逐班風險模型', fleet.useAdjusted ? '混合時間尺度' : '原模型') +
          compare('今日逐批回放', fleet.check) +
          compare('請求前鎖定', r.liveComparison) +
          group('前兩次誤點回報校正', fleet.useHistory ? '已採用' : '背景比較中') +
          compare('今日逐批回放', fleet.historyCheck, '基準 → 回報校正') +
          compare('請求前鎖定', r.liveComparison?.history, '基準 → 回報校正') +
          (fleet.evidence
            ? '<h4>高風險班次 · 同步效益</h4>' +
              benefit('歷史推算', fleet.evidence.replay) +
              (benefit('請求前鎖定', fleet.evidence.live) || '<small>等待後續回報核對已鎖定班次</small>') +
              '<p>略過上次同步 → 使用上次同步。比較下一批回報，偏離分鐘區間超過 15 秒計為超差。歷史推算不影響同步決策。</p>'
            : '') +
          (fleet.supported === false
            ? '<p>高風險組的同步效益不足，暫停提前同步。全網校正仍可運作。</p>'
            : !fleet.spare
              ? '<p>保留後續時段額度，暫停提前同步。</p>'
              : !fleet.benefit
                ? '<p>同步效益尚未確認，暫停提前同步。</p>'
                : '')
        : '') +
      (r.last
        ? (r.last.reason === 'cohort' ? group('上次提前同步', r.last.high + ' 班高風險') : '') +
          group('上次全網風險', Math.round(r.last.risk * 100) + '%') +
          (r.last.cohortN
            ? group('高風險組偏移 / 可核對', r.last.cohortMiss + ' / ' + r.last.cohortN + ' 筆')
            : '') +
          group('上次偏移 / 可核對', r.last.miss + ' / ' + r.last.n + ' 筆')
        : '') +
      '<p>' +
      (r.initial
        ? '樣本不足，使用初步估計。'
        : '同類時段 ' + r.n + ' 次比較，' + r.miss + ' 次回報差距超過 15 秒。') +
      '分鐘級回報僅用於風險評分，不計入 15 秒達標率。</p>' +
      (r.unavailable ? '<small class="warn">暫時無法使用官方校正</small>' : ''),
  )
}

function tokyoCard() {
  if (!tokyo || w || !data.toeiStats) return ''
  const s = data.toeiStats
  const gaps = s.gaps
  const transitions = s.stopWindows
  const spans = s.spans
  const tram = s.tram
  const paths = s.paths
  const transfer = s.transfers?.[6]
  const format = (x) => x.mae + ' 秒 · ' + ((100 * x.hits) / tram.n).toFixed(1) + '%'
  return card(
    '<h3>東京都交通局 · 回報校正</h3>' +
      group('動態更新 / 班表版本', trips.filter((t) => t.realtime).length + ' 班 / ' + esc(data.version)) +
      group('已核對 / 等待後續回報', s.n + ' / ' + s.pending) +
      group('已學習站點與路線', s.groups + ' 組') +
      (s.n ? group('原始 / 校正後平均偏差', s.baseline + ' / ' + s.mae + ' 秒') : '') +
      (gaps
        ? '<h3>都電 · 短暫中斷</h3>' +
          group('沿用近期延誤', trips.filter((t) => t.tramCarry).length + ' 班') +
          group('中斷後重新配對', gaps.n + ' 筆') +
          group('平均區間外偏差', gaps.base.mean + ' → ' + gaps.selected.mean + ' 秒') +
          group('相距 15 秒內', gaps.base.within + ' → ' + gaps.selected.within + ' 筆') +
          (gaps.ahead
            ? group(
                '提前至少 30 秒 · ' + gaps.ahead.n + ' 筆',
                gaps.ahead.base.mean + ' → ' + gaps.ahead.selected.mean + ' 秒',
              )
            : '') +
          '<p>依恢復回報的時間，對照班表與延誤推算各自的停站區間。模型可延長上一站停留時間，最多沿用 3 分鐘。包含歷史回放，不能確認到站秒數。</p>'
        : '') +
      (transitions
        ? '<h3>都營 · 車輛站序切換</h3>' +
          group('鎖定預測 / 平均回報間隔', transitions.n + ' 筆 / ' + transitions.width + ' 秒') +
          group('整段在 15 秒內', transitions.inside + ' 筆') +
          group('跨過界線，無法判定', transitions.unknown + ' 筆') +
          group('早逾 15 秒 / 晚逾 15 秒', transitions.early + ' / ' + transitions.late + ' 筆') +
          '<details><summary>各線偏差方向</summary><small>預測偏早 / 偏晚 / 共核對（筆）</small>' +
          transitions.lines
            .map((x) =>
              group(
                esc(x.line.replace('都營 · ', '').replace('東京さくらトラム（都電荒川線）', '都電荒川線')),
                x.early + ' / ' + x.late + ' / ' + x.n,
              ),
            )
            .join('') +
          '<small>按鎖定時的資料分組 · 偏早 / 偏晚 / 共核對</small>' +
          (transitions.inputs ?? [])
            .map((x) =>
              group(
                x.key === 'schedule'
                  ? '僅班表'
                  : x.key === 'dynamic'
                    ? '有動態資料'
                    : x.key === 'carry'
                      ? '沿用近期延誤'
                      : '舊版未標記',
                x.early + ' / ' + x.late + ' / ' + x.n,
              ),
            )
            .join('') +
          '</details><p>以相鄰兩站車輛回報間的區間核對至少提前 60 秒鎖定的地圖預測。只衡量站序變化，不列入實測。</p>'
        : '') +
      (s.pathCount
        ? '<h3>都營地下鐵 · 同路徑預測</h3>' +
          group('已有至少三筆的停站路徑', s.pathCount + ' 組') +
          (paths
            ? group('即時改用同路徑推估', paths.n + ' 筆') +
              group('平均絕對偏差', paths.base.mae + ' → ' + paths.trial.mae + ' 秒') +
              group('相差 15 秒內', paths.base.hits + ' → ' + paths.trial.hits + ' 筆') +
              group('偏差 P95', paths.base.p95 + ' → ' + paths.trial.p95 + ' 秒')
            : '<small>等待後續回報核對</small>') +
          '<p>依相同路線、方向及停站順序學習。以原地圖預測的提前時間選取比較樣本，保留原公告班表。</p>'
        : '') +
      (tram?.n
        ? '<h3>都電 · 站間時間重建</h3>' +
          group('已核對 / 公告時間已過', tram.n + ' / ' + tram.expired + ' 筆') +
          '<small>平均絕對誤差 · 15 秒內比例</small>' +
          group('原地圖推估', format(tram.before)) +
          group('加入班表站間時距', format(tram.after)) +
          group('誤差 P95', tram.before.p95 + ' → ' + tram.after.p95 + ' 秒') +
          '<p>以新模型鎖定的相同車次與站序比較。已過期的公告只列入都電對照。</p>'
        : '<p>都電站間時間重建尚無本版配對。</p>') +
      (s.spanTrials?.n
        ? '<h3>都電 · 多站推估</h3>' +
          group('已核對 / 實際採用', s.spanTrials.n + ' / ' + (spans?.n || 0) + ' 筆') +
          (spans
            ? group('平均絕對偏差', spans.base.mae + ' → ' + spans.trial.mae + ' 秒') +
              group('相差 15 秒內', spans.base.hits + ' → ' + spans.trial.hits + ' 筆') +
              group('偏差 P95', spans.base.p95 + ' → ' + spans.trial.p95 + ' 秒')
            : '') +
          '<p>公告過期時，以最近三站回報檢查班表是否高估剩餘時間。上方偏差只計算當時採用的預測。</p>'
        : '') +
      '<p>預測提前 1 至 5 分鐘鎖定，與來源標註不確定度 30 秒以內的後續回報比較。未列入實際到站達標率。</p>' +
      (transfer
        ? '<h3>都電 · 轉乘緩衝</h3>' +
          [
            ['late', '晚到'],
            ['early', '提早離站'],
          ]
            .map(([key, label]) => {
              const x = transfer[key]
              return (
                group(label + ' · 已核對', x.n + ' 筆') +
                (x.seconds == null
                  ? '<small>累積 30 筆後啟用校正</small>'
                  : group('緩衝不足 · 原始 → 校正', x.sourceMiss + ' → ' + x.adjustedMiss + ' 筆') +
                    group('平均增加', duration(x.extra)))
              )
            })
            .join('') +
          '<p>各取最近 400 筆回報修訂，分開估算晚到與提早離站的緩衝。這項比較無法確認旅客是否成功轉乘。</p>'
        : '<p>都電 · 轉乘緩衝尚在收集後續回報。</p>'),
  )
}
function jrCard() {
  const s = data.jrWindows
  if (w || !jp || tokyo || !s) return ''
  const counts = [s.inside ?? 0, s.uncertain ?? s.n - s.miss, s.miss]
  const station = s.stations
  const pass = s.passages
  const compareStation = (label, x) =>
    x
      ? '<small>' +
        label +
        ' · ' +
        x.n +
        ' 筆</small>' +
        group('平均絕對差', x.base.mae + ' → ' + x.selected.mae + ' 秒') +
        group(
          '相差 15 秒內',
          ((100 * x.base.hits) / x.n).toFixed(1) +
            '% → ' +
            ((100 * x.selected.hits) / x.n).toFixed(1) +
            '%',
        ) +
        group('偏差 P95', x.base.p95 + ' → ' + x.selected.p95 + ' 秒')
      : ''
  const c = s.clock
  const metric = (x) => x.mae + ' 秒 · ' + ((100 * x.hits) / c.n).toFixed(1) + '%'
  const clock = c
    ? card(
        '<h3>JR 西日本 · 位置切換時間</h3>' +
          group('已比對 / 採用新方法', c.n + ' / ' + c.applied + ' 筆') +
          group('預測提前時間中位數', c.lead + ' 秒') +
          '<small>平均絕對差 · 相差 15 秒內比例</small>' +
          group('原區間模型', metric(c.baseline)) +
          group('加入狀態時間戳', metric(c.candidate)) +
          group('系統實際採用', metric(c.selected)) +
          group('採用結果 P95', c.selected.p95 + ' 秒') +
          compareStation('改採同路段中位數 · 原預測 → 採用結果', c.direct) +
          (c.recheck || s.rechecks
            ? '<details><summary>接近到站時仍在站間 · 近期核對 ' +
              (c.recheck?.n ?? 0) +
              ' 筆</summary>' +
              (s.rechecks
                ? group('累計未配對 / 仍在等待', s.rechecks.unmatched + ' / ' + s.rechecks.pending + ' 筆')
                : '') +
              (c.recheck
                ? group('收件時預估已過 / 採用修正', c.recheck.expired + ' / ' + c.recheck.used + ' 筆')
                : '') +
              compareStation('續報時原預測 → 修正結果', c.recheck) +
              (pass?.n
                ? '<h4>未配對中可界定通過時間的紀錄</h4>' +
                  group('可界定 / 採用修正', pass.n + ' / ' + pass.used + ' 筆') +
                  group('平均時間範圍', (pass.width / pass.n / 1000).toFixed(1) + ' 秒') +
                  group(
                    '平均區間外偏差',
                    (pass.base / pass.n / 1000).toFixed(2) +
                      ' → ' +
                      (pass.selected / pass.n / 1000).toFixed(2) +
                      ' 秒',
                  ) +
                  group('超出區間逾 15 秒', pass.before + ' → ' + pass.after + ' 筆') +
                  group('其中偏晚逾 15 秒', pass.late + ' 筆') +
                  group(
                    '全區間相差 15 秒內 / 無法判定',
                    pass.inside + ' / ' + (pass.n - pass.after - pass.inside) + ' 筆',
                  ) +
                  '<p>只知道列車已進入下一段軌道。通過時間介於前段最後回報與後段開始之間，無法確認是否停車。</p>'
                : '') +
              '<p>每段只核對一次後續回報，另計於首次預測之外。採用修正時仍依較早的時間候車。</p></details>'
            : '') +
          (c.switched
            ? '<small>改採同路段加權 · ' +
              c.switched.n +
              ' 筆</small>' +
              group('平均絕對差', c.switched.original.mae + ' → ' + c.switched.selected.mae + ' 秒') +
              group('相差 15 秒內', c.switched.original.hits + ' → ' + c.switched.selected.hits + ' 筆')
            : '') +
          (c.ahead
            ? group(
                '提前 1 至 5 分鐘 · ' + c.ahead.n + ' 筆',
                c.ahead.selected.mae +
                  ' 秒 · ' +
                  ((100 * c.ahead.selected.hits) / c.ahead.n).toFixed(1) +
                  '%',
              )
            : '') +
          (c.checks?.changed
            ? group('切換時間落在回報區間', c.checks.inside + ' / ' + c.checks.changed + ' 筆')
            : '') +
          '<p>只比較同一路線、班次和方向的連續回報。時間戳反映來源狀態，實際停車時間未確認，不列入到站達標率。</p>',
      )
    : ''
  return (
    (station?.paths
      ? card(
          '<h3>JR 西日本 · 在站推估下一站</h3>' +
            group('已累積至少 3 筆的區間', station.paths + ' 組') +
            (station.all
              ? compareStation('全部配對', station.all) +
                compareStation('採用校正', station.used) +
                compareStation('採用且提前至少 60 秒', station.ahead)
              : '<p>等待新回報配對</p>') +
            '<p>用同方向、同車種的連續站點回報，估算剩餘停留與行駛時間。只核對來源狀態切換，未核對實際開關門時間。轉乘建議不延後上車期限。</p>',
        )
      : '') +
    clock +
    card(
      '<h3>JR 西日本 · 進站區間驗證</h3>' +
        group('已配對 / 待核對', s.n + ' / ' + s.pending + ' 筆') +
        group('累計未能配對', s.unmatched + ' 筆') +
        (s.seeded ? group('初始化用歷史配對', s.seeded + ' 筆') : '') +
        (s.n
          ? group('平均回報間隔', s.width + ' 秒') +
            group('採用校正', s.applied + ' 筆') +
            '<small>原推估 → 校正後</small>' +
            group('平均區間外偏差', s.raw + ' → ' + s.error + ' 秒') +
            group('超出區間逾 15 秒', s.rawMiss + ' → ' + s.miss + ' 筆') +
            '<div class="jr-breakdown"><b>校正後 · 距預估時間 ±15 秒</b>' +
            '<div aria-hidden="true">' +
            counts.map((n) => '<i style="flex:' + n + '"></i>').join('') +
            '</div>' +
            ['整段在內', '無法判斷', '整段在外']
              .map((label, i) => group('<span><i></i>' + label + '</span>', counts[i] + ' 筆'))
              .join('') +
            '</div>'
          : '') +
        '<p>比對同車最後一次站間回報與首次到站回報。落在兩者之間只表示時間相容，無法確認實際到站誤差。</p>',
    )
  )
}
function lockedMinuteCard(m) {
  if (!m?.n) return ''
  const mean = (x) => (x.gap / m.n).toFixed(1)
  const pair = (a, b) => a + ' → ' + b
  const f = m.forward
  const b = m.bounded
  return card(
    '<h3>台鐵 · 鎖定預測與分鐘回報</h3>' +
      group('今日配對 / 截至最近一批已鎖定', m.n + ' / ' + m.locks + ' 站次') +
      group('其中回報區間下限距鎖定不足 1 分鐘', m.short + ' 站次') +
      group('區間外偏差 · 班表 → 鎖定預測', pair(mean(m.base), mean(m.frozen)) + ' 秒') +
      group('超出 15 秒 · 偏早 / 偏晚', m.frozen.early + ' / ' + m.frozen.late + ' 站次') +
      (m.near?.n
        ? group('進站前再估 · 配對 / 有變動', m.near.n + ' / ' + m.near.changed + ' 站次') +
          group(
            '區間外偏差 · 首次 → 再估',
            pair((m.near.frozen.gap / m.near.n).toFixed(1), (m.near.trial.gap / m.near.n).toFixed(1)) +
              ' 秒',
          ) +
          group('超出區間逾 15 秒', pair(m.near.frozen.miss, m.near.trial.miss) + ' 站次')
        : '') +
      (b
        ? '<details><summary>限幅校正 · 不調整乘車建議</summary>' +
          group('回放調整', b.changed + ' 站次') +
          group('區間外偏差 · 原值 → 限幅', pair(mean(m.frozen), mean(b.trial)) + ' 秒') +
          group('超出區間逾 15 秒', pair(m.frozen.miss, b.trial.miss) + ' 站次') +
          group('其中偏晚逾 15 秒', pair(m.frozen.late, b.trial.late) + ' 站次') +
          group('即時核對 / 調整', b.forward.n + ' / ' + b.forward.changed + ' 站次') +
          (b.forward.n
            ? group('即時超出區間逾 15 秒', pair(b.forward.frozen.miss, b.forward.trial.miss) + ' 站次')
            : '') +
          '<p>只對預測誤點不足 30 秒的列車試算，最多調至表定後 30 秒。仍可能比實際到站晚。</p></details>'
        : '') +
      '<details><summary>後端校正試算 · 原版對照</summary>' +
      group('回放平均偏差 · 原值 → 試算', pair(mean(m.frozen), mean(m.trial)) + ' 秒') +
      group('超出區間逾 15 秒', pair(m.frozen.miss, m.trial.miss) + ' 站次') +
      group('其中偏晚逾 15 秒', pair(m.frozen.late, m.trial.late) + ' 站次') +
      group('即時同步鎖定 · 核對 / 調整', f.n + ' / ' + f.changed + ' 站次') +
      (f.n ? group('即時超出區間逾 15 秒', pair(f.frozen.miss, f.trial.miss) + ' 站次') : '') +
      '<p>每次試算只用當時已收到的回報。即時核對另存發表預測時選定的校正量。</p></details>' +
      '<p>只比較後續回報可配對的停靠站。區間內的偏差記為零，無法由此判定實際到站秒數。</p>',
  )
}
function precisionCard() {
  if (w || !data.precision) return ''
  const p = data.precision
  const rides = [...rideChecks.values()].filter((x) => x.region === rideRegion())
  const paired = rides.filter((x) => x.trial)
  const revised = rides.filter((x) => x.near)
  const bounded = rides.filter((x) => x.bounded)
  const device = card(
    '<h3>車上定位 · 本分頁</h3>' +
      (rides.length
        ? Object.entries(rideLabels)
            .map(([k, label]) => group(label, rides.filter((x) => x.verdict === k).length + ' 筆'))
            .join('') +
          (paired.length
            ? group('提前至少 30 秒試算', paired.length + ' 筆') +
              group(
                '區間全在 15 秒內 · 原值 → 前站校正',
                paired.filter((x) => x.verdict === 'inside').length +
                  ' → ' +
                  paired.filter((x) => x.trial.verdict === 'inside').length +
                  ' 筆',
              )
            : '') +
          (revised.length
            ? group(
                '區間全在 15 秒內 · 首次 → 再估',
                revised.filter((x) => x.verdict === 'inside').length +
                  ' → ' +
                  revised.filter((x) => x.near.verdict === 'inside').length +
                  ' / ' +
                  revised.length +
                  ' 筆',
              )
            : '') +
          (bounded.length
            ? group(
                '限幅試算 · 全區間達標 / 核對',
                bounded.filter((x) => x.verdict === 'inside').length +
                  ' → ' +
                  bounded.filter((x) => x.bounded.verdict === 'inside').length +
                  ' / ' +
                  bounded.length +
                  ' 筆',
              )
            : '') +
          btn('clearRideChecks', '清除此路網的定位核對結果', 'full')
        : '<p>搭車時，選取已有下一站鎖定預測的即時列車，從詳情啟用定位核對。預設關閉。</p>') +
      '<p>只對照裝置偵測的停車時間，定位或站點辨識可能有誤。</p>',
  )
  return (
    card(
      '<h3>到站誤差目標 · ≤ 15 秒</h3>' +
        group('實測達標率', p.n ? ((100 * p.hits) / p.n).toFixed(1) + '%' : '尚無秒級實測') +
        group('達標 / 可核對', p.hits + ' / ' + p.n) +
        group('等待到站 / 缺實測', p.pending + ' / ' + p.overdue) +
        (p.near
          ? group('進站前再估 · 等待實測', p.near.waiting + ' 筆') +
            (p.near.n
              ? group('配對 / 有變動', p.near.n + ' / ' + p.near.changed + ' 筆') +
                group('15 秒內 · 首次 → 再估', p.near.baseHits + ' → ' + p.near.hits + ' 筆') +
                group(
                  '平均絕對誤差 · 首次 → 再估',
                  (p.near.baseError / p.near.n / 1000).toFixed(1) +
                    ' → ' +
                    (p.near.error / p.near.n / 1000).toFixed(1) +
                    ' 秒',
                )
              : '') +
            (p.near.late ? group('再估時已到站 · 排除', p.near.late + ' 筆') : '') +
            '<p>距首次預估到站還有 30 至 105 秒時，另存一次最新預測。只比較兩次都在實際到站前發布的同一批站次。</p>'
          : '') +
        (p.paired?.n
          ? group(
              '限幅調整 · 實測達標 / 核對',
              p.paired.base + ' → ' + p.paired.trial + ' / ' + p.paired.n + ' 筆',
            ) +
            group('實測偏晚逾 15 秒', p.paired.baseLate + ' → ' + p.paired.trialLate + ' 筆') +
            group(
              '實測平均偏差 · 原值 → 限幅',
              (p.paired.error / p.paired.n / 1000).toFixed(1) +
                ' → ' +
                (p.paired.trialError / p.paired.n / 1000).toFixed(1) +
                ' 秒',
            )
          : '') +
        (p.mae != null ? group('平均絕對誤差', p.mae / 1000 + ' 秒') : '') +
        (p.n ? group('第 95 百分位 / 最大誤差', p.p95 / 1000 + ' / ' + p.max / 1000 + ' 秒') : '') +
        '<p>預測於預估到站前 1 至 5 分鐘鎖定。只有獨立秒級到站紀錄才列入評分。模型推估可能超過 15 秒。</p>',
    ) +
    lockedMinuteCard(data.intervalScore?.lockedMinutes) +
    device
  )
}

function metroCard() {
  const m = data?.metroStats
  if (!m || w || jp) return ''
  const multi = m.blindMulti
  const spans = m.spans
  const b = m.blind
  const r = b?.receipt
  const metric = (x, n) => x.mae + ' 秒 · ' + ((100 * x.hits) / n).toFixed(1) + '%'
  const f = m.forward
  const sample = b?.batch
  const live = f?.batch
  const paired = live?.comparison
  const tracking = live?.tracking
  const bounded = live?.bounded
  const batches = sample?.n
    ? card(
        '<h3>北捷 · 分鐘與批次推算</h3>' +
          group('今日後 1/3 批次發出的配對', sample.n + ' 筆') +
          '<small>平均絕對誤差 · 15 秒內比例</small>' +
          group('固定第 30 秒', metric(sample.midpoint, sample.n)) +
          group('當前回報 · 原模型', metric(sample.baseline, sample.n)) +
          group('當前回報 · 加入批次', metric(sample.current, sample.n)) +
          (sample.refined ? group('當前回報 · 連續追蹤', metric(sample.refined, sample.n)) : '') +
          group('下一筆 · 原模型', metric(sample.plain, sample.n)) +
          group('下一筆 · 加入批次', metric(sample.corrected, sample.n)) +
          (sample.adaptive ? group('下一筆 · 分站校正', metric(sample.adaptive, sample.n)) : '') +
          (sample.tracked ? group('下一筆 · 連續追蹤', metric(sample.tracked, sample.n)) : '') +
          (sample.bounded ? group('下一筆 · 限制異常值影響', metric(sample.bounded, sample.n)) : '') +
          group(
            '下一筆誤差 P95',
            sample.plain.p95 +
              ' → ' +
              (sample.bounded ?? sample.tracked ?? sample.adaptive ?? sample.corrected).p95 +
              ' 秒',
          ) +
          '<p>依分鐘與批次筆數推估時間範圍，再結合上一站的預測與不確定度。模型看不到來源與收件秒數，只核對更新時間。</p>' +
          (bounded?.n
            ? group('即時對照 · 提前至少 30 秒', bounded.n + ' 筆') +
              group('同批連續追蹤', metric(bounded.plain, bounded.n)) +
              group('限制異常值影響後', metric(bounded.corrected, bounded.n)) +
              '<small>每次行程對站間時距的修正，以歷史中位數上下 15 秒為限。核對時完整計入誤差。</small>'
            : '') +
          (tracking?.n
            ? group('即時追蹤 · 提前至少 30 秒', tracking.n + ' 筆') +
              group('同批分站校正', metric(tracking.plain, tracking.n)) +
              group('同批連續追蹤', metric(tracking.corrected, tracking.n))
            : '') +
          (paired?.n
            ? group('即時鎖定 · 提前至少 30 秒', paired.n + ' 筆') +
              group('下一筆 · 加入批次', metric(paired.plain, paired.n)) +
              group('下一筆 · 分站校正', metric(paired.corrected, paired.n))
            : live?.n
              ? group('即時鎖定 · 提前至少 30 秒', live.n + ' 筆') +
                group('下一筆 · 原模型', metric(live.plain, live.n)) +
                group('下一筆 · 加入批次', metric(live.corrected, live.n))
              : '<small>等待新預測配對</small>'),
      )
    : ''
  const forward = f
    ? card(
        '<h3>北捷 · 即時預測驗證</h3>' +
          group('已核對 / 等待配對', f.n + ' / ' + f.pending + ' 筆') +
          (f.n
            ? '<small>平均絕對誤差 · 15 秒內比例</small>' +
              group('預測下一筆 · 分鐘', metric(f.plain, f.n)) +
              group('加入收件時間', metric(f.corrected, f.n)) +
              group('下一筆誤差 P95', f.plain.p95 + ' → ' + f.corrected.p95 + ' 秒')
            : '') +
          '<p>後端先保存預測，再核對後續回報。保留最近 5,000 筆提前至少 30 秒的配對，未配對者不計。只驗證來源更新時間。</p>',
      )
    : ''
  const receipt = r?.n
    ? card(
        '<h3>北捷 · 收件時間校正</h3>' +
          group('提前至少 30 秒', r.n + ' 筆') +
          '<small>平均絕對誤差 · 15 秒內比例</small>' +
          group('當前回報 · 分鐘', metric(r.baseline, r.n)) +
          group('當前回報 · 加入收件時間', metric(r.current, r.n)) +
          group('下一筆 · 分鐘', metric(r.plain, r.n)) +
          group('下一筆 · 加入收件時間', metric(r.corrected, r.n)) +
          group('下一筆誤差 P95', r.plain.p95 + ' → ' + r.corrected.p95 + ' 秒') +
          '<p>按實際收件順序重播，同批資料不互相預測。兩組都隱藏來源秒數，校正組另用本機收件時間。僅衡量回報時間偏差。</p>',
      )
    : ''
  const score = (x) => x.mae + ' 秒 · ' + ((100 * x.hits) / b.matched).toFixed(1) + '%'
  const experiment = b
    ? card(
        '<h3>北捷 · 遮秒測試</h3>' +
          group('配對 / 今日回報', b.matched + ' / ' + b.reports) +
          (b.matched
            ? '<small>平均絕對誤差 · 15 秒內比例</small>' +
              group('固定第 30 秒', score(b.baseline)) +
              group('已知分鐘 · 原模型', score(b.current)) +
              group('已知分鐘 · 區間學習', score(b.intervalCurrent)) +
              group('預測下一筆 · 原模型', score(b.next)) +
              group('預測下一筆 · 區間學習', score(b.intervalNext)) +
              (b.timedNext
                ? group('已知分鐘 · 站間秒數校正', score(b.timedCurrent)) +
                  group('預測下一筆 · 站間秒數校正', score(b.timedNext)) +
                  group('下一筆誤差 P95', b.intervalNext.p95 + ' → ' + b.timedNext.p95 + ' 秒')
                : '')
            : '<p>等待相鄰站回報</p>') +
          '<p>只核對可配對的更新時間。資料以分鐘輸入，秒數留作評分。無法代表真實到站精度。</p>',
      )
    : ''
  return (
    (multi?.deadlines
      ? card(
          '<h3>北捷 · 提前多久看預測</h3>' +
            group('近期進站回報', multi.deadlines.total + ' 筆') +
            '<small>同一回報在每個時間點只計一次。平均絕對偏差 · 15 秒內比例</small>' +
            multi.deadlines.leads
              .map(
                (x) =>
                  '<h4>提前 ' +
                  x.lead / 60 +
                  ' 分鐘 · 配對 ' +
                  x.n +
                  ' 筆</h4>' +
                  (x.n
                    ? group('最新一筆', metric(x.latest, x.n)) +
                      group('與前次平均', metric(x.mixed, x.n)) +
                      group('最新預測 P95', x.latest.p95 + ' 秒') +
                      group('有兩次以上預測', x.revised + ' 筆')
                    : '<small>等待符合提前時間的回報</small>'),
              )
              .join('') +
            '<p>只用當時已收到的分鐘與批次資訊。只有一次預測時兩種方法相同。未配對不列入比例。核對的是進站回報時間，實際停車秒數待驗證。</p>',
        )
      : '') +
    (multi?.n
      ? card(
          '<h3>北捷 · 多站分鐘盲測</h3>' +
            group('提前至少 60 秒', multi.n + ' 筆') +
            '<small>平均絕對偏差 · 15 秒內比例</small>' +
            group('站間時間相加', metric(multi.base, multi.n)) +
            group('學習跨站耗時', metric(multi.trial, multi.n)) +
            group('校正起點後學習', metric(multi.refined, multi.n)) +
            group(
              '偏差 P95',
              [multi.base, multi.trial, multi.refined].map((x) => x.p95).join(' → ') + ' 秒',
            ) +
            (multi.comparison
              ? '<h4>短期自動調權 · ' +
                multi.comparison.n +
                ' 筆同批比較</h4>' +
                group('原估計', metric(multi.comparison.before, multi.comparison.n)) +
                group('依目的地調權', metric(multi.comparison.after, multi.comparison.n)) +
                group(
                  '偏差 P95',
                  multi.comparison.before.p95 + ' → ' + multi.comparison.after.p95 + ' 秒',
                ) +
                (Object.keys(multi.byLine || {}).length
                  ? '<details><summary>各線 15 秒內比例</summary>' +
                    Object.entries(multi.byLine)
                      .map(([line, c]) =>
                        group(
                          esc(line) + ' · ' + c.n + ' 筆',
                          ((100 * c.before.hits) / c.n).toFixed(1) +
                            '% → ' +
                            ((100 * c.after.hits) / c.n).toFixed(1) +
                            '%',
                        ),
                      )
                      .join('') +
                    '</details>'
                  : '') +
                '<p>最近 3 趟有助降低偏差時，才提高短期估計的比重。下方分站數仍比較逐站相加與起點校正。</p>'
              : '') +
            [multi.near, multi.far]
              .map((x, i) =>
                x
                  ? group(
                      (i ? '5 至 10 站' : '2 至 4 站') + ' · ' + x.n + ' 筆',
                      x.base.mae + ' → ' + x.refined.mae + ' 秒',
                    ) + group('相差 15 秒內', x.base.hits + ' → ' + x.refined.hits + ' 筆')
                  : '',
              )
              .join('') +
            '<p>以回報分鐘、批次順序、筆數與路網推算。分站數比較逐站相加和校正起點的結果。保留最近 5,000 筆新配對。以來源更新時間核對，不影響乘車建議。</p>',
        )
      : '') +
    (m.buffers?.n
      ? card(
          '<h3>北捷 · 轉乘緩衝</h3>' +
            group('提前至少 60 秒預測', m.buffers.n + ' 筆') +
            group('晚到超出緩衝', m.buffers.late.before + ' → ' + m.buffers.late.after + ' 筆') +
            group('提早超出緩衝', m.buffers.early.before + ' → ' + m.buffers.early.after + ' 筆') +
            group('平均多留 · 晚到／提早', m.buffers.late.extra + '／' + m.buffers.early.extra + ' 秒') +
            '<p>比較原緩衝與分方向調整後的結果。以進站回報核對，推估離站沿用預計停站時間。實際開車時間和轉乘結果尚未核對。</p>',
        )
      : '') +
    (m.spanPaths
      ? card(
          '<h3>北捷 · 多站行程推估</h3>' +
            group('有至少三筆的停站路徑', m.spanPaths + ' 組') +
            group('目前套用的列車', (data.metro || []).filter((t) => t.spanOffsets).length + ' 班') +
            (spans
              ? group('已核對 / 已調整', spans.n + ' / ' + spans.used + ' 筆') +
                group('平均絕對偏差', spans.base.mae + ' → ' + spans.selected.mae + ' 秒') +
                group('相差 15 秒內', spans.base.hits + ' → ' + spans.selected.hits + ' 筆') +
                group('偏差 P95', spans.base.p95 + ' → ' + spans.selected.p95 + ' 秒')
              : '<small>等待新預測與回報配對</small>') +
            '<p>以同車連續停站的總耗時校正第 2 至 10 站，供地圖與轉乘建議使用。比較至少提前 60 秒的預測與後續進站回報，包含來源秒數。實際停車時間另計。</p>',
        )
      : '') +
    forward +
    batches +
    receipt +
    experiment +
    card(
      '<h3>台北捷運 · 進站推估</h3>' +
        group('近期推算列車', (data.metro?.length || 0) + ' 班') +
        group('來源更新', m.at ? hh(localTime(m.at, false)) : '等待資料') +
        group('相鄰回報偏差 ≤ 15 秒', m.count ? m.hits + ' / ' + m.count : '收集中') +
        '<p>' +
        esc(m.issue) +
        ' 北捷無公開車次編號，採方向與站序配對。此處只比較資料更新時間，無法驗證實際到站。</p>',
    )
  )
}

function intervalCard() {
  const m = data.intervalScore
  if (jp || w || !m?.latest) return ''
  const s = m.sync
  const r = m.ranges
  const choice = m.methods,
    live = m.forward
  const scale = m.scales,
    locked = m.scaleForward
  const scaling = scale?.changed
    ? card(
        '<h3>台鐵 · 前車延誤影響</h3>' +
          group('分組調整', scale.changed + ' 筆') +
          group(
            '平均區間外偏差',
            (scale.original.gap / scale.changed).toFixed(1) +
              ' → ' +
              (scale.chosen.gap / scale.changed).toFixed(1) +
              ' 秒',
          ) +
          group('超出區間逾 15 秒', scale.original.miss + ' → ' + scale.chosen.miss + ' 筆') +
          (locked
            ? group('即時鎖定 · 已核對 / 等待', locked.n + ' / ' + locked.pending + ' 筆') +
              (locked.n ? group('即時區間外偏差', locked.original + ' → ' + locked.chosen + ' 秒') : '')
            : '') +
          '<p>依車種與誤點程度比較前車影響減半、原值和加倍。只統計調整幅度不同的預測，核對的是後續誤點分鐘。</p>',
      )
    : ''
  const comparisonRow = (name, k) =>
    group(
      name,
      (choice.original[k] / choice.changed).toFixed(1) +
        ' → ' +
        (choice.chosen[k] / choice.changed).toFixed(1) +
        ' 秒',
    )
  const start = m.starts
  const reserve = start?.reserves?.all
  const methods =
    (start?.n
      ? card(
          '<h3>台鐵 · 起程推估</h3>' +
            group(
              '下一批發車前預測',
              start.active && start.seconds ? '+' + start.seconds + ' 秒' : '沿用班表',
            ) +
            group('發車前鎖定後核對', start.n + ' 班 · 採用 ' + start.used + ' 班') +
            group(
              '平均區間外偏差',
              (start.base.gap / start.n).toFixed(1) +
                ' → ' +
                (start.applied.gap / start.n).toFixed(1) +
                ' 秒',
            ) +
            group('超出區間逾 15 秒', start.base.miss + ' → ' + start.applied.miss + ' 班') +
            (reserve?.n
              ? group('轉乘預留 · 核對 / 加長', reserve.n + ' / ' + reserve.used + ' 班') +
                group('回報超出晚到預留', reserve.missed + ' → ' + reserve.actual + ' 班') +
                group('每班平均多留', duration(Math.round(reserve.extra / reserve.n))) +
                '<small>比較固定 90 秒與發車前選定的預留時間。按誤點分鐘下限核對，無法確認旅客是否趕上轉乘。</small>'
              : '') +
            '<p>比較班表和起程推估，按每班起程半小時內首次可核對的停靠站誤點分鐘計算。後續個別回報優先，上車時間仍依班表。</p>',
        )
      : '') +
    scaling +
    (choice?.n
      ? card(
          '<h3>台鐵 · 分組預測</h3>' +
            group('改變推估 / 跨站回放', choice.changed + ' / ' + choice.n + ' 筆') +
            (choice.changed
              ? '<small>只比較改變的預測 · 全網 → 分組</small>' +
                comparisonRow('平均區間外偏差', 'gap') +
                comparisonRow('假設四捨五入', 'round') +
                comparisonRow('假設截斷', 'truncate') +
                group('超出區間逾 15 秒', choice.original.miss + ' → ' + choice.chosen.miss + ' 筆')
              : '') +
            (live
              ? group('即時鎖定 · 已核對 / 等待', live.n + ' / ' + live.pending + ' 筆') +
                (live.n ? group('即時區間外偏差', live.original + ' → ' + live.chosen + ' 秒') : '') +
                group('逾期未配對', live.expired + ' 筆')
              : '') +
            '<p>依車種與誤點分組，逐批比較沿用誤點和站間追回時間。即時驗證只鎖定未來 1 至 60 分鐘的停靠站，核對後續分鐘回報，無法確認實際到站秒數。</p>',
        )
      : '')
  const ranges = r?.base.n
    ? card(
        '<h3>台鐵 · 到站範圍校正</h3>' +
          group('可比較的後續回報', r.base.n + ' 筆') +
          '<small>原範圍 → 實際採用範圍</small>' +
          group('與回報區間不重疊', r.base.miss + ' → ' + r.applied.miss + ' 筆') +
          group(
            '平均範圍寬度',
            Math.round(r.base.width / r.base.n) + ' → ' + Math.round(r.applied.width / r.applied.n) + ' 秒',
          ) +
          group(
            '平均區間評分',
            (r.base.score / r.base.n).toFixed(1) + ' → ' + (r.applied.score / r.applied.n).toFixed(1),
          ) +
          '<p>依誤點和站間時距分組，分開估計提早與延後幅度。評分越低越好，每多 1 秒區間外偏差加 10 分，每多 1 秒寬度加 1 分。區間重疊無法證明到站誤差在 15 秒內。</p>',
      )
    : ''
  const average = (x) => (x / s.n).toFixed(1) + ' 秒'
  const comparison = s?.n
    ? card(
        '<h3>台鐵 · 同步成效</h3>' +
          group('可比較', s.n + ' 筆') +
          '<small>略過上次同步 → 使用上次同步</small>' +
          group('平均區間外偏差', average(s.baseline) + ' → ' + average(s.updated)) +
          group('超出區間逾 15 秒', s.baselineMiss + ' → ' + s.updatedMiss + ' 筆') +
          group('改善 / 相同 / 變差', s.better + ' / ' + (s.n - s.better - s.worse) + ' / ' + s.worse) +
          '<p>只比較同車後續回報。兩組預測在取得這筆回報前就已決定，分鐘區間無法確認實際到站秒數。</p>',
      )
    : ''
  const avg = (x) => (x / m.n).toFixed(1) + ' 秒'
  return (
    comparison +
    methods +
    ranges +
    card(
      '<h3>台鐵 · 分鐘資料推算</h3>' +
        group('本批採用 / 收到', m.latest.accepted + ' / ' + m.latest.received + ' 筆') +
        group('其中通過不停靠', m.latest.passing + ' 筆') +
        (m.latest.unconfirmed?.length
          ? '<details><summary>已過推估終點時間 · ' +
            m.latest.unconfirmed.length +
            ' 筆</summary>' +
            m.latest.unconfirmed
              .map((x) => group(esc(trainLabel(x)) + ' 次 · ' + name(x.station), hh(x.end)))
              .join('') +
            '<p>列出回報站與班表加誤點的終點時間。回報未到終點，無法確認實際抵達時間。這些紀錄不計入全網延誤占比。</p></details>'
          : '') +
        (m.n
          ? group('跨站比較', m.n + ' 筆') +
            group('沿用誤點 · 區間外偏差', avg(m.carry)) +
            group('時間模型 · 區間外偏差', avg(m.filtered)) +
            (m.traffic?.n
              ? group('同向前車 · ' + m.traffic.n + ' 筆', useTraffic(m.traffic) ? '啟用' : '觀察中') +
                group(
                  '原推估 / 前車校正',
                  (m.traffic.raw / m.traffic.n).toFixed(1) +
                    ' / ' +
                    (m.traffic.candidate / m.traffic.n).toFixed(1) +
                    ' 秒',
                ) +
                group('超出區間逾 15 秒', m.traffic.rawMiss + ' → ' + m.traffic.miss + ' 筆')
              : '') +
            (m.growth?.n
              ? group('誤點擴大模型 · ' + m.growth.n + ' 筆', useGrowth(m.growth) ? '啟用' : '觀察中') +
                group(
                  '同批沿用 / 擴大偏差',
                  (m.growth.carry / m.growth.n).toFixed(1) +
                    ' / ' +
                    (m.growth.trend / m.growth.n).toFixed(1) +
                    ' 秒',
                )
              : '') +
            group('一般策略', { carry: '沿用誤點', filter: '區間推估', blend: '混合估計' }[m.method]) +
            '<p>計算預測落在下次回報可能範圍外的秒數。落在範圍內記為零，不代表實際誤差為零。</p>'
          : '<p>等待後續回報</p>'),
    )
  )
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && pending) {
    cancelDraft()
    return
  }
  if (!['cab', 'window'].includes(follow) || $('dialog').open) return
  if (e.key === 'Escape') {
    follow = 'follow'
    view.show(list, selected, follow)
    clearCab()
    return
  }
  if (!w || follow !== 'cab' || !['ArrowUp', 'ArrowDown', ' ', '0'].includes(e.key)) return
  e.preventDefault()
  const c = w.cars[selected]
  if (!c) return
  const level = c.power - c.brake
  setLever(c, e.key === ' ' ? -15 : e.key === '0' ? 0 : level + (e.key === 'ArrowUp' ? 1 : -1))
  if (!$('#drive')) detail()
  cockpit(
    follow,
    w,
    list.find((x) => x.t.id === selected),
    core,
    net,
  )
})
