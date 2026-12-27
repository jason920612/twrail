export const corridors = {
  kobesanyo: 'JR 神戶線・山陽線',
  hokurikubiwako: '北陸線・琵琶湖線',
  takarazuka: 'JR 寶塚線',
  kyoto: 'JR 京都線',
  osakaloop: '大阪環狀線',
  nara: '奈良線 · 京都至木津',
  kosei: '湖西線',
  tozai: 'JR 東西線',
  gakkentoshi: '學研都市線',
  yamatoji: '大和路線',
  yumesaki: 'JR 夢咲線',
  sagano: '嵯峨野線',
}
export const jpId = (s) =>
  s === '3023' ? '0228' : s === '0227' ? '0402' : /^(25|16|03|05|06|0919|13|15|30)/.test(s) ? 'J' + s : s
export const isJapan = (s) => s.startsWith('J') || /^0[24]/.test(s)

// Merge overlapping source windows only when they describe the same train.
// A new snapshot of a different line must not refresh stale section evidence.
export function combineReports(feeds, previous) {
  const rows = new Map(),
    old = new Map(previous?.rows?.map((t) => [t.id, t]))
  for (const { at, rows: list } of feeds)
    for (const t of list) {
      const prior = rows.get(t.id)
      if (prior && (prior.at > at || (prior.at === at && (!t.station || prior.station)))) continue
      rows.set(t.id, { ...t, at })
    }
  for (const t of rows.values()) {
    const before = old.get(t.id)
    if (!before || t.station || before.dir !== t.dir) continue
    const last = before.at ?? previous.at
    if (last > t.at || t.at - last > 150000) continue
    if (!before.station && before.a === t.a && before.b === t.b) {
      t.entered = before.entered ?? last
      t.initial = before.initial ?? true
    } else if (before.station === t.a || before.station === t.b) {
      t.entered = Math.round((last + t.at) / 2)
      t.initial = false
    }
  }
  return {
    at: Math.max(...feeds.map((f) => f.at)),
    rows: [...rows.values()],
    feeds: feeds.map((f) => f.line),
  }
}
export function japanPath(t, net) {
  const { lines, stops } = net
  const line = t.line || corridors.kyoto
  let order = lines[line]
  if (!order) return
  const loop = order[0] === order.at(-1)
  const dest = String(t.dest || '')
    .normalize('NFKC')
    .replace('忍ケ丘', '忍ヶ丘')
  const by = (k) => lines[corridors[k]]
  const on = (prefix) => [t.a, t.b].some((s) => s?.startsWith(prefix))
  const trunk = ['kyoto', 'kobesanyo', 'hokurikubiwako', 'takarazuka', 'tozai', 'gakkentoshi', 'kosei'].map(
    (k) => corridors[k],
  )
  if (trunk.includes(line) && trunk.every((k) => lines[k])) {
    const lake = on('J06') || on('J0919') || (t.dir < 0 && t.destLine === 'kosei')
    const east = lake ? by('kosei') : by('hokurikubiwako')
    const center = lines[corridors.kyoto]
    const kobe = lines[corridors.kobesanyo],
      taka = lines[corridors.takarazuka]
    const onBranch = t.a?.startsWith('J16') || t.b?.startsWith('J16')
    const branch =
      onBranch ||
      (t.dir === 1 &&
        (t.destLine === 'takarazuka' ||
          taka.slice(4).some((s) => stops[s].name === dest) ||
          dest === '篠山口'))
    const west = branch ? taka : kobe
    const viaTozai =
      on('J13') ||
      on('J15') ||
      line === corridors.gakkentoshi ||
      (line === corridors.tozai && t.dir > 0) ||
      (t.dir < 0 && t.destLine === 'tozai')
    const combined = viaTozai
      ? [
          ...by('gakkentoshi').slice(0, -1),
          ...by('tozai').slice(0, -1),
          ...west.slice(west.indexOf('0419')),
        ]
      : [...east.slice(0, east.indexOf(center[0])), ...center.slice(0, center.indexOf(west[0])), ...west]
    if (combined.includes(t.a) && (t.station || combined.includes(t.b))) order = combined
  }
  if (line === corridors.nara && by('yamatoji')) order = order.concat(['J3022', 'J3020'])
  if (t.dir !== 1) order = order.slice().reverse()
  if (loop) order = order.slice(0, -1).concat(order)
  const i = order.indexOf(t.a),
    j = order.indexOf(t.b)
  const idx = t.station
    ? order.indexOf(t.station)
    : order[i + 1] === t.b
      ? i
      : order[j + 1] === t.a
        ? j
        : -1
  if (idx < 0) return
  const start = order[idx]
  let path = order.slice(idx, loop ? idx + lines[line].length : undefined)
  // For loop through-services the train leaves before completing a lap.
  const extend = (junction, tail) => {
    const i = path.indexOf(junction, t.station ? 0 : 1)
    if (i >= 0) path = path.slice(0, i + 1).concat(tail)
  }
  if (loop && t.destLine === 'yumesaki' && by('yumesaki')) extend('J2503', by('yumesaki').slice(1))
  if (loop && t.destLine === 'yamatoji' && by('yamatoji')) {
    const route = by('yamatoji')
    const j = route.indexOf('J2510')
    if (dest === 'JR難波') extend('J2510', route.slice(0, j).reverse())
    else extend('J2510', route.slice(j + 1))
  }
  if (
    line === corridors.yamatoji &&
    t.dir < 0 &&
    (t.destLine === 'osakaloop' || dest === '大阪') &&
    by('osakaloop')
  ) {
    const ring = by('osakaloop').slice().reverse()
    const at = ring.indexOf('J2508')
    const tail = ring.slice(at + 1).concat(ring.slice(1, ring.indexOf('J2510') + 1))
    extend('J2508', tail)
  }
  if (line === corridors.yamatoji && t.destLine === 'nara' && by('nara'))
    extend('0228', by('nara').slice(0, -1).reverse())
  if (line === corridors.yumesaki && t.dir < 0 && t.destLine === 'osakaloop' && by('osakaloop')) {
    const ring = by('osakaloop').slice().reverse()
    extend('J2503', ring.slice(ring.indexOf('J2503') + 1).concat(ring.slice(1, ring.indexOf('J2503'))))
  }
  let end = path.findIndex((s, n) => (!loop || n > 0) && stops[s].name === dest)
  // Keep through services inside the part of their route we actually cover.
  if (end < 0) {
    const exits = {
      kansaiairport: loop || line === corridors.yamatoji ? 'J2510' : '0416',
      kinokuni: loop ? 'J2510' : '0416',
    }
    const boundary =
      exits[t.destLine] || { 敦賀: 'J0510', 播州赤穂: '0456', 鳥取: '0458', 智頭: '0458' }[dest]
    if (boundary) end = path.indexOf(boundary)
  }
  if (end >= 0 && (end > 0 || t.station)) path = path.slice(0, end + 1)
  return { path, start, previous: order[idx - 1] || order[idx + 1] }
}

export const inRegion = (s, jp, tokyo = false) =>
  s.startsWith('X') || (isJapan(s) === jp && s.startsWith('JT') === tokyo)
