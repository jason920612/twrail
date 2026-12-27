import { fresh, observe } from '../src/model.js'
import fs from 'node:fs'
import { gunzipSync } from 'node:zlib'

// Dynamic sources must satisfy both clocks. Legacy snapshots only have
// the provider time, so expose that limitation to the replay UI.
export function asOf(items, when, ttl, core) {
  const model = fresh()
  let last = 0,
    snap,
    legacy = 0
  const times = []
  for (const item of items) {
    times.push(Math.max(item.at, item.received ?? 0))
    if (!(item.at > last && item.at <= when && (item.received ?? item.at) <= when)) continue
    if (item.received == null) legacy++
    observe(model, item.rows, item.at, core)
    last = item.at
    if (when - last <= ttl) snap = item
  }
  return { model, snap, legacy, ...neighbors(times, when) }
}
export function neighbors(times, when) {
  let previous, next
  for (const time of times) {
    if (time < when && (!previous || time > previous)) previous = time
    if (time > when && (!next || time < next)) next = time
  }
  return { previous, next }
}
// Read one frame at a time. A full day of metro and JR data can exceed
// hundreds of MB once decoded, even when the viewer only needs one frame.
export function* frames(file, reverse = false, blockSize = 128 * 1024) {
  if (!fs.existsSync(file)) return
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    let cursor = reverse ? size : 0
    let rest = Buffer.alloc(0)
    while (reverse ? cursor > 0 : cursor < size) {
      const length = Math.min(blockSize, reverse ? cursor : size - cursor)
      const chunk = Buffer.allocUnsafe(length)
      const n = fs.readSync(fd, chunk, 0, length, reverse ? cursor - length : cursor)
      if (n !== length) throw Error('讀取回放紀錄時檔案已變更')
      cursor += reverse ? -length : length
      const block = reverse ? Buffer.concat([chunk, rest]) : Buffer.concat([rest, chunk])
      let boundary = reverse ? block.length : 0
      while (reverse ? boundary > 0 : boundary < block.length) {
        const i = reverse ? block.lastIndexOf(10, boundary - 1) : block.indexOf(10, boundary)
        if (i < 0) break
        const line = reverse ? block.toString('utf8', i + 1, boundary) : block.toString('utf8', boundary, i)
        if (line.trim()) yield JSON.parse(line)
        boundary = reverse ? i : i + 1
      }
      rest = reverse ? block.subarray(0, boundary) : block.subarray(boundary)
    }
    const last = rest.toString('utf8')
    if (last.trim()) yield JSON.parse(last)
  } finally {
    fs.closeSync(fd)
  }
}
export function replayDay(path, when, ttl, core) {
  return asOf(frames(path), when, ttl, core)
}
export function metroAt(file, when) {
  for (const item of frames(file, true)) {
    if (item.at <= when) return when - item.at <= 120000 ? item : undefined
  }
}
export const tokyoLog = /^toei-(\d+)(?:-(\d+))?\.json\.gz$/
export function tokyoFiles(dir) {
  return fs
    .readdirSync(dir)
    .filter((x) => tokyoLog.test(x))
    .sort((a, b) => {
      const [, m, t] = a.match(tokyoLog),
        [, n, u] = b.match(tokyoLog)
      return +m - +n || Number(t || 0) - Number(u || 0)
    })
}
export function tokyoAt(dir, when, version) {
  const minute = Math.floor(when / 60000)
  const times = []
  let snap
  for (const file of tokyoFiles(dir).reverse()) {
    const [, m] = file.match(tokyoLog)
    if (+m > minute + 3) continue
    if (+m < minute - 3) break
    const item = JSON.parse(gunzipSync(fs.readFileSync(dir + '/' + file)))
    if (item.version && version !== item.version) continue
    const receipt = item.receivedMs ?? (item.received + 1) * 1000
    const available = Math.max(receipt, item.at * 1000)
    times.push(available)
    if (!snap && available <= when && when - item.at * 1000 <= 180000) snap = item
  }
  return { snap, ...neighbors(times, when) }
}
export function replayInfo(when, snap, history, metro) {
  return {
    when,
    source: snap?.at,
    received: snap?.received,
    legacy: history?.legacy || 0,
    metro: metro?.at,
    previous: history?.previous,
    next: history?.next,
  }
}
