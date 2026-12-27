// Taipei City Open Data, station entrances. Join lines by the named interchange.
export async function metroNetwork() {
  const url =
    'https://data.taipei/api/frontstage/tpeod/dataset/resource.download?rid=307a7f61-e302-4108-a817-877ccbfca7c1'
  const csv = new TextDecoder('big5').decode(await (await fetch(url)).arrayBuffer())
  const locations = new Map()
  for (const row of csv.trim().split(/\r?\n/).slice(1)) {
    const [, label, , lon, lat] = row.split(',')
    const name = label.replace(/站出口.*$|M\d+$/, '').trim()
    if (!locations.has(name)) locations.set(name, [])
    locations.get(name).push([+lon, +lat])
  }
  const stations = {},
    ids = new Map(),
    lines = {}
  function line(code, title, series) {
    lines[title] = series.split(' ').map((name, i) => {
      if (ids.has(name)) return ids.get(name)
      const points = locations.get(name)
      if (!points) throw Error('Unknown station: ' + name)
      const id = 'M' + code + String(i + 1).padStart(2, '0')
      ids.set(name, id)
      stations[id] = {
        name,
        p: [0, 1].map((axis) => +(points.reduce((n, p) => n + p[axis], 0) / points.length).toFixed(6)),
        metro: true,
      }
      return id
    })
  }
  line(
    'BL',
    '板南線',
    '頂埔 永寧 土城 海山 亞東醫院 府中 板橋 新埔 江子翠 龍山寺 西門 台北車站 善導寺 忠孝新生 忠孝復興 忠孝敦化 國父紀念館 市政府 永春 後山埤 昆陽 南港 南港展覽館',
  )
  line(
    'R',
    '淡水信義線',
    '廣慈/奉天宮 象山 台北101/世貿 信義安和 大安 大安森林公園 東門 中正紀念堂 台大醫院 台北車站 中山 雙連 民權西路 圓山 劍潭 士林 芝山 明德 石牌 唭哩岸 奇岩 北投 復興崗 忠義 關渡 竹圍 紅樹林 淡水',
  )
  line(
    'G',
    '松山新店線',
    '新店 新店區公所 七張 大坪林 景美 萬隆 公館 台電大樓 古亭 中正紀念堂 小南門 西門 北門 中山 松江南京 南京復興 台北小巨蛋 南京三民 松山',
  )
  line(
    'BR',
    '文湖線',
    '動物園 木柵 萬芳社區 萬芳醫院 辛亥 麟光 六張犁 科技大樓 大安 忠孝復興 南京復興 中山國中 松山機場 大直 劍南路 西湖 港墘 文德 內湖 大湖公園 葫洲 東湖 南港軟體園區 南港展覽館',
  )
  const orange = '南勢角 景安 永安市場 頂溪 古亭 東門 忠孝新生 松江南京 行天宮 中山國小 民權西路 大橋頭 '
  line('O', '中和新蘆線 · 迴龍', orange + '台北橋 菜寮 三重 先嗇宮 頭前庄 新莊 輔大 丹鳳 迴龍')
  line('L', '中和新蘆線 · 蘆洲', orange + '三重國小 三和國中 徐匯中學 三民高中 蘆洲')
  line('X', '新北投支線', '北投 新北投')
  line('K', '小碧潭支線', '七張 小碧潭')
  const transfers = Object.fromEntries(
    Object.entries({ 1000: '台北車站', '0990': '松山', '0980': '南港', 1020: '板橋', 1010: '龍山寺' }).map(
      ([k, v]) => [k, ids.get(v)],
    ),
  )
  return { stops: stations, lines, transfers }
}
