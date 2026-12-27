import * as T from 'three'

// Geometry stays in local metres. One pair of instanced buffers is reused
// across camera updates, with per-pixel material detail for close views.
function texture(w, h, paint) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  paint(canvas.getContext('2d'))
  const t = new T.CanvasTexture(canvas)
  t.wrapS = t.wrapT = T.RepeatWrapping
  t.colorSpace = T.SRGBColorSpace
  t.anisotropy = 8
  return t
}
function ballast(c) {
  c.fillStyle = '#564f4b'
  c.fillRect(0, 0, 512, 512)
  let seed = 5
  const random = () => (seed = Math.imul(seed, 16807) >>> 0) / 4294967296
  for (let i = 0; i < 28000; i++) {
    const x = random() * 512,
      y = random() * 512,
      d = random() * 5 + 1
    const n = Math.floor(61 + random() * 88)
    c.fillStyle = 'rgb(' + n + ',' + (n - 5) + ',' + (n - 10) + ')'
    c.beginPath()
    c.moveTo(x - d, y)
    c.lineTo(x, y - d)
    c.lineTo(x + d, y + d * 0.2)
    c.lineTo(x + 0.6 * d, y + d)
    c.closePath()
    c.fill()
    c.strokeStyle = '#2b231e77'
    c.stroke()
  }
}
function facade(c) {
  const rect = (color, ...a) => {
    c.fillStyle = color
    c.fillRect(...a)
  }
  rect('#ede9e0', 0, 0, 512, 512)
  for (let x = 0; x < 512; x += 32) rect('#cecac4', x, 0, 1, 512)
  for (let y = 0; y < 512; y += 16) rect('#d6d1c8', 0, y, 512, 1)
  for (let i = 0; i < 4; i++) {
    const x = 256 * (i % 2),
      y = 256 * Math.floor(i / 2)
    rect('#807d77', x + 24, y + 48, 208, 150)
    const g = c.createLinearGradient(x, y + 50, x + 22, y + 189)
    g.addColorStop(0, '#263642')
    g.addColorStop(0.45, i === 1 ? '#afc5cb' : '#6f91a4')
    g.addColorStop(1, '#344952')
    rect(g, x + 30, y + 55, 196, 136)
    for (const dx of [91, 162]) rect('#ebe9e1', x + dx, y + 55, 5, 136)
    if (i === 2) rect('#d3cfbfc2', x + 32, y + 56, 59, 134)
    rect('#34414c', x + 30, y + 96, 196, 5)
    rect('#f4f4f2', x + 19, y + 194, 218, 6)
    rect('#7a706a', x + 19, y + 200, 218, 5)
    rect('#acaaa7', x, y, 256, 4)
    rect('#ffffff', x, y + 4, 256, 3)
  }
}

function surface(scene, paint) {
  const geometry = new T.BufferGeometry()
  const mat = new T.MeshLambertMaterial({
    side: T.DoubleSide,
    vertexColors: true,
    map: paint ? texture(512, 512, paint) : null,
  })
  const mesh = new T.Mesh(geometry, mat)
  mesh.frustumCulled = false
  scene.add(mesh)
  let pos = [],
    uv = [],
    colors = []
  const tint = new T.Color()
  return {
    quad(a, b, c, d, color, u = 1, v = 1) {
      this.tri(a, b, c, color, [0, 0, u, 0, u, v])
      this.tri(a, c, d, color, [0, 0, u, v, 0, v])
    },
    tri(a, b, c, color, tex = [0, 0, 1, 0, 1, 1]) {
      pos.push(...a, ...b, ...c)
      uv.push(...tex)
      tint.set(color)
      for (let i = 0; i < 3; i++) colors.push(tint.r, tint.g, tint.b)
    },
    commit() {
      geometry.dispose()
      geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
      geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
      geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
      geometry.computeVertexNormals()
      pos = []
      uv = []
      colors = []
    },
  }
}
function localBuildings(map, xy, height, flat, walls, box, rails, train) {
  // Open a sight line only for chase and landscape cameras. Keep the
  // far side of the railway intact, as well as every free-camera view.
  const heading = (map.getBearing() * Math.PI) / 180
  const rise = Math.tan((Math.min(map.getPitch(), 80) * Math.PI) / 180)
  const c = Math.cos(heading),
    s = Math.sin(heading)
  // Include the next cache window of travel so a building that is
  // initially off to one side cannot sweep over the cab on approach.
  const sight = train
    ? [-90, -45, 0, 35, 70].map((offset) => {
        const [x, y] = xy(train.sample(offset))
        return [-(x * s + y * c), x * c - y * s]
      })
    : []
  const seen = new Set()
  let count = 0
  const footprint = map.querySourceFeatures('footprints', { sourceLayer: 'building' })
  const features = footprint.length
    ? footprint
    : map.querySourceFeatures('base', { sourceLayer: 'building' })
  for (const f of features) {
    if (f.properties.is_underground) continue
    if (f.properties.hide_3d) continue
    if (count > 1150) break
    const { type, coordinates } = f.geometry
    if (!['Polygon', 'MultiPolygon'].includes(type)) continue
    for (const polygon of type === 'Polygon' ? [coordinates] : coordinates) {
      const ring = polygon[0],
        p = ring[0],
        [x, y] = xy(p)
      if (x * x + y * y > 540 ** 2 || ring.length < 4) continue
      const tag = p.join() + ring[1].join()
      if (seen.has(tag)) continue
      seen.add(tag)
      const shape = ring.slice(0, -1).map((p) => new T.Vector2(...xy(p)))
      const area = Math.abs(T.ShapeUtils.area(shape))
      if (area < 6) continue
      const center = shape.reduce((m, n) => m.add(n), new T.Vector2()).multiplyScalar(1 / shape.length)
      // Exclude station roofs and station blocks over the running line.
      if (rails.has(cell(center.x, center.y)) || shape.some((p) => rails.has(cell(p.x, p.y)))) continue
      const {
        height: roofHeight,
        num_floors,
        render_height,
        render_min_height,
        min_height,
        subtype,
      } = f.properties
      const estimate = area < 38 ? 3.6 : area < 110 ? 6.8 : subtype === 'industrial' ? 8 : 9.5
      const h = Math.min(280, Math.max(3, +roofHeight || num_floors * 3.25 || +render_height || estimate))
      if (sight.length) {
        const depth = -(center.x * s + center.y * c),
          side = center.x * c - center.y * s
        const radius = Math.max(...shape.map((v) => v.distanceTo(center)))
        if (
          sight.some(
            ([d, w]) =>
              depth > d && depth - d - radius < rise * (h + 5) + 14 && Math.abs(side - w) < radius + 28,
          )
        )
          continue
      }
      const z = height(p),
        top = z + h,
        base = z + (+render_min_height || +min_height || -2)
      if (base >= top) continue
      const seed = Math.abs(Math.round(p[0] * 1e6 + p[1] * 1e5))
      const color = [0xf0dac3, 0xb5c4cb, 0xe8e6de, 0xc1b7ac, 0xbba18b, 0xe3dfcd][seed % 6]
      const roof =
        h < 12 ? [0x717985, 0x877c72, 0x587687, 0x67665e, 0x495456, 0x764d42][seed % 6] : 0xb8b5ae
      const pitched =
        shape.length === 4 &&
        polygon.length === 1 &&
        h <= 10 &&
        area > 32 &&
        area < 280 &&
        (f.properties.roof_shape ? ['hipped', 'gabled'].includes(f.properties.roof_shape) : seed % 3 !== 1)
      const holes = polygon.slice(1).map((r) => r.slice(0, -1).map((p) => new T.Vector2(...xy(p))))
      const all = [shape, ...holes].flat()
      if (pitched) {
        const [a, b, c, d] = shape
        const first = a.distanceTo(b) < b.distanceTo(c)
        const ridge = first
          ? [a.clone().lerp(b, 0.5), c.clone().lerp(d, 0.5)]
          : [b.clone().lerp(c, 0.5), d.clone().lerp(a, 0.5)]
        const [p, q] = ridge.map((v) => [
          ...v.lerp(center, 0.35).toArray(),
          top + Math.min(2.5, Math.sqrt(area) * 0.14),
        ])
        const [u, v, w, z] = (first ? [a, b, c, d] : [b, c, d, a]).map((v) => [v.x, v.y, top])
        flat.tri(u, v, p, roof)
        flat.quad(v, w, q, p, roof)
        flat.tri(w, z, q, roof)
        flat.quad(z, u, p, q, roof)
      } else
        for (const face of T.ShapeUtils.triangulateShape(shape, holes)) {
          flat.tri(...face.map((k) => [all[k].x, all[k].y, top]), roof)
        }
      for (const outline of [shape, ...holes])
        outline.forEach((a, j) => {
          const b = outline[(j + 1) % outline.length]
          const len = a.distanceTo(b)
          const textured = len > 2.8 && h > 3 && area > 24
          const material = textured ? walls : flat
          material.quad(
            [a.x, a.y, base],
            [b.x, b.y, base],
            [b.x, b.y, top],
            [a.x, a.y, top],
            color,
            Math.max(0.5, Math.round(len / 3.4) / 2),
            Math.max(0.5, Math.round((top - base) / 3.35) / 2),
          )
          if (!pitched && len > 1.5 && x * x + y * y < 240 ** 2)
            box(
              (a.x + b.x) / 2,
              (a.y + b.y) / 2,
              top + 0.05,
              len + 0.09,
              0.18,
              0.32,
              Math.atan2(b.y - a.y, b.x - a.x),
              0xb5b2a8,
            )
        })
      if (!holes.length && x * x + y * y < 250 ** 2 && area > 60 && area < 1100) {
        for (let j = 0; j < shape.length; j++) {
          const a = shape[j],
            b = shape[(j + 1) % shape.length],
            l = b.distanceTo(a)
          if (l < 6 || l > 32) continue
          const r = Math.atan2(b.y - a.y, b.x - a.x)
          const side = Math.sign(T.ShapeUtils.area(shape)),
            dx = side * Math.sin(r),
            dy = -side * Math.cos(r)
          const xx = (a.x + b.x) / 2,
            yy = (a.y + b.y) / 2
          if (seed % 3 === 0 && h > 5) {
            for (let z = top - 3; z > base + 3; z -= 3.25) {
              box(xx + dx * 0.4, yy + dy * 0.4, z, l * 0.72, 0.92, 0.17, r, 0xc5b9ab)
              box(xx + dx * 0.84, yy + dy * 0.84, z + 0.53, l * 0.72, 0.07, 0.97, r, 0x848f92)
              box(xx + dx * 0.84, yy + dy * 0.84, z + 1.04, l * 0.73, 0.1, 0.07, r, 0x454e52)
            }
          } else if (seed % 3 === 1) {
            box(xx + dx * 0.72, yy + dy * 0.72, base + 5, l * 0.76, 1.5, 0.18, r, 0x586976)
          }
        }
      }
      if (!pitched && seed % 4 !== 0 && h > 8 && area > 110 && !holes.length && x * x + y * y < 280 ** 2) {
        const a = shape[0],
          b = shape[1],
          r = Math.atan2(b.y - a.y, b.x - a.x)
        box(center.x, center.y, top + 0.95, 3.5, 2.8, 1.9, r, 0xd6d3c9)
        box(center.x, center.y, top + 2, 3.8, 3, 0.2, r, 0x767c83)
        box(center.x, center.y, top + 2.34, 1.7, 1.3, 0.55, r, 0xb6c1c6)
      }
      count++
    }
  }
}

function station(ring, xy, height, flat, box, japan) {
  const shape = ring.map((p) => new T.Vector2(...xy(p)))
  const heights = ring.map((p) => height(p) + 1.5)
  const faces = T.ShapeUtils.triangulateShape(shape, [])
  for (const f of faces) flat.tri(...f.map((i) => [shape[i].x, shape[i].y, heights[i]]), 0xbcb6aa)
  const area = T.ShapeUtils.area(shape)
  let longest = 0,
    angle = 0
  shape.forEach((a, i) => {
    const b = shape[(i + 1) % shape.length],
      l = b.distanceTo(a)
    const r = Math.atan2(b.y - a.y, b.x - a.x),
      x = (a.x + b.x) / 2,
      y = (a.y + b.y) / 2
    if (l > longest) {
      longest = l
      angle = r
    }
    const next = heights[(i + 1) % heights.length],
      top = (next + heights[i]) / 2,
      slope = Math.atan2(next - heights[i], l),
      span = Math.hypot(l, next - heights[i])
    box(x, y, top - 1, span + 0.025, 0.1, 2, r, 0x76716c, slope)
    box(x, y, top - 0.13, span + 0.04, 0.17, 0.23, r, 0xd3d1ca, slope)
    if (l > 2) {
      const off = Math.sign(area) * 0.57
      box(
        x - Math.sin(r) * off,
        y + Math.cos(r) * off,
        top + 0.014,
        span,
        japan ? 0.26 : 0.14,
        0.024,
        r,
        0xf2ba34,
        slope,
      )
    }
  })
  // Fit a canopy along the platform axis, using paired contour intersections
  // so the roof follows tapered islands and curved platform edges.
  const c = Math.cos(angle),
    s = Math.sin(angle)
  const pts = shape.map(({ x, y }) => [x * c + y * s, y * c - x * s])
  const min = Math.min(...pts.map((p) => p[0])),
    max = Math.max(...pts.map((p) => p[0]))
  for (let u = min + 0.17 * (max - min); u < max - 0.17 * (max - min); u += 9) {
    const edges = [],
      level = []
    pts.forEach(([x, y], i) => {
      const [a, b] = pts[(i + 1) % pts.length]
      if (x <= u !== a <= u) {
        const f = (u - x) / (a - x)
        edges.push(y + (b - y) * f)
        level.push(heights[i] + (heights[(i + 1) % pts.length] - heights[i]) * f)
      }
    })
    if (edges.length !== 2) continue
    const top = (level[0] + level[1]) / 2
    const width = Math.abs(edges[1] - edges[0]),
      v = (edges[0] + edges[1]) / 2
    if (width < 3.3 || width > 18) continue
    const x = c * u - s * v,
      y = s * u + c * v
    box(x, y, top + 1.75, 0.32, 0.34, 3.5, angle, japan ? 0x69747a : 0x724c42)
    box(x, y, top + 3.45, 0.22, width - 0.8, 0.24, angle, 0x50565b)
    box(x, y, top + 3.68, 9.02, width - 0.48, 0.19, angle, japan ? 0x929eaa : 0x8d8e88)
    for (const side of [-1, 1]) {
      const off = side * (width / 2 - 0.28)
      box(x - s * off, y + c * off, top + 3.66, 9.04, 0.13, 0.32, angle, 0xdfdbca)
    }
    if (width > 5) {
      box(x + c * 2, y + s * 2, top + 0.46, 2.1, 0.57, 0.17, angle, 0x5b7985)
      for (const d of [1.2, 2.8]) box(x + c * d, y + s * d, top + 0.2, 0.18, 0.45, 0.4, angle, 0x464b50)
    }
  }
}
const cell = (x, y) => Math.floor(x / 4) * 100000 + Math.floor(y / 4)
// Populate only wooded land-cover polygons. Positions are illustrative,
// with deterministic spacing and a clear strip along the railway.
function grove(group) {
  const leaves = new T.InstancedMesh(
    new T.IcosahedronGeometry(1, 1),
    new T.MeshLambertMaterial({ flatShading: true }),
    4800,
  )
  leaves.frustumCulled = false
  const obj = new T.Object3D(),
    tint = new T.Color()
  group.add(leaves)
  return (map, xy, height, rails, box) => {
    leaves.count = 0
    const used = new Set()
    const center = map.getCenter()
    const dx = 111320 * Math.cos((center.lat * Math.PI) / 180)
    for (const f of map.querySourceFeatures('base', { sourceLayer: 'landcover' })) {
      if (f.properties.class !== 'wood') continue
      const { type, coordinates } = f.geometry
      if (!type.endsWith('Polygon')) continue
      for (const poly of type === 'Polygon' ? [coordinates] : coordinates) {
        const shape = poly.map((ring) => ring.map(xy))
        const border = shape[0]
        const xs = border.map((p) => p[0]),
          ys = border.map((p) => p[1])
        if (
          Math.max(...xs) < -300 ||
          Math.min(...xs) > 300 ||
          Math.max(...ys) < -300 ||
          Math.min(...ys) > 300
        )
          continue
        const within = ([x, y], ring) => {
          let inside = false
          for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [a, b] = ring[i],
              [c, d] = ring[j]
            if (b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a) inside = !inside
          }
          return inside
        }
        const west = Math.max(-300, Math.min(...xs)),
          east = Math.min(300, Math.max(...xs))
        const south = Math.max(-300, Math.min(...ys)),
          north = Math.min(300, Math.max(...ys))
        const step = 6.8
        const oy = center.lat * 111320,
          ox = center.lng * 90000
        for (let lat = Math.ceil((south + oy) / step) * step; lat < north + oy; lat += step) {
          for (
            let lon = Math.ceil(((west * 90000) / dx + ox) / step) * step;
            lon < (east * 90000) / dx + ox;
            lon += step
          ) {
            if (leaves.count >= 4797) break
            const k = Math.abs(Math.sin(Math.round(lon) * 73 + Math.round(lat) * 91))
            const p = [(lon + Math.sin(k * 50) * 1.9) / 90000, (lat + Math.cos(k * 7) * 1.9) / 111320]
            const [x, y] = xy(p)
            if (
              used.has(cell(x, y)) ||
              rails.has(cell(x, y)) ||
              !within([x, y], border) ||
              shape.slice(1).some((h) => within([x, y], h))
            )
              continue
            used.add(cell(x, y))
            const z = height(p),
              h = 4.3 + 4 * k
            box(x, y, z + h * 0.29, 0.36, 0.36, h * 0.85, 0, 0x564030)
            for (let i = 0; i < 3; i++) {
              obj.position.set(
                x + Math.sin(i * 2.1 + k) * 1.3,
                y + Math.cos(i * 2.1 + k) * 1.3,
                z + h - i * 0.8,
              )
              obj.scale.set(2.4 + k, 2.1 + k, 2.2 + 1.4 * k)
              obj.rotation.z = k * 3.14
              obj.updateMatrix()
              leaves.setMatrixAt(leaves.count, obj.matrix)
              leaves.setColorAt(
                leaves.count++,
                tint.setHSL(0.21 + 0.085 * k, 0.34, 0.24 + 0.095 * k - i * 0.029),
              )
            }
          }
        }
      }
    }
    leaves.instanceMatrix.needsUpdate = true
    if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true
  }
}
export function streetscape(scene) {
  const group = new T.Group()
  scene.add(group)
  const trees = grove(group)
  const flat = surface(group),
    walls = surface(group, facade),
    stone = surface(group, ballast)
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshLambertMaterial(), 46000)
  mesh.frustumCulled = false
  group.add(mesh)
  const obj = new T.Object3D(),
    color = new T.Color()
  function box(x, y, z, l, w, h, r, tint, slope = 0) {
    if (mesh.count >= 46000) return
    obj.position.set(x, y, z)
    obj.scale.set(l, w, h)
    obj.rotation.set(0, -slope, r, 'ZYX')
    obj.updateMatrix()
    mesh.setMatrixAt(mesh.count, obj.matrix)
    mesh.setColorAt(mesh.count++, color.set(tint))
  }
  let anchor,
    lastTracks,
    relief,
    bearing,
    tracking,
    stamp = 0,
    dirty = true,
    level = 0
  return {
    changed() {
      dirty = true
    },
    draw(layer, map, xy, height, near) {
      group.visible = layer.photo && map.getZoom() >= 15.8
      if (!group.visible) return false
      const now = performance.now()
      const zoom = map.getZoom() >= 17 ? 2 : 1
      if (
        anchor &&
        tracking === layer.tracking &&
        (!tracking || Math.abs(map.getBearing() - bearing) < 9) &&
        relief === !!map.getTerrain() &&
        lastTracks === layer.tracks &&
        level === zoom
      ) {
        const [x, y] = xy(anchor)
        group.position.set(x, y, 0)
        if (Math.hypot(x, y) < (zoom === 2 ? 62 : 130) && (!dirty || now - stamp < 1100)) return true
      }
      dirty = false
      tracking = layer.tracking
      bearing = map.getBearing()
      relief = !!map.getTerrain()
      stamp = now
      anchor = map.getCenter().toArray()
      lastTracks = layer.tracks
      level = zoom
      group.position.set(0, 0, 0)
      mesh.count = 0
      const db = layer.layout,
        drawn = new Set(),
        rails = new Set(),
        spans = []
      function path(points, gauge, wire, ids) {
        let chain = 0
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1],
            b = points[i]
          const [x, y] = xy(a),
            [u, v] = xy(b)
          const l = Math.hypot(x - u, y - v),
            start = chain
          chain += l
          const radius = Math.hypot((x + u) / 2, (y + v) / 2)
          if (l < 0.005 || radius > 1600 + l / 2) continue
          if (ids) {
            const m = ids[i - 1],
              n = ids[i],
              key = Math.min(m, n) * 1e6 + Math.max(m, n)
            if (drawn.has(key)) continue
            drawn.add(key)
          }
          if (radius < 700 + l / 2)
            for (let j = 0; j <= l; j += 1.8) rails.add(cell(x + (j * (u - x)) / l, y + (j * (v - y)) / l))
          // Resample long OSM tangents against the DEM, including the
          // ballast and both wire spans, without resetting sleeper pitch.
          const parts = relief && radius - l / 2 < 450 ? Math.ceil(l / 6) : 1
          let p = a
          for (let j = 0; j < parts; j++) {
            const f = (j + 1) / parts
            const q = j + 1 === parts ? b : [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
            spans.push({
              a: p,
              b: q,
              x: x + ((u - x) * j) / parts,
              y: y + ((v - y) * j) / parts,
              u: x + (u - x) * f,
              v: y + (v - y) * f,
              l: l / parts,
              start: start + (l * j) / parts,
              radius,
              gauge,
              wire,
            })
            p = q
          }
        }
      }
      for (const { path: line, edge } of near) {
        const rows = db?.edges[edge]
        if (rows)
          for (const [ids, , , g, w] of rows)
            path(
              ids.map((i) => db.nodes[i]),
              g,
              w,
              ids,
            )
        else path(line, edge.startsWith('H') || edge.startsWith('M') ? 1435 : 1067, 0)
      }
      const railHeight = (p) => height(p) + (relief ? 0.32 : 0)
      const poles = new Set()
      spans.sort((a, b) => a.radius - b.radius)
      for (const { a, b, x, y, u, v, l, start, radius, gauge, wire } of spans) {
        const r = Math.atan2(v - y, u - x),
          c = Math.cos(r),
          s = Math.sin(r)
        const h1 = railHeight(a),
          h2 = railHeight(b),
          dz = h2 - h1
        const mid = (h1 + h2) / 2,
          slope = Math.atan2(dz, l),
          span = Math.hypot(l, dz)
        const at = (d, side, z) => [x + c * d - s * side, y + s * d + c * side, h1 + (dz * d) / l + z]
        const beam = (off, z, w, h, color) =>
          box((x + u) / 2 - s * off, (y + v) / 2 + c * off, mid + z, span + 0.045, w, h, r, color, slope)
        const close = radius - l / 2 < (zoom === 2 ? 230 : 105)
        const g = gauge / 2000
        stone.quad(
          at(0, -1.43, 0.19),
          at(l, -1.43, 0.19),
          at(l, 1.43, 0.19),
          at(0, 1.43, 0.19),
          0xffffff,
          l / 3,
          1,
        )
        for (const side of [-1, 1]) {
          stone.quad(
            at(0, side * 1.43, 0.19),
            at(l, side * 1.43, 0.19),
            at(l, side * 2.2, -0.68),
            at(0, side * 2.2, -0.68),
            0xb2aaa1,
            l / 3,
            0.28,
          )
          beam(side * g, 0.35, 0.09, 0.17, 0x714332)
          beam(side * g, 0.439, 0.086, 0.04, 0xc1c3c1)
          if (close) beam(side * g, 0.278, 0.17, 0.026, 0x584138)
        }
        if (close) {
          for (let d = Math.ceil(start / 0.62) * 0.62 - start; d < l; d += 0.62) {
            if (Math.hypot(x + c * d, y + s * d) > 280) continue
            box(...at(d, 0, 0.218), 0.235, 2.44, 0.102, r, 0x91887b, slope)
            if (radius < 95 && zoom === 2)
              for (const side of [-1, 1])
                for (const off of [-0.113, 0.113])
                  box(...at(d, side * g + off, 0.294), 0.13, 0.065, 0.056, r, 0x4a3831, slope)
          }
          if (a[2] === 1) {
            box(...at(0, 1.65, 0.32), 0.73, 0.43, 0.28, r, 0x555b60)
            box(...at(0, 1.65, 0.48), 0.68, 0.39, 0.04, r, 0xd7d7cb)
            box(...at(0, 0.52, 0.25), 0.09, 2.25, 0.065, r, 0x343738)
          }
        }
        if (wire && radius - l / 2 < 520) {
          beam(0, 5.65, 0.027, 0.027, 0x392f2c)
          beam(0, 6.69, 0.027, 0.027, 0x484848)
          for (let d = Math.ceil(start / 7) * 7 - start; d < l; d += 7) {
            box(...at(d, 0, 6.16), 0.022, 0.022, 1.05, r, 0x4a4943)
            if (Math.round((start + d) / 7) % 6 !== 0) continue
            for (const side of [-1, 1]) {
              const off = side * 3.7
              const [px, py] = at(d, off, 0),
                key = cell(px, py)
              if (rails.has(key) || poles.has(key)) continue
              poles.add(key)
              box(...at(d, off, 3.95), 0.26, 0.27, 7.9, r, 0x908e86)
              box(...at(d, off, 0.47), 0.65, 0.68, 0.97, r, 0xaaa69e)
              box(...at(d, off / 2, 7.45), 0.125, 4.55, 0.13, r, 0x555b5d)
              box(...at(d, off / 2, 6.94), 0.089, 4.55, 0.09, r, 0x686963)
              for (let j = 0; j < 8; j++) {
                box(
                  ...at(d, off - side * (j * 0.5 + 0.22), 7.19),
                  0.053,
                  0.052,
                  0.76,
                  r + Math.PI / 2,
                  0x5d6161,
                  j % 2 ? 0.81 : -0.81,
                )
              }
              box(...at(d, 0, 6.83), 0.155, 0.155, 0.33, r, 0xe4dcca)
              box(...at(d, off / 2, 5.69), 0.056, 3.78, 0.055, r, 0x454c51)
              break
            }
          }
        }
      }
      if (db)
        for (const ring of db.platforms) {
          const p = ring[0]
          if (Math.abs(p[0] - anchor[0]) < 0.008 && Math.abs(p[1] - anchor[1]) < 0.007)
            station(ring, xy, railHeight, flat, box, p[0] > 125)
        }
      localBuildings(
        map,
        xy,
        height,
        flat,
        walls,
        box,
        rails,
        tracking && layer.poses.find((v) => v.t.id === layer.focus),
      )
      trees(map, xy, height, rails, box)
      for (const m of [flat, walls, stone]) m.commit()
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      return true
    },
  }
}
