import { coach } from './coach.js'
import { referenceType, fleet } from './fleet.js'
import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

// Body dimensions in metres. Body and glazing share the same rounded
// cross-section so that the windscreen follows the taper into the nose.
const profiles = {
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
function carGeometry(spec, cab, tail, night) {
  const { pitch, width, roof, paint, line, nose } = spec
  const h = pitch / 2 - 0.17,
    half = width / 2,
    belt = 2.18
  const pieces = []
  const dark = 0x172336,
    glass = night ? 0xffd88c : 0x233b50
  function add(geo, c) {
    const g = geo.index ? geo.toNonIndexed() : geo
    if (!g.attributes.color) {
      const tint = new T.Color(c),
        colors = []
      for (let i = 0; i < g.attributes.position.count; i++) colors.push(tint.r, tint.g, tint.b)
      g.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
    }
    g.deleteAttribute('uv')
    if (!g.attributes.normal) g.computeVertexNormals()
    pieces.push(g)
  }
  function box(x, y, z, l, w, d, c, angle = 0) {
    add(new T.BoxGeometry(l, w, d).rotateY(angle).translate(x, y, z), c)
  }
  const outline = [
    [0, 1],
    [0.74, 1],
    [0.91, 1.1],
    [0.995, 1.45],
    [1, 1.9],
    [1, 2.22],
    [1, 2.32],
    [1, 2.58],
    [0.998, 3.4],
    [0.97, roof - 0.38],
    [0.88, roof - 0.15],
    [0.64, roof - 0.04],
    [0, roof],
  ]
  const ring = [
    ...outline,
    ...outline
      .slice(1, -1)
      .reverse()
      .map(([a, b]) => [-a, b]),
  ]
  const start = cab ? h - nose : h
  const stations = [
    [-h, 1, 1],
    [start, 1, 1],
  ]
  if (cab) {
    for (const [u, w, y] of [
      [0.18, 0.989, 0.986],
      [0.34, 0.965, 0.905],
      [0.49, 0.91, 0.737],
      [0.65, 0.79, 0.6],
      [0.83, 0.615, 0.49],
      [0.94, 0.412, 0.41],
      [0.99, 0.2, 0.3],
      [1, 0.05, 0.2],
    ])
      stations.push([start + u * nose, w, y])
  }
  const xyz = ([x, w, y], i) => {
    const [side, z] = ring[i]
    return [x, half * side * w, 1.55 + (z - 1.55) * y]
  }
  const points = [],
    colors = []
  function triangle(a, b, c, hex) {
    const color = new T.Color(hex)
    points.push(...a, ...b, ...c)
    for (let j = 0; j < 3; j++) colors.push(color.r, color.g, color.b)
  }
  for (let i = 0; i < ring.length; i++) {
    const k = (i + 1) % ring.length
    for (let j = 1; j < stations.length; j++) {
      const a = xyz(stations[j - 1], i),
        b = xyz(stations[j - 1], k),
        c = xyz(stations[j], k),
        d = xyz(stations[j], i)
      const z = (ring[i][1] + ring[k][1]) / 2
      let tint =
        z < 1.4 ? 0x515966 : z >= 1.9 && z <= 2.22 ? line : z <= 2.32 && z > 2.22 ? 0x404c5e : paint
      if (cab && j >= 3 && j <= 4 && z > 3.15) tint = dark
      triangle(a, b, c, tint)
      triangle(c, d, a, tint)
    }
    triangle([-h, 0, 2.4], xyz(stations[0], k), xyz(stations[0], i), paint)
    triangle([h, 0, 1.8], xyz(stations.at(-1), i), xyz(stations.at(-1), k), paint)
  }
  const shell = new T.BufferGeometry()
  shell.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  shell.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  add(shell)
  const metro = spec === profiles.metro || spec === profiles.compact
  const doors = metro ? [-h + 0.9, -h * 0.34, h * 0.34, h - 1.3] : [-h + 1.1, start - 1.2]
  for (const x of doors) {
    if (x > start - 0.4) continue
    box(x, 0, 2.57, 1.3, width + 0.035, 2.32, 0x8d9ba5)
    box(x, 0, 2.98, 1.05, width + 0.06, 0.92, dark)
    box(x, 0, 2.57, 0.04, width + 0.09, 2.32, 0x323a43)
  }
  for (let x = -h + 2.8; x < start - 0.6; x += 1.53) {
    if (doors.some((d) => Math.abs(d - x) < 1.24)) continue
    box(x, 0, 3, 1.32, width + 0.035, 0.89, dark)
    box(x, 0, 3, 1.22, width + 0.055, 0.78, glass)
  }
  box(-h - 0.17, 0, 2.32, 0.35, 2.25, 2.45, 0x232c36)
  for (const x of [-h + 2.8, h - 2.8]) {
    box(x, 0, 0.98, 3.1, 2.45, 0.7, 0x202b36)
    for (const dx of [-0.92, 0.92])
      for (const side of [-1, 1])
        add(new T.CylinderGeometry(0.39, 0.39, 0.2, 12).translate(x + dx, side * 0.8, 0.84), 0x0e1d2e)
  }
  if (!cab) {
    for (const x of [-pitch * 0.25, pitch * 0.25]) box(x, 0, roof + 0.15, 3, 1.9, 0.31, 0x8d9ba5)
    if (!metro) {
      box(0, 0, roof + 0.42, 1.48, 0.16, 0.12, dark, -0.42)
      box(0, 0, roof + 0.96, 1.48, 0.16, 0.12, dark, 0.42)
      box(-0.65, 0, roof + 1.23, 0.15, 2.45, 0.1, 0x233144)
    }
  } else {
    for (const sign of [-1, 1]) {
      const x = start + nose * 0.83
      box(x, sign * half * 0.53, 1.96, 0.29, 0.43, 0.2, tail ? 0xfd4243 : 0xfff4ab)
    }
  }
  const geometry = mergeGeometries(pieces)
  for (const g of pieces) g.dispose()
  return geometry
}
export function rollingStock(scene) {
  const batches = new Map(),
    obj = new T.Object3D()
  const material = new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide })
  function addCar(key, variant, spec, cab, tail, night, x, y, z, angle, slope) {
    if (!batches.has(key)) {
      const batch = new T.InstancedMesh(
        fleet[variant] ? coach(variant, cab, tail, night) : carGeometry(spec, cab, tail, night),
        material,
        1024,
      )
      batch.frustumCulled = false
      batch.count = 0
      scene.add(batch)
      batches.set(key, batch)
    }
    const batch = batches.get(key)
    if (batch.count >= 1024) return
    obj.position.set(x, y, z)
    obj.rotation.set(0, -slope, angle, 'ZYX')
    obj.updateMatrix()
    batch.setMatrixAt(batch.count++, obj.matrix)
  }
  return (poses, xy, styles, night, height = () => 0, core) => {
    for (const batch of batches.values()) batch.count = 0
    for (const v of poses) {
      const { t, sample } = v,
        variant = referenceType(t) ?? type(t),
        spec = fleet[variant] ?? profiles[variant]
      const z = (styles[v.a + '-' + v.b] || styles[v.b + '-' + v.a]) === '高架' ? 7 : 0
      const n = Math.min(20, t.cars || 8)
      for (let i = 0; i < n; i++) {
        const pitch = i === 0 || i === n - 1 ? (spec.cabPitch ?? spec.pitch) : spec.pitch
        const offset =
          core.consistOffset(
            i,
            Math.round((spec.cabPitch ?? spec.pitch) * 1000),
            Math.round(spec.pitch * 1000),
          ) / 1000
        const front = sample(-offset - 1.5),
          back = sample(-offset - pitch + 1.5)
        const [x, y] = xy(front),
          [u, w] = xy(back),
          h1 = height(front),
          h2 = height(back)
        const tail = i > 0 && i === n - 1,
          cab = tail || i === 0
        if (Math.hypot(y - w, x - u) < 1) continue
        const angle = Math.atan2(y - w, x - u) + (tail ? Math.PI : 0)
        addCar(
          [variant, cab, tail, night].join(),
          variant,
          spec,
          cab,
          tail,
          night,
          (x + u) / 2,
          (y + w) / 2,
          z + (h1 + h2) / 2,
          angle,
          Math.atan2((h1 - h2) * (tail ? -1 : 1), Math.hypot(y - w, x - u)),
        )
      }
    }
    for (const batch of batches.values()) if (batch.count) batch.instanceMatrix.needsUpdate = true
  }
}
