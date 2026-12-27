import { turnoutState } from './turnout.js'
import { trainLabel } from './train-identity.js'
import { scenic } from './scenery.js'
import { maxSpeed } from './toei.js'
import { speedLimit } from './sandbox.js'
const el = (id) => document.getElementById(id)
const set = (id, value) => {
  const u = el(id)
  if (u && u.textContent !== String(value)) u.textContent = value
}
export function setLever(c, v) {
  if (!c) return
  c.manual = true
  c.power = Math.max(0, Math.min(10, v))
  c.brake = Math.max(0, Math.min(15, -v))
  if (el('drive')) el('drive').value = c.power - c.brake
}
export function clearCab() {
  document.body.classList.remove('onboard', 'window-view', 'scenic')
  el('cab').replaceChildren()
}
export function cockpit(mode, w, v, core, net) {
  if (scenic(mode) && v) {
    const cab = el('cab')
    if (!cab.firstChild || cab.dataset.key !== 'scenic') {
      clearCab()
      document.body.classList.add('onboard', 'scenic')
      cab.dataset.key = 'scenic'
      cab.innerHTML =
        '<section class="overhead"><b id="scenic-route"></b><span id="scenic-speed"></span><button data-act="follow" data-id="left">左側</button><button data-act="follow" data-id="right">右側</button><button data-act="distance">近景</button><button data-act="follow" data-id="follow">結束賞景</button></section>'
    }
    set('scenic-route', trainLabel(v.t) + ' · ' + net.stops[v.a].name + ' → ' + net.stops[v.b].name)
    set('scenic-speed', Math.round(v.speed * 3.6) + ' km/h')
    for (const button of cab.querySelectorAll('button'))
      button.classList.toggle('primary', button.dataset.id === mode)
    return
  }
  if ((mode !== 'cab' && mode !== 'window') || !v) {
    if (el('cab').firstChild) clearCab()
    return
  }
  const cab = el('cab'),
    c = w?.cars[v.t.id],
    windowMode = mode === 'window'
  document.body.classList.add('onboard')
  document.body.classList.toggle('window-view', windowMode)
  const key = [mode, v.t.id, !!w].join('/')
  if (!cab.firstChild || cab.dataset.key !== key) {
    cab.dataset.key = key
    cab.innerHTML = `<div class="windscreen"></div>
   <section class="overhead"><span id="cab-id"></span><b id="cab-route"></b>
   <button data-act="follow" data-id="${windowMode ? 'cab' : 'window'}">${windowMode ? '駕駛室' : '車窗'}</button>
   <button data-act="follow" data-id="follow">外部視角</button></section>
   <div class="console">
    <div class="speed-ring"><strong id="cab-speed"></strong><small>km/h</small></div>
    <div class="cab-readout"><span>距離下一站</span><strong id="cab-left"></strong>
       <span>預估煞停距離</span><strong id="cab-braking"></strong></div>
    <div class="cab-readout"><span id="cab-signal"></span><strong id="cab-limit"></strong>
       <span id="cab-status"></span><strong id="cab-power"></strong></div>
    ${
      c && !windowMode
        ? `<div class="cab-drive">
     <div class="row"><button id="cab-auto" data-act="manual"></button><button id="cab-doors" data-act="doors"></button>
     <button data-act="go">放行</button><button data-act="emergency">急煞</button></div>
     <input id="lever" type="range" min="-15" max="10" step="1" aria-label="駕駛控制桿">
     <div class="between"><small>↓ 減速</small><small>空白鍵 急煞</small><small>↑ 加速</small></div>
     </div>`
        : ''
    }
   </div>`
  }
  const max = c
    ? (c.curve || speedLimit(w, v.t, c)) * 0.36
    : v.t.toei
      ? Math.round(maxSpeed(v.t) * 0.36)
      : v.t.hsr
        ? 300
        : v.t.metro
          ? 80
          : 150
  const left = Math.max(0, v.path.len - v.d)
  const speed = Math.min(1400, Math.round(v.speed * 10))
  const brake = core.braking(speed, 10)
  const hold = c && Math.max(0, c.hold - w.now)
  const red = c && (c.blocked || (c.d === 0 && w.red.includes(v.a)) || w.closed.includes(v.b))
  const warning = left < brake + 100 || c?.approach || c?.curve
  set('cab-id', trainLabel(v.t))
  const turn = turnoutState(v.path, v.d, c?.turnout)
  set(
    'cab-route',
    turn
      ? (c.turnout.side === 1 ? '右側' : '左側') + ' · ' + turn.text + ' ' + turn.left + ' m'
      : net.stops[v.a].name + ' → ' + net.stops[v.b].name,
  )
  set('cab-speed', Math.round(v.speed * 3.6))
  set('cab-left', left > 1000 ? (left / 1000).toFixed(2) + ' km' : Math.round(left) + ' m')
  set('cab-braking', brake + ' m')
  set('cab-signal', !c ? '推估視角' : red ? '● 停車' : warning ? '● 減速' : '● 通行')
  el('cab-signal').style.color = !c ? '#acc8dc' : red ? '#ff8161' : warning ? '#ffcd55' : '#68ebbe'
  set('cab-limit', c ? (c.turnout ? '道岔 ' : c.curve ? '彎道 ' : '限速 ') + Math.round(max) : '無實際號誌')
  set('cab-status', c ? (c.manual ? '手動駕駛' : '自動駕駛') : '班次狀態')
  set(
    'cab-power',
    c
      ? c.doors
        ? '車門開啟'
        : hold
          ? '停留 ' + hold + ' 秒'
          : c.command || '惰行'
      : v.t.delay
        ? '晚 ' + v.t.delay + ' 分'
        : '位置推算',
  )
  cab.style.setProperty('--dial', Math.min(260, (260 * v.speed * 3.6) / max) + 'deg')
  if (el('lever')) {
    set('cab-auto', c.manual ? '轉自動' : '轉手動')
    set('cab-doors', c.doors ? '關門' : '開門')
    el('lever').value = c.power - c.brake
  }
}
