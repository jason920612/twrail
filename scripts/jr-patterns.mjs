import fs from 'node:fs'
import { corridors } from '../src/japan.js'
const base = 'https://timetable.jr-odekake.net/'
const clean = (s) =>
  s
    .replace(/<[^>]+>/g, '')
    .normalize('NFKC')
    .trim()
// Select representative midday trains, never use their absolute departure
// times as the timetable for another train.
export function samples(html, day) {
  const links = {}
  for (const row of html.matchAll(/<td class="hour">(\d+)<\/td>(.*?)<\/tr>/gs)) {
    if (+row[1] < 12 || +row[1] > 14) continue
    for (const m of row[2].matchAll(/href="\/(train-timetable\/\d+)\?date=(\d+)">(.*?)<\/a>/gs)) {
      if (m[2] !== day) continue
      const type = clean(m[3].match(/class="train-type">(.*?)<\/div>/s)?.[1] || '')
      const dest = clean(m[3].match(/class="destination">(.*?)<\/span>/s)?.[1] || '')
      if (type === '新' && ['姫', '網', '塩※', '浜', '米', '野'].includes(dest)) links.special ??= m[1]
      if (type === '快' && ['姫', '網', '野', '加', '米'].includes(dest)) links.rapid ??= m[1]
    }
  }
  return links
}
export function parseProfile(html, net, dir, type) {
  const section = html.match(/<tbody class="time-details">([\s\S]*?)<\/tbody>/)?.[1] || ''
  const text = clean(html.match(/列車種別(.*?)<\/tr>/s)?.[1] || '')
  if (type === 'special' ? !text.includes('新快速') : !text.startsWith('快速')) return
  const names = new Map(
    ['hokurikubiwako', 'kyoto', 'kobesanyo', 'kosei']
      .flatMap((k) => net.lines[corridors[k]])
      .map((s) => [net.stops[s].name.normalize('NFKC'), s]),
  )
  const spans = []
  let prev,
    via = []
  for (const m of section.matchAll(/<tr><td class="cell-fixed">(.*?)<\/td>(.*?)<\/tr>/gs)) {
    const id = names.get(clean(m[1]))
    const cell = clean(m[2])
    const times = [...cell.matchAll(/(\d{1,2}):(\d\d)(着|発)/g)].map((x) => [
      x[3],
      +x[1] * 3600 + +x[2] * 60,
    ])
    if (id && !times.length && cell.includes('レ')) {
      via.push(id)
      continue
    }
    const arr = times.find((x) => x[0] === '着')?.[1],
      dep = times.find((x) => x[0] === '発')?.[1]
    if (id && prev && arr > prev.dep && arr - prev.dep < 1800) {
      const path = [prev.id, ...via, id]
      if (path.slice(1).every((s, i) => net.edges[path[i] + '-' + s] || net.edges[s + '-' + path[i]])) {
        spans.push({
          path,
          seconds: arr - prev.dep,
          dwell: Math.max(25, Math.min(180, (dep ?? arr) - arr)),
        })
      }
    }
    via = []
    prev = id && dep ? { id, dep } : null
  }
  const ids = spans.map((x) => x.path[0])
  if (
    !ids.includes('0408') ||
    !ids.includes('0416') ||
    Math.sign(ids.indexOf('0416') - ids.indexOf('0408')) !== dir ||
    !spans.some((x) => x.path.length > 2)
  )
    return
  return spans
}
const session = (globalThis[Symbol.for('twrail.jr.patterns.v2.' + process.cwd())] ??= {})
export async function dailyPatterns(day, net) {
  const file = 'local/jr-patterns-v2-' + day + '.json'
  if (session.day !== day) {
    session.day = day
    session.data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {}
    session.retry = 0
  }
  const data = session.data
  if (Object.keys(data).length === 4 || session.retry > Date.now()) return data
  session.retry = Date.now() + 3600000
  async function page(path) {
    const r = await fetch(base + path + '?date=' + day, { signal: AbortSignal.timeout(10000) })
    if (!r.ok) throw Error('JR timetable unavailable')
    return r.text()
  }
  const refresh = (async () => {
    for (const [dir, id] of [
      [1, '2789011002'],
      [-1, '2798012002'],
    ]) {
      if (data[dir + 'special'] && data[dir + 'rapid']) continue
      try {
        const links = samples(await page('station-timetable/' + id), day)
        for (const [type, path] of Object.entries(links)) {
          if (data[dir + type]) continue
          const spans = parseProfile(await page(path), net, dir, type)
          if (!spans) continue
          data[dir + type] = { spans, source: base + path + '?date=' + day }
          fs.writeFileSync(file + '.tmp', JSON.stringify(data))
          fs.renameSync(file + '.tmp', file)
        }
      } catch {
        /* Leave unverified corridors in simulation mode. */
      }
    }
  })()
  // Keep live position updates independent of slow timetable pages.
  await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, 3000))])
  return data
}
