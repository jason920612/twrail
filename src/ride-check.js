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
    bounded: audit.bounded?.[key],
    target: stops[station].p,
    neighbours: t.calls
      .filter((c) => c[0] !== station)
      .map((c) => stops[c[0]]?.p)
      .filter(Boolean),
  }
}
// Carry only the part of the previous error outside the sampling interval.
// Limit the experiment to one subsequent stop and never rewrite the lock.
export function rideTrial(previous, stop, target, now) {
  if (now < stop.right || now < target.issued || target.expected <= now) return
  const delta = Math.min(stop.right, Math.max(stop.left, previous.expected)) - previous.expected
  const expected = target.expected + Math.max(-120000, Math.min(120000, delta))
  if (expected <= now) return
  return { issued: now, expected }
}
function compareWindow(expected, issued, left, right, core) {
  const low = core.windowLoss(expected - issued, left - issued, right - issued)
  const high = Math.max(Math.abs(expected - left), Math.abs(expected - right))
  return {
    low,
    high,
    verdict: core.onTarget(high) ? 'inside' : !core.onTarget(low) ? 'outside' : 'uncertain',
  }
}
export function compareStop(target, stop, core, revision) {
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
  const result = compareWindow(expected, issued, left, right, core)
  if (Number.isInteger(target.bounded) && target.bounded > 0 && target.bounded <= 30)
    result.bounded = compareWindow(expected + target.bounded * 1000, issued, left, right, core)
  if (Array.isArray(revision) && revision.length === 2 && revision.every(Number.isSafeInteger)) {
    const [when, eta] = revision
    if (
      when > issued &&
      when < left &&
      expected - when >= 30000 &&
      expected - when <= 105000 &&
      eta > when &&
      eta - when <= 86400000
    )
      result.near = compareWindow(eta, when, left, right, core)
  }
  const trial = target.trial
  if (trial && left - trial.issued >= 30000)
    result.trial = compareWindow(trial.expected, trial.issued, left, right, core)
  return result
}

// Browser only. Neither position samples nor timing results leave this tab.
export function watchRide(geo, target, core, display, record, next, getRevision) {
  let detect = stopDetector(target.target, target.neighbours, Date.now())
  let waiting, previous, interval
  const deadline = Date.now() + 600000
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
  const timeout = () => end('已滿 10 分鐘，已停止定位。')
  timer = setTimeout(timeout, 600000)
  try {
    watch = geo.watchPosition(
      (fix) => {
        if (closed) return
        const now = Date.now()
        if (now >= deadline) return timeout()
        if (waiting) {
          const locked = waiting(now)
          if (!locked) return display('等待下一站鎖定預測', false)
          target = { ...locked, trial: rideTrial(previous, interval, locked, now) }
          detect = stopDetector(target.target, target.neighbours, now)
          waiting = undefined
        }
        const signal = detect(fix, now)
        if (!signal) return
        if (signal.message) return display(signal.message, false, target)
        const result = compareStop(target, signal, core, getRevision?.(target.key))
        if (!result) return end('時間資料不足，已停止定位。')
        waiting = next?.()
        previous = target
        interval = signal
        if (!waiting) stop()
        record(result, signal, target, !waiting)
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
