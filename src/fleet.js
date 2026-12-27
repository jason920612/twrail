// Approximate exterior dimensions in metres, derived for visualisation.
// A line or service class is not evidence of the actual equipment roster.
const white = 0xfafbf6,
  silver = 0xc5cbd0,
  navy = 0x122239
function model(label, pitch, width, roof, nose, paint, stripe, doors, options = {}) {
  return { label, pitch, width, roof, nose, paint, stripe, doors, cabPitch: pitch, ...options }
}
export const fleet = {
  thsr: model('台灣高鐵 700T', 25, 3.38, 3.95, 8.6, white, 0xff7612, 2, {
    fast: true,
    cabPitch: 27,
    lower: 0x343844,
  }),
  emu3000: model('台鐵 EMU3000', 20.5, 2.92, 3.95, 2.25, white, 0x31353b, 2, {
    sweep: true,
    lower: 0xe5e6e6,
  }),
  emu900: model('台鐵 EMU900', 20.5, 2.96, 3.99, 1.24, silver, 0x74d130, 3, { sweep: true }),
  taroko: model('台鐵 TEMU1000 太魯閣', 20.5, 2.89, 4.05, 3.1, white, 0xf78422, 2, { sweep: true }),
  puyuma: model('台鐵 TEMU2000 普悠瑪', 20.5, 2.92, 4.06, 2.85, white, 0xdd1f3d, 2, { sweep: true }),
  taipei: model('台北捷運 C381', 23.5, 3.18, 3.91, 0.52, silver, 0x2560b0, 4, { gangway: true }),
  jr225: model('JR 西日本 225 系', 20, 2.95, 4.06, 1.14, silver, 0x324e92, 3, { gangway: true }),
  jr323: model('JR 大阪環狀線 323 系', 20, 2.95, 4.03, 1.02, silver, 0xf36a22, 3, { gangway: true }),
  n700: model('新幹線 N700S', 25, 3.36, 3.6, 10.7, white, 0x163c79, 2, {
    fast: true,
    cabPitch: 27.35,
    lower: 0x86919f,
  }),
  e5: model('新幹線 E5 系', 25, 3.35, 3.65, 15, 0xe4e6e5, 0xf22384, 2, {
    fast: true,
    cabPitch: 26.5,
    cap: 0x008681,
  }),
  toei5500: model('都營淺草線 5500 形', 18, 2.84, 3.92, 0.86, silver, 0xeb4a43, 3, { sweep: true }),
  yui: model('沖繩單軌 1000 形', 14.7, 2.98, 3.96, 1.05, 0xf6f1de, 0xe82526, 2, { lower: 0x353d47 }),
  e7: model('新幹線 E7 系', 25, 3.38, 3.65, 9.15, white, 0xb56a44, 2, {
    fast: true,
    cabPitch: 26,
    cap: 0x1458bf,
  }),
  kyushu: model('九州新幹線 800 系', 25, 3.38, 3.65, 8.7, white, 0xac2739, 2, {
    fast: true,
    cabPitch: 27.35,
  }),
  push: model('台鐵 E1000 推拉式自強', 20.5, 2.91, 4.05, 1.25, silver, 0xf46b1b, 2, { cabPitch: 16.6 }),
  val: model('文湖線 VAL 256', 13.8, 2.56, 3.62, 0.7, white, 0x277cc6, 2, { lower: navy }),
}
export function referenceType(t) {
  if (t.modelKey && Object.hasOwn(fleet, t.modelKey)) return t.modelKey
  const l = t.line || ''
  if (t.hsr) return 'thsr'
  if (t.toei) return +t.number === 1 ? 'toei5500' : undefined
  if (t.metro) return l === '文湖線' ? 'val' : 'taipei'
  if (l.includes('沖縄都市モノレール')) return 'yui'
  if (l.includes('新幹線')) {
    if (/東北|北海道/.test(l)) return 'e5'
    if (/北陸|上越/.test(l)) return 'e7'
    if (l.includes('九州新幹線') && !l.includes('西九州')) return 'kyushu'
    return 'n700'
  }
  if (l.includes('大阪環') || l.includes('桜島線')) return 'jr323'
  if (l.includes('浅草線')) return 'toei5500'
  if (/京都線|神戶線|琵琶湖線|寶塚線|湖西線|西日本旅客鉄道 · (東海道|山陽)線/.test(l) && t.kind !== '特急')
    return 'jr225'
  return {
    新自強: 'emu3000',
    自強: 'push',
    區間: 'emu900',
    區間快: 'emu900',
    太魯閣: 'taroko',
    普悠瑪: 'puyuma',
  }[t.kind]
}

export const profiles = {
  express: { pitch: 25, width: 3.36, roof: 4.1, paint: 0xf9fcff, line: 0xf78027, nose: 8.5 },
  intercity: { pitch: 20.5, width: 2.96, roof: 4.18, paint: 0xf1f5fa, line: 0xb83238, nose: 2.1 },
  regional: { pitch: 20, width: 2.95, roof: 4.23, paint: 0xd0dbe5, line: 0x409bd0, nose: 0.8 },
  metro: { pitch: 23.5, width: 3.15, roof: 4.2, paint: 0xc5ccd2, line: 0x116db4, nose: 0.5 },
  compact: { pitch: 13.8, width: 2.54, roof: 3.6, paint: 0xebeeef, line: 0x9c643b, nose: 0.5 },
  jr: { pitch: 20, width: 2.94, roof: 4.25, paint: 0xceced1, line: 0x28537d, nose: 1.2 },
}
function type(t) {
  if (t.hsr || t.kind === '模擬新幹線') return 'express'
  if (t.toei) return t.number >= 5 ? 'compact' : 'metro'
  if (t.metro) return t.line === '文湖線' ? 'compact' : 'metro'
  if (t.kind.includes('自強') || ['太魯閣', '普悠瑪', '特急'].includes(t.kind)) return 'intercity'
  if (t.line) return 'jr'
  return 'regional'
}

export function stockSpec(t) {
  const variant = referenceType(t) ?? type(t)
  return { variant, spec: fleet[variant] ?? profiles[variant] }
}
export function consistLength(t, core) {
  const { spec } = stockSpec(t)
  const cab = Math.round((spec.cabPitch ?? spec.pitch) * 1000)
  const index = Math.max(0, Math.min(20, t.cars || 8) - 1)
  return (core.consistOffset(index, cab, Math.round(spec.pitch * 1000)) + cab) / 1000
}
