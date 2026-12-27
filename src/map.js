import { betweenPoses, canBlend } from './visual-motion.js'
import { streetscape } from './streetscape.js'
import { terrainTile } from './terrain.js'
import { trainLabel } from './train-identity.js'
import { aerial, terrainSource, sky, photoLayers, landscape, scenic } from './scenery.js'
import { rollingStock } from './stock.js'
import { services } from './metro.js'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import * as THREE from 'three'
maplibregl.addProtocol('rail-dem', terrainTile)
const tokyoColors = [null, '#ff7883', '#5eb9ff', '#b2d94e', '#ff75ae', '#f18bdc', '#6ae6a8']
export const color = (t) =>
  t.toei
    ? tokyoColors[t.number]
    : t.color
      ? t.color
      : t.kind.startsWith('區') || t.kind === '普通'
        ? '#55ddff'
        : t.kind === '莒光' || t.kind === '快速'
          ? '#ffbd64'
          : t.kind === '沙盒'
            ? '#bb96ff'
            : '#ff795e'
const railLayout = { 'line-join': 'round', 'line-cap': 'round' }
const geo = (features) => ({ type: 'FeatureCollection', features })
const feature = (type, coordinates, properties = {}) => ({
  type: 'Feature',
  geometry: { type, coordinates },
  properties,
})
const lerp = (z, a, b) => ['interpolate', ['linear'], ['zoom'], z, a, 18, b]
const vector = (id, type, layer, paint, filter) => ({
  id,
  type,
  source: 'base',
  'source-layer': layer,
  paint,
  ...(filter && { filter }),
})
const base = [
  { id: 'bg', type: 'background', paint: { 'background-color': '#172431' } },
  vector('wood', 'fill', 'landcover', { 'fill-color': '#173536' }),
  vector('park', 'fill', 'park', { 'fill-color': '#1c3c3d' }),
  vector('water', 'fill', 'water', { 'fill-color': '#0a1526' }),
  vector('river', 'line', 'waterway', { 'line-color': '#0a1526', 'line-width': lerp(8, 1, 6) }),
  vector('streets', 'line', 'transportation', { 'line-color': '#293a4b', 'line-width': lerp(10, 0.45, 5) }),
  vector('major', 'line', 'transportation', { 'line-color': '#425166', 'line-width': lerp(10, 0.75, 8) }, [
    'in',
    'class',
    'motorway',
    'trunk',
    'primary',
  ]),
  {
    ...vector('buildings', 'fill-extrusion', 'building', {
      'fill-extrusion-color': '#354958',
      'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8],
      'fill-extrusion-opacity': 0.8,
    }),
    minzoom: 14,
  },
  {
    ...vector('place', 'symbol', 'place', {
      'text-color': '#9eafbf',
      'text-halo-color': '#132130',
      'text-halo-width': 1,
    }),
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 13,
      'text-letter-spacing': 0.06,
    },
    filter: ['in', 'class', 'city', 'town', 'suburb'],
  },
]
export function createMap(click, getCore) {
  const map = new maplibregl.Map({
    container: 'map',
    center: innerWidth <= 850 ? [121.512, 25.0] : [121.48, 25.045],
    zoom: innerWidth <= 850 ? 11 : 11.9,
    pitch: 44,
    bearing: -12,
    maxPitch: 85,
    maxZoom: 23,
    attributionControl: false,
    canvasContextAttributes: { antialias: true },
    style: {
      version: 8,
      sky,
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      sources: {
        ...aerial,
        relief: terrainSource,
        base: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
        rails: { type: 'geojson', tolerance: 0.1, data: geo([]) },
        sidings: { type: 'geojson', tolerance: 0, data: geo([]) },
        stops: { type: 'geojson', data: geo([]) },
        journey: { type: 'geojson', tolerance: 0.1, data: geo([]) },
        notices: { type: 'geojson', data: geo([]) },
        draft: { type: 'geojson', data: geo([]) },
        selected: { type: 'geojson', tolerance: 0.1, data: geo([]) },
      },
      layers: [
        ...base.slice(0, -2),
        ...photoLayers,
        { ...base.at(-2), layout: { visibility: 'none' } },
        base.at(-1),
        {
          id: 'glow',
          type: 'line',
          layout: railLayout,
          source: 'rails',
          paint: { 'line-color': '#0d111b', 'line-width': lerp(9, 4, 14) },
        },
        {
          id: 'track',
          type: 'line',
          layout: railLayout,
          source: 'rails',
          paint: { 'line-color': ['coalesce', ['get', 'color'], '#4bdac1'], 'line-width': lerp(9, 1.4, 5) },
        },
        {
          id: 'siding',
          type: 'line',
          source: 'sidings',
          layout: railLayout,
          paint: { 'line-color': '#ffbf55', 'line-width': lerp(10, 1.5, 5) },
        },
        {
          id: 'journey',
          type: 'line',
          layout: railLayout,
          source: 'journey',
          paint: { 'line-color': '#ffc767', 'line-width': 5 },
        },
        {
          id: 'noticeTracks',
          type: 'line',
          layout: railLayout,
          source: 'notices',
          filter: ['==', '$type', 'LineString'],
          paint: {
            'line-color': ['case', ['==', ['get', 'level'], 2], '#ff6477', '#ffad56'],
            'line-width': lerp(9, 3, 8),
            'line-dasharray': [2, 1],
          },
        },
        {
          id: 'chosen',
          type: 'line',
          layout: railLayout,
          source: 'selected',
          paint: { 'line-color': '#fff7d3', 'line-width': 4, 'line-dasharray': [2, 1] },
        },
        {
          id: 'survey',
          type: 'line',
          source: 'draft',
          filter: ['==', '$type', 'LineString'],
          paint: { 'line-width': 5, 'line-color': '#efb64b', 'line-dasharray': [2, 1] },
        },
        {
          id: 'pins',
          type: 'circle',
          source: 'draft',
          filter: ['==', '$type', 'Point'],
          paint: {
            'circle-radius': 6,
            'circle-color': '#efb64b',
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': 2,
          },
        },
        {
          id: 'station',
          type: 'circle',
          source: 'stops',
          paint: {
            'circle-radius': lerp(8, 2, 7),
            'circle-color': '#101d26',
            'circle-stroke-width': 2,
            'circle-stroke-color': '#a0f9e4',
          },
        },
        {
          id: 'noticeStops',
          type: 'circle',
          source: 'notices',
          filter: ['==', '$type', 'Point'],
          paint: {
            'circle-radius': lerp(8, 5, 11),
            'circle-color': '#ffad56',
            'circle-opacity': 0.5,
            'circle-stroke-width': 2,
            'circle-stroke-color': '#ff6477',
          },
        },
        {
          id: 'names',
          type: 'symbol',
          source: 'stops',
          layout: {
            'text-field': ['get', 'name'],
            'text-size': 13,
            'text-font': ['Noto Sans Regular'],
            'text-offset': [0, 1.3],
            'text-anchor': 'top',
          },
          paint: { 'text-color': '#edfaff', 'text-halo-width': 2, 'text-halo-color': '#111d2a' },
        },
      ],
    },
  })
  map.addControl(
    new maplibregl.AttributionControl({
      compact: true,
      customAttribution:
        '<a href="https://www.openstreetmap.org/copyright">配線 © OpenStreetMap contributors · ODbL</a> | <a href="https://docs.overturemaps.org/attribution/">© Overture Maps Foundation</a> · 建物高度部分推估',
    }),
  )
  const layer = trainsLayer(getCore)
  let net,
    ready = false,
    poses = [],
    focus,
    follow = '',
    lastLine
  const markers = new Map()
  let notices = geo([])
  let closeView = 0,
    camera,
    style = '3d',
    quiet = false
  function syncTerrain() {
    if (!ready) return
    const enabled =
      style === '3d' && (quiet || map.getZoom() >= 15.8) && !['cab', 'window'].includes(follow)
    if (enabled !== !!map.getTerrain())
      map.setTerrain(enabled ? { source: 'relief', exaggeration: 1 } : null)
  }
  map.on('zoomend', syncTerrain)
  function appearance(next, hide) {
    style = next
    quiet = hide
    if (!ready) return
    const show = (id, on) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none')
    for (const item of base.slice(1))
      show(
        item.id,
        next !== 'rail' && !(item.id === 'buildings' && next === '3d') && !(hide && item.id === 'place'),
      )
    for (const id of Object.keys(aerial)) show(id, next === '3d')
    for (const id of ['station', 'names', 'chosen', 'track', 'glow', 'siding', 'journey']) show(id, !hide)
    for (const id of ['glow', 'track', 'chosen', 'siding'])
      map.setPaintProperty(
        id,
        'line-opacity',
        next === '3d' ? ['interpolate', ['linear'], ['zoom'], 13, 0.85, 16, 0.12, 18, 0] : 1,
      )
    syncTerrain()
    layer.photo = next === '3d'
    layer.flat = next === '2d' || next === 'rail'
  }
  function update() {
    if (!ready || !net) return
    map.getSource('notices').setData(notices)
    const colors = {}
    for (const [name, ids] of Object.entries(net.lines))
      if (services[name]) ids.slice(1).forEach((s, i) => (colors[ids[i] + '-' + s] = services[name][1]))
    map.getSource('rails').setData(
      geo(
        Object.entries(net.edges).map(([key, p]) =>
          feature('LineString', p, {
            color:
              (key.startsWith('JT') ? tokyoColors[+key[2]] : null) ||
              colors[key] ||
              (key.startsWith('H') ? '#ff9a4e' : '#4bdac1'),
          }),
        ),
      ),
    )
    map
      .getSource('stops')
      .setData(geo(Object.entries(net.stops).map(([id, { p, name }]) => feature('Point', p, { id, name }))))
    layer.net = net
    // Compute each rail's bounds once, including long cross-prefecture tracks.
    layer.tracks = Object.entries(net.edges).map(([edge, path]) => {
      let west = 180,
        east = -180,
        south = 90,
        north = -90
      for (const [lon, lat] of path) {
        west = Math.min(lon, west)
        east = Math.max(lon, east)
        south = Math.min(lat, south)
        north = Math.max(lat, north)
      }
      return { edge, path, west, east, south, north }
    })
    layer.structures = layer.tracks.filter(({ edge }) => net.structures?.[edge])
  }
  map.once('style.load', () => {
    map.addLayer(layer)
    ready = true
    appearance(style, quiet)
    update()
    draw()
  })
  map.on('click', (e) => {
    const s = map.queryRenderedFeatures(e.point, { layers: ['station', 'names'] })[0]
    if (s) click('station', s.properties.id)
    else click('ground', [e.lngLat.lng, e.lngLat.lat])
  })
  function draw() {
    if (!ready) return
    const sidings = poses.filter((v) => v.path.siding || v.clearedSiding)
    if (
      sidings.length !== layer.sidings.length ||
      sidings.some((v, i) => (v.path.siding || v.clearedSiding) !== layer.sidings[i]?.path)
    ) {
      layer.sidings = sidings.map((v) => ({
        path: v.path.siding || v.clearedSiding,
        edge: net.structures?.[v.a + '-' + v.b] ? v.a + '-' + v.b : v.b + '-' + v.a,
        loop: true,
      }))
      map.getSource('sidings').setData(geo(layer.sidings.map((s) => feature('LineString', s.path))))
    }
    const active = new Set(),
      z = map.getZoom(),
      bounds = map.getBounds()
    layer.poses = poses.filter(
      (v) => bounds.contains(v.p) && !(['cab', 'window'].includes(follow) && v.t.id === focus),
    )
    layer.focus = focus
    layer.tracking = follow === 'turnout' || scenic(follow) || follow === 'follow'
    const reserved = []
    const epsilon = z >= 14 ? 0 : (0.25 * 360) / (512 * 2 ** z)
    for (const v of [...layer.poses].sort(
      (a, b) =>
        Number(b.t.id === focus) - Number(a.t.id === focus) || Number(!!a.t.metro) - Number(!!b.t.metro),
    )) {
      const { t, p, bearing } = v
      if (
        quiet ||
        (follow === 'turnout' && t.id === focus) ||
        (z >= 16.5 && !layer.flat && t.id !== focus) ||
        follow === 'cab' ||
        follow === 'window'
      )
        continue
      active.add(t.id)
      let marker = markers.get(t.id)
      if (!marker) {
        const el = document.createElement('button')
        el.className = 'train'
        el.innerHTML = '<i></i><b></b>'
        el.onclick = (e) => {
          e.stopPropagation()
          click('train', t.id)
        }
        marker = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(p).addTo(map)
        markers.set(t.id, marker)
      }
      const el = marker.getElement()
      const label = trainLabel(t)
      if (el.lastChild.textContent !== label) {
        el.lastChild.textContent = label
        el.title = label + ' · ' + (t.jrService || t.kind)
        el.setAttribute('aria-label', el.title)
      }
      let mini = z < 10 && t.id !== focus
      if (z >= 10) {
        const pxy = map.project(p)
        const width = 44 + label.replace(/[^\x00-\xff]/g, 'xx').length * 7
        mini =
          t.id !== focus &&
          reserved.some(
            (q) => Math.abs(q.x - pxy.x) < (q.x <= pxy.x ? q.width : width) && Math.abs(q.y - pxy.y) < 25,
          )
        if (!mini) reserved.push({ x: pxy.x, y: pxy.y, width })
      }
      const classes =
        'train' +
        (focus === t.id ? ' picked' : '') +
        (mini ? ' mini' : '') +
        (z > 16 && !layer.flat ? ' high' : '')
      if (el.className !== classes) el.className = classes
      const tint = color(t)
      if (el.style.getPropertyValue('--t') !== tint) el.style.setProperty('--t', tint)
      const angle = Math.round(bearing - map.getBearing())
      const transform = 'rotate(' + angle + 'deg)'
      if (el.firstChild.style.transform !== transform) el.firstChild.style.transform = transform
      // Accumulate subpixel moves at overview zooms instead of relaying each
      // sample to a DOM marker (and projecting it again inside MapLibre).
      const { lng, lat } = marker.getLngLat()
      if (Math.abs(lng - p[0]) > epsilon || Math.abs(lat - p[1]) > epsilon) marker.setLngLat(p)
    }
    for (const [k, m] of markers)
      if (!active.has(k)) {
        m.remove()
        markers.delete(k)
      }
    if (z >= 14) map.triggerRepaint()
  }
  let chasing = false,
    frame,
    lastTick,
    lastMode
  let previous = new Map()
  function moveCamera(v) {
    const hide = scenic(follow)
    chasing = true
    try {
      layer.flat = false
      const cab = follow === 'cab' || follow === 'window'
      if (hide) {
        camera = landscape(v, follow, camera, performance.now(), getCore(), closeView)
        const { center, pitch, bearing, zoom } = camera
        map.jumpTo({ center, pitch, bearing, zoom })
      } else if (cab) {
        const elevation =
          (net.structures?.[v.a + '-' + v.b] || net.structures?.[v.b + '-' + v.a]) === '高架' ? 7 : 0
        map.jumpTo(
          map.calculateCameraOptionsFromCameraLngLatAltRotation(
            v.p,
            3.3 + elevation,
            v.bearing + (follow === 'window' ? 87 : 0),
            84,
            0,
          ),
        )
      } else if (follow === 'turnout') {
        // Frame the first few coaches so both tracks and the switch are visible.
        const mobile = innerWidth <= 850
        map.jumpTo({
          center: v.sample(-25),
          pitch: 46,
          zoom: mobile ? 18.15 : 18.85,
          bearing: v.bearing + 24,
          padding: {
            top: 0,
            left: mobile ? 0 : 96,
            right: 0,
            bottom: mobile ? Math.round(innerHeight * 0.4) : 0,
          },
          retainPadding: false,
        })
      } else
        map.jumpTo({
          center: v.p,
          padding: { top: 0, left: 0, right: 0, bottom: innerWidth <= 850 ? innerHeight * 0.35 : 0 },
          retainPadding: false,
          pitch: 64,
          zoom: 17.8,
          bearing: v.bearing + 32,
        })
    } finally {
      chasing = false
    }
  }
  function animate(v, running) {
    cancelAnimationFrame(frame)
    const start = performance.now()
    const tracking = !!(v && follow)
    const smooth =
      ready &&
      running &&
      follow === lastMode &&
      start - lastTick < 350 &&
      !layer.flat &&
      (tracking || map.getZoom() >= 14)
    lastTick = start
    lastMode = follow
    const before = previous
    const sample = (v, phase) => betweenPoses(before.get(v.t.id), v, phase)
    const chase = tracking && smooth && canBlend(before.get(v.t.id), v)
    if (tracking && !chase) moveCamera(v)
    draw()
    previous = new Map()
    if (!ready || layer.flat || (!tracking && map.getZoom() < 14)) return
    const visible = layer.poses
    for (const pose of visible) previous.set(pose.t.id, pose)
    if (tracking) previous.set(v.t.id, v)
    if (!smooth) return
    const moving = []
    for (let i = 0; i < visible.length; i++) {
      const pose = visible[i]
      if (!canBlend(before.get(pose.t.id), pose)) continue
      moving.push([i, pose])
      visible[i] = sample(pose, 0)
    }
    if (!moving.length && !chase) return
    function renderFrame() {
      if (layer.poses !== visible || follow !== lastMode) return
      const phase = Math.min(1, (performance.now() - start) / 125)
      for (const [i, pose] of moving) visible[i] = sample(pose, phase)
      if (chase) {
        const pose = sample(v, phase)
        moveCamera(pose)
        markers.get(v.t.id)?.setLngLat(pose.p)
      } else map.triggerRepaint()
      if (phase < 1) frame = requestAnimationFrame(renderFrame)
    }
    frame = requestAnimationFrame(renderFrame)
  }
  // jumpTo emits moveend synchronously. Avoid rebuilding all DOM markers
  // and testing viewport bounds again on every camera frame.
  map.on('moveend', () => {
    if (!chasing) draw()
  })
  map.on('dragstart', () => {
    if (!scenic(follow)) follow = ''
  })
  return {
    map,
    notices(index) {
      notices = geo(
        index
          ? [
              ...index.paths.map(({ points, level }) => feature('LineString', points, { level })),
              ...index.stations.map(({ point, level }) => feature('Point', point, { level })),
            ]
          : [],
      )
      if (ready) map.getSource('notices').setData(notices)
    },
    preview(path, points) {
      if (!ready) return
      map
        .getSource('draft')
        .setData(
          geo([
            ...(path?.length > 1 ? [feature('LineString', path)] : []),
            ...points.map((p) => feature('Point', p)),
          ]),
        )
    },
    journey(paths) {
      if (!ready) return
      map.getSource('journey').setData(geo(paths.map((p) => feature('LineString', p))))
      this.fitPaths(paths)
    },
    fitPaths(paths) {
      if (paths.length) {
        const bounds = new maplibregl.LngLatBounds()
        for (const p of paths.flat()) bounds.extend(p)
        map.fitBounds(bounds, {
          padding:
            innerWidth > 850
              ? { left: Math.min(455, innerWidth * 0.48), right: 80, top: 80, bottom: 120 }
              : { left: 32, right: 32, top: 88, bottom: innerHeight * 0.4 },
          maxZoom: 14,
        })
      }
    },
    scenicDistance() {
      closeView = (closeView + 1) % 3
      return closeView
    },
    lighting(hour, rain) {
      layer.light = Math.max(0, Math.sin((Math.PI * (hour - 5.8)) / 12.7)) * (rain ? 0.55 : 1)
      layer.rain = rain
    },
    setNet(n, layout) {
      layer.layout = layout
      net = n
      update()
    },
    show(list, id, mode, running = true) {
      poses = list
      focus = id
      const v = poses.find((v) => v.t.id === focus)
      if (mode !== undefined) {
        follow = mode
        syncTerrain()
      }
      const hide = !!v && scenic(follow)
      if (hide !== quiet || (follow && style !== '3d')) appearance(follow ? '3d' : style, hide)
      if (!hide) {
        camera = undefined
        closeView = 0
      }
      const line = v?.path
      if (ready && lastLine !== line) {
        lastLine = line
        map.getSource('selected').setData(geo(v ? [feature('LineString', v.path.points)] : []))
      }
      animate(v, running)
    },
    view(mode) {
      cancelAnimationFrame(frame)
      appearance(mode, false)
      map.easeTo({ pitch: layer.flat ? 0 : 55, bearing: 0 })
    },
    fly(p, zoom = 13, pitch = 48) {
      cancelAnimationFrame(frame)
      follow = ''
      if (pitch > 50) layer.flat = false
      map.flyTo({ center: p, zoom, pitch, duration: 1000, offset: innerWidth > 800 ? [170, 0] : [0, -100] })
    },
    stop() {
      cancelAnimationFrame(frame)
      if (quiet) appearance(style, false)
      camera = undefined
      follow = ''
    },
  }
}
function trainsLayer(getCore) {
  const scene = new THREE.Scene(),
    cam = new THREE.Camera()
  const drawCars = rollingStock(scene)
  const town = streetscape(scene)
  const cube = new THREE.BoxGeometry(),
    material = new THREE.MeshLambertMaterial()
  const mesh = new THREE.InstancedMesh(cube, material, 28000)
  mesh.frustumCulled = false
  const sun = new THREE.DirectionalLight(0xffffff, 2.3)
  sun.position.set(-1, -2, 5)
  scene.add(mesh, new THREE.AmbientLight(0xeaffff, 1.7), sun)
  let renderer, map
  const dummy = new THREE.Object3D(),
    tint = new THREE.Color()
  return {
    id: 'rolling-stock',
    type: 'custom',
    renderingMode: '3d',
    poses: [],
    sidings: [],
    onAdd(m, gl) {
      map = m
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl })
      renderer.autoClear = false
    },
    onRemove() {
      town.clear()
    },
    render(gl, args) {
      if (this.flat || map.getZoom() < 14 || !this.net) return
      sun.intensity = this.photo ? 2.25 : 0.4 + 2.1 * (this.light ?? 1)
      sun.position.x = (this.light ?? 1) * 4 - 2
      const origin = maplibregl.MercatorCoordinate.fromLngLat(map.getCenter())
      const scale = origin.meterInMercatorCoordinateUnits()
      const relief = !!map.getTerrain()
      const altitude = relief ? (map.queryTerrainElevation(map.getCenter()) ?? 0) : 0
      const height = (p) => (relief ? town.height(p, altitude) : 0)
      const xy = (p) => {
        const q = maplibregl.MercatorCoordinate.fromLngLat([p[0], p[1]])
        return [(q.x - origin.x) / scale, (origin.y - q.y) / scale]
      }
      cam.projectionMatrix
        .fromArray(args.defaultProjectionData.mainMatrix)
        .multiply(
          new THREE.Matrix4()
            .makeTranslation(origin.x, origin.y, 0)
            .scale(new THREE.Vector3(scale, -scale, scale)),
        )
      let n = 0
      function box(x, y, z, l, w, h, angle, c, slope = 0) {
        if (n >= 28000) return
        dummy.position.set(x, y, z)
        dummy.scale.set(l, w, h)
        dummy.rotation.set(0, -slope, angle, 'ZYX')
        dummy.updateMatrix()
        mesh.setMatrixAt(n, dummy.matrix)
        mesh.setColorAt(n++, tint.set(c))
      }
      const radius = map.getZoom() < 16 ? 3500 : 1300
      const styles = this.net.structures || {}
      const center = map.getCenter().toArray()
      const dx = radius / (110000 * Math.cos((center[1] * Math.PI) / 180)),
        dy = radius / 110000
      const detailed = town.draw(this, map, xy, height, scale)
      const tracks = detailed ? this.structures : this.tracks
      for (const { edge, path, west, east, south, north, loop } of this.sidings.length
        ? [...this.sidings, ...tracks]
        : tracks) {
        if (
          west > center[0] + dx ||
          east < center[0] - dx ||
          south > center[1] + dy ||
          north < center[1] - dy
        )
          continue
        const type = styles[edge],
          lift = type === '高架' ? 7 : 0
        for (let i = 1; i < path.length; i++) {
          const [x, y] = xy(path[i])
          if (Math.abs(x) > radius || Math.abs(y) > radius) continue
          const [u, v] = xy(path[i - 1]),
            l = Math.hypot(x - u, y - v),
            r = Math.atan2(y - v, x - u)
          const h1 = height(path[i - 1]),
            h2 = height(path[i])
          const z = lift + (relief ? 0.28 : 0) + (h1 + h2) / 2,
            span = Math.hypot(l, h2 - h1),
            slope = Math.atan2(h2 - h1, l)
          box(
            (x + u) / 2,
            (y + v) / 2,
            z + (loop ? 0.17 : 0.16),
            span + 0.25,
            4,
            0.32,
            r,
            loop ? 0x514c43 : 0x48505b,
            slope,
          )
          if (loop && map.getZoom() >= 17) {
            // Raised sleepers and a ground indicator at both turnout toes.
            if (l > 1) box((x + u) / 2, (y + v) / 2, z + 0.346, 0.24, 2.6, 0.06, r, 0x837364, slope)
            if (i === 1 || i === path.length - 1) {
              const xx = (i === 1 ? u : x) - Math.sin(r) * 3.8,
                yy = (i === 1 ? v : y) + Math.cos(r) * 3.8
              box(xx, yy, z + 0.73, 0.42, 0.42, 1.45, r, 0x27323c)
              box(xx, yy, z + 1.6, 0.48, 0.48, 0.34, r, 0xffbf55)
            }
          }
          for (const off of [-0.65, 0.65])
            box(
              (x + u) / 2 - off * Math.sin(r),
              (y + v) / 2 + off * Math.cos(r),
              z + 0.4,
              span,
              0.14,
              0.18,
              r,
              loop ? 0xffce77 : 0xb4c3cb,
              slope,
            )
          if (lift) box(u, v, z - 3.5, 1.5, 3, 7, r, 0x8295a3)
          if (type === '隧道')
            for (const off of [-2.8, 2.8])
              box(
                (x + u) / 2 - off * Math.sin(r),
                (y + v) / 2 + off * Math.cos(r),
                z + 2.8,
                span,
                0.6,
                5.6,
                r,
                0x677285,
                slope,
              )
          if (!loop && !this.photo && i === 1 && l > 0)
            box(x - 6 * Math.sin(r), y + 6 * Math.cos(r), z + 0.65, 90, 6, 1.3, r, 0x98aaba)
        }
      }
      const wheels = detailed && relief ? (p) => height(p) + 0.32 : height
      drawCars(this.poses, xy, styles, !this.photo && this.light < 0.2, wheels, getCore())
      mesh.count = n
      if (n)
        for (const attr of [mesh.instanceMatrix, mesh.instanceColor]) {
          attr.clearUpdateRanges()
          attr.addUpdateRange(0, n * attr.itemSize)
          attr.needsUpdate = true
        }
      renderer.resetState()
      renderer.render(scene, cam)
    },
  }
}
