import { corridors } from './japan.js'

const jrLines = new Set(Object.values(corridors))
const shortName = {
  國營臺灣鐵路股份有限公司: '台鐵',
  台灣高速鐵路股份有限公司: '台灣高鐵',
  臺北大眾捷運股份有限公司: '台北捷運',
  東京都交通局: '都營',
  北海道旅客鉄道: 'JR北海道',
  東日本旅客鉄道: 'JR東日本',
  東海旅客鉄道: 'JR東海',
  西日本旅客鉄道: 'JR西日本',
  四国旅客鉄道: 'JR四国',
  九州旅客鉄道: 'JR九州',
}

// Keep source numbers as strings. The tracking key may encode the network or service day.
export function trainIdentity(t) {
  const key = String(t.id).replace(/⁻$/, '')
  const source = String(t.trainNo ?? '').trim()
  function identity(company, number, prefix = '', short = shortName[company] || company) {
    const label = short + ' ' + prefix + number + (key !== String(t.id) ? '（前日）' : '')
    return { company, short, number, prefix, label }
  }
  if (t.operator === '自營' || t.operator === 'AI') return identity(t.operator + '鐵路', key, '模擬 ')
  if (t.simulation) {
    const owner = t.line?.split(' · ')[0] || '模擬鐵路'
    return identity(owner === '東京都' ? '東京都交通局' : owner, key.replace(/^模/, ''), '模擬 ')
  }
  if (t.toei) {
    const company = '東京都交通局'
    if (!source) return identity(company, key.replace(/^T·/, ''), 'GTFS ')
    if (/^ODPT\d+$/.test(source)) return identity(company, source, '代碼 ', '都電')
    return identity(company, source)
  }
  if (t.metro) return identity('臺北大眾捷運股份有限公司', source || key, source ? '' : '暫編 ')
  if (t.hsr) return identity('台灣高速鐵路股份有限公司', source || key.replace(/^H/, ''))
  if (t.jrService || jrLines.has(t.line) || key.startsWith('W·'))
    return identity('西日本旅客鉄道', source || key.replace(/^W·/, ''))
  return identity('國營臺灣鐵路股份有限公司', source || key)
}

export const trainLabel = (t) => trainIdentity(t).label
const normalized = (s) =>
  String(s).normalize('NFKC').toLowerCase().replaceAll('台', '臺').replace(/\s+/g, '')
export function matchesTrain(t, query) {
  const { company, label, number, short } = trainIdentity(t)
  const q = normalized(query)
  return [label, company + number, short + number, t.id].some((s) => normalized(s).includes(q))
}
