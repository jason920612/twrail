// Real imagery stays in MapLibre's on-demand tile cache. The underlying
// vector style remains visible if imagery is missing at an edge of coverage.
export const aerial = {
  twPhoto: {
    type: 'raster',
    tileSize: 256,
    minzoom: 9,
    maxzoom: 19,
    bounds: [117.9, 21.3, 122.4, 26.9],
    tiles: ['https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/{z}/{y}/{x}'],
    attribution:
      '<a href="https://maps.nlsc.gov.tw/" target="_blank" rel="noopener">正射影像 © 內政部國土測繪中心</a>',
  },
  jpPhoto: {
    type: 'raster',
    tileSize: 256,
    minzoom: 9,
    maxzoom: 18,
    bounds: [126, 24, 146.5, 46],
    tiles: ['https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg'],
    attribution:
      '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">出典：国土地理院 · 全国最新写真</a>',
  },
}
export const terrainSource = {
  type: 'raster-dem',
  tileSize: 256,
  encoding: 'terrarium',
  maxzoom: 14,
  tiles: ['rail-dem://terrain/{z}/{x}/{y}'],
  attribution:
    '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Terrain © Mapzen et al.</a> · <a href="https://maps.gsi.go.jp/development/ichiran.html">標高タイル加工 · 国土地理院</a>',
}
export const sky = {
  'sky-color': '#609ecf',
  'horizon-color': '#f5f6ee',
  'fog-color': '#c3d7e3',
  'fog-ground-blend': 0.15,
  'horizon-fog-blend': 0.65,
  'sky-horizon-blend': 0.65,
  'atmosphere-blend': 0.8,
}
export const photoLayers = Object.keys(aerial).map((id) => ({
  id,
  type: 'raster',
  source: id,
  paint: {
    'raster-fade-duration': 220,
    'raster-saturation': 0.06,
    'raster-contrast': 0.04,
    'raster-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0, 11, 1],
  },
}))
export const scenic = (mode) => mode === 'left' || mode === 'right'
export function landscape(v, side, previous, now, core, close = false) {
  const speed = Math.min(1200, Math.max(0, Math.round(v.speed * 10)))
  const cars = Math.min(20, Math.max(1, Math.round(v.t.cars || 6)))
  // Look down the track so sharp rail vertices don't shake the camera.
  const p = v.sample(-35),
    q = v.sample(45 + speed / 10)
  const heading =
    Math.hypot(q[1] - p[1], q[0] - p[0]) < 1e-7
      ? v.bearing
      : (Math.atan2((q[0] - p[0]) * Math.cos((p[1] * Math.PI) / 180), q[1] - p[1]) * 180) / Math.PI
  const target = heading + (side === 'left' ? -58 : 58)
  const zoom = core.scenicZoom(speed, cars) / 100 + (close === 2 ? 3.93 : close ? 2.3 : 0)
  const reset = !previous || previous.id !== v.t.id || now - previous.at > 1200
  const dt = reset ? 1 : Math.max(1, Math.min(250, Math.round(now - previous.at)))
  const delta = reset ? 0 : Math.round(10 * (((((target - previous.bearing) % 360) + 540) % 360) - 180))
  return {
    id: v.t.id,
    at: now,
    bearing: reset ? target : previous.bearing + core.scenicPan(delta, dt) / 10,
    zoom: reset ? zoom : previous.zoom + ((zoom - previous.zoom) * dt) / 900,
    center: v.sample(-Math.min(close === 2 ? 17 : close ? 50 : 170, cars * 9)),
    pitch: 67,
  }
}
