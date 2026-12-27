import { distance } from './engine.js'
import { predictionKey } from './precision.js'

// The detector never sees an ETA. Accept only a continuous approach followed
// by a stationary interval near a unique stop on the selected service.
export function stopDetector(target, neighbours, start) {
  let previous,
    approach,
    stationary,
    finished = false
  function reset(message) {
    previous = approach = stationary = undefined
    return { message }
  }
  return (fix, now) => {
    if (finished) return
    const time = Math.round(fix.timestamp)
    if (!Number.isSafeInteger(time) || time < start || time <= previous?.time) return
    const { longitude, latitude, accuracy, speed } = fix.coords
    if (
      time > now + 1000 ||
      now - time > 3000 ||
      ![longitude, latitude, accuracy, speed].every(Number.isFinite) ||
      accuracy <= 0 ||
      accuracy > 25 ||
      speed < 0 ||
      speed > 110 ||
      Math.abs(longitude) > 180 ||
      Math.abs(latitude) > 90
    )
      return reset('等待 3 秒內、含速度且精度在 25 公尺內的定位')
    const point = [longitude, latitude],
      meters = distance(point, target)
    if (previous) {
      const dt = (time - previous.time) / 1000
      if (
        dt > 3 ||
        distance(previous.point, point) >
          Math.max(speed, previous.speed) * dt + previous.accuracy + accuracy + 8
      )
        reset('定位中斷')
    }
    const prev = previous
    previous = { time, point, accuracy, speed }
    if (speed >= 5 && (!approach || meters > approach.meters || time - approach.time > 90000))
      approach = { meters, time }
    if (!approach || time - approach.time > 90000 || approach.meters - meters < 60) {
      stationary = undefined
      return { message: '等待列車接近目標站' }
    }
    if (meters + accuracy > 150 || neighbours.some((p) => distance(point, p) <= meters + 2 * accuracy)) {
      stationary = undefined
      return { message: '等待進入目標站範圍' }
    }
    if (speed > 0.5) {
      stationary = undefined
      return { message: '已接近車站，等待停穩' }
    }
    if (!stationary) {
      if (!prev || prev.speed <= 0.5 || prev.speed > 5) return { message: '缺少停車前的連續減速定位' }
      stationary = { left: prev.time, right: time, point, n: 0 }
    }
    if (distance(stationary.point, point) > 15) return reset('定位漂移，等待重新接近')
    stationary.n++
    if (time - stationary.right < 6000 || stationary.n < 4) return { message: '正在確認列車是否停穩' }
    finished = true
    return { left: stationary.left, right: stationary.right }
  }
}
export function rideTarget(v, audit, stops, now) {
  if (!audit || !v || v.t.metro || v.t.cancelled) return
  const { t, i } = v,
    index = i + 1
  if (!t.calls[index]) return
  const key = predictionKey(t, index, audit.day),
    lock = audit.locked?.[key]
  if (
    !Array.isArray(lock) ||
    lock.length !== 2 ||
    !lock.every(Number.isSafeInteger) ||
    lock[0] > now ||
    now - lock[0] > 600000 ||
    lock[1] - lock[0] < 60000 ||
    lock[1] - lock[0] > 300000
  )
    return
  const station = t.calls[index][0]
  if (!stops[station]?.p) return
  return {
    key,
    station,
    train: t.id,
    issued: lock[0],
    expected: lock[1],
    target: stops[station].p,
    neighbours: t.calls
      .filter((c) => c[0] !== station)
      .map((c) => stops[c[0]]?.p)
      .filter(Boolean),
  }
}
export function compareStop(target, stop, core) {
  const { issued, expected } = target
  const { left, right } = stop
  if (
    ![issued, expected, left, right].every(Number.isSafeInteger) ||
    left <= issued ||
    right < left ||
    right - left > 3000 ||
    right - issued > 86400000 ||
    expected - issued < 60000 ||
    expected - issued > 300000
  )
    return
  const low = core.windowLoss(expected - issued, left - issued, right - issued)
  const high = Math.max(Math.abs(expected - left), Math.abs(expected - right))
  return {
    low,
    high,
    verdict: core.onTarget(high) ? 'inside' : !core.onTarget(low) ? 'outside' : 'uncertain',
  }
}

// Browser only. Neither position samples nor timing results leave this tab.
export function watchRide(geo, target, core, display, record) {
  const detect = stopDetector(target.target, target.neighbours, Date.now())
  let watch,
    timer,
    closed = false
  function stop() {
    if (closed) return
    closed = true
    if (watch != null) geo.clearWatch(watch)
    clearTimeout(timer)
  }
  const end = (message) => {
    stop()
    display(message, true)
  }
  timer = setTimeout(() => end('10 分鐘內沒有足夠的停車訊號，已停止定位。'), 600000)
  try {
    watch = geo.watchPosition(
      (fix) => {
        if (closed) return
        const signal = detect(fix, Date.now())
        if (!signal) return
        if (signal.message) return display(signal.message, false)
        const result = compareStop(target, signal, core)
        stop()
        if (result) record(result, signal)
        else display('時間資料不足，已停止定位。', true)
      },
      (err) => {
        if (!closed) end(err.code === 1 ? '未取得定位權限，已停止。' : '無法持續定位，已停止。')
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    )
    if (closed) geo.clearWatch(watch)
  } catch {
    end('裝置不支援定位或未獲授權，已停止。')
  }
  return stop
}
