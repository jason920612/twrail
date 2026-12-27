// Nominal platform locations. Network build snaps them to rail geometry.
export const hsrStations = [
  ['0990', '南港', 121.607, 25.053, '0980'],
  ['1000', '台北', 121.5169, 25.0478, '1000'],
  ['1010', '板橋', 121.4637, 25.014, '1020'],
  ['1020', '桃園', 121.2149, 25.0131],
  ['1030', '新竹', 121.0403, 24.807, '1194'],
  ['1035', '苗栗', 120.8255, 24.6054, '3150'],
  ['1040', '台中', 120.6158, 24.112, '3340'],
  ['1043', '彰化', 120.5747, 23.8743],
  ['1047', '雲林', 120.4171, 23.7365],
  ['1050', '嘉義', 120.3232, 23.4596],
  ['1060', '台南', 120.2863, 22.9248, '4272'],
  ['1070', '左營', 120.307, 22.687, '4340'],
]
export const hsrLine = hsrStations.map((x) => 'H' + x[0])
export function clockSeconds(text) {
  const [h, m, s = 0] = String(text).split(':').map(Number)
  if (
    !Number.isInteger(h) ||
    !Number.isInteger(m) ||
    !Number.isInteger(s) ||
    h < 0 ||
    h > 27 ||
    m < 0 ||
    m >= 60 ||
    s < 0 ||
    s >= 60
  )
    throw Error('高鐵班表時間格式異常')
  return h * 3600 + m * 60 + s
}
export function normalizeHSR(data, day) {
  if (!Array.isArray(data)) throw Error('高鐵班表格式異常')
  const trains = []
  for (const run of data) {
    if (run.TrainDate?.replaceAll('-', '') !== day) continue
    const no = run.DailyTrainInfo?.TrainNo
    if (!no || !Array.isArray(run.StopTimes)) continue
    let prev = 0,
      offset = 0
    const calls = run.StopTimes.map((t) => {
      const id = 'H' + t.StationID
      if (!hsrLine.includes(id)) throw Error('未知高鐵站 ' + id)
      let a = clockSeconds(t.ArrivalTime || t.DepartureTime) + offset
      if (a + 43200 < prev) {
        offset += 86400
        a += 86400
      }
      let d = clockSeconds(t.DepartureTime || t.ArrivalTime) + offset
      if (d + 43200 < a) {
        offset += 86400
        d += 86400
      }
      if (a < prev || d < a) throw Error('高鐵班表站序異常')
      prev = d
      return [id, a, d]
    })
    if (calls.length > 1)
      trains.push({
        id: 'H' + no,
        trainNo: no,
        kind: '高鐵',
        hsr: true,
        line: '台灣高鐵',
        cars: 12,
        color: '#ff9945',
        delay: 0,
        calls,
      })
  }
  if (!trains.length) throw Error('高鐵無當日班表')
  return trains
}
export function standardFare(matrix, a, b) {
  const x = hsrLine.indexOf(a),
    y = hsrLine.indexOf(b)
  return x < 0 || y < 0 || x === y ? null : (matrix?.[Math.max(x, y)]?.[Math.min(x, y)] ?? null)
}
