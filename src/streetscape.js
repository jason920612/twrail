import * as T from 'three'
import { terrainIndex } from './elevation.js'
import { subscribeTerrain } from './terrain.js'
function texture(bitmap) {
  const t = new T.Texture(bitmap)
  t.flipY = false
  t.wrapS = t.wrapT = T.RepeatWrapping
  t.colorSpace = T.SRGBColorSpace
  t.anisotropy = 8
  t.needsUpdate = true
  return t
}
function surface(group, bitmap) {
  const material = new T.MeshLambertMaterial({
    side: T.DoubleSide,
    vertexColors: true,
    map: bitmap ? texture(bitmap) : null,
  })
  const mesh = new T.Mesh(new T.BufferGeometry(), material)
  mesh.frustumCulled = false
  group.add(mesh)
  return (data) => {
    const next = new T.BufferGeometry()
    for (const [key, values] of Object.entries(data))
      next.setAttribute(key, new T.BufferAttribute(values, key === 'uv' ? 2 : 3))
    mesh.geometry.dispose()
    mesh.geometry = next
  }
}
function instances(group, shape, max, flatShading = false) {
  const mesh = new T.InstancedMesh(shape, new T.MeshLambertMaterial({ flatShading }), max)
  mesh.count = 0
  mesh.instanceColor = new T.InstancedBufferAttribute(new Float32Array(max * 3), 3)
  mesh.frustumCulled = false
  group.add(mesh)
  return ({ matrices, colors }) => {
    mesh.count = matrices.length / 16
    for (const [attribute, data] of [
      [mesh.instanceMatrix, matrices],
      [mesh.instanceColor, colors],
    ]) {
      if (!data.length) continue
      attribute.array.set(data)
      attribute.clearUpdateRanges()
      attribute.addUpdateRange(0, data.length)
      attribute.needsUpdate = true
    }
  }
}

function selectArea(layer, center, scale, zoom, relief, map, height) {
  const db = layer.layout
  const tracks = [],
    platforms = []
  const dx = 1800 / (110000 * Math.cos((center[1] * Math.PI) / 180)),
    dy = 1800 / 110000
  const styles = layer.net.structures
  for (const { edge, path, west, east, south, north } of layer.tracks) {
    if (
      styles?.[edge] ||
      west > center[0] + dx ||
      east < center[0] - dx ||
      south > center[1] + dy ||
      north < center[1] - dy
    )
      continue
    const rows = db?.edges[edge]
    if (rows) {
      for (const [ids, , , gauge, wire] of rows)
        tracks.push({ ids, points: ids.map((i) => db.nodes[i]), gauge, wire })
    } else tracks.push({ points: path, gauge: edge.startsWith('H') || edge.startsWith('M') ? 1435 : 1067 })
  }
  if (db)
    for (const ring of db.platforms) {
      const p = ring[0]
      if (Math.abs(p[0] - center[0]) < 0.008 && Math.abs(p[1] - center[1]) < 0.007) platforms.push(ring)
    }
  const train = layer.tracking && layer.poses.find((v) => v.t.id === layer.focus)
  return {
    tracks,
    platforms,
    center,
    scale,
    zoom,
    relief,
    altitude: height(center),
    baseUrl: map.getSource('base')?.tiles?.[0],
    bearing: map.getBearing(),
    pitch: map.getPitch(),
    sight: train ? [-90, -45, 0, 35, 70].map((d) => train.sample(d)) : [],
  }
}

// Only one job may be in flight. When the viewer moves faster than the
// worker, submit the latest viewport on completion instead of queuing frames.
export function streetscape(scene) {
  const group = new T.Group()
  group.visible = false
  scene.add(group)
  const terrain = terrainIndex()
  let worker,
    write,
    failed = false,
    pending,
    current,
    revision = 0,
    stop
  function start(map) {
    worker = new Worker(new URL('./scene-worker.js', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }) => {
      if (data.type === 'elevation') terrain.add(data.tile, data.grid)
      revision = data.revision
      if (data.type === 'scene') {
        const job = pending
        pending = null
        if (!write)
          write = {
            flat: surface(group),
            walls: surface(group, data.textures?.walls),
            stone: surface(group, data.textures?.stone),
            boxes: instances(group, new T.BoxGeometry(), 46000),
            trees: instances(group, new T.IcosahedronGeometry(1, 1), 4800, true),
          }
        for (const key in write) write[key](data.result[key])
        current = { ...job, revision }
      }
      map.triggerRepaint()
    }
    worker.onerror = () => {
      failed = true
      group.visible = false
      stop()
      worker.terminate()
      map.triggerRepaint()
    }
    stop = subscribeTerrain((tile, bytes) => worker.postMessage({ type: 'elevation', tile, bytes }))
  }
  return {
    height(p, defaultHeight) {
      return terrain.height(p, defaultHeight)
    },
    clear() {
      stop?.()
      worker?.terminate()
    },
    draw(layer, map, xy, height, scale) {
      if (!layer.photo || map.getZoom() < 15.8 || failed) {
        group.visible = false
        return false
      }
      if (!worker) start(map)
      const zoom = map.getZoom() >= 17 ? 2 : 1
      const relief = !!map.getTerrain()
      const [x, y] = current ? xy(current.center) : [Infinity, Infinity]
      const shift = Math.hypot(x, y)
      group.visible =
        !!current && current.tracks === layer.tracks && current.relief === relief && shift < 400
      if (group.visible) {
        group.position.set(x, y, 0)
        group.scale.set(current.scale / scale, current.scale / scale, 1)
      }
      if (pending) return group.visible
      const bearing = map.getBearing(),
        tracking = layer.tracking
      if (
        group.visible &&
        shift < (zoom === 2 ? 62 : 130) &&
        current.zoom === zoom &&
        current.tracking === tracking &&
        (!tracking || Math.abs(bearing - current.bearing) < 9) &&
        current.revision === revision
      )
        return true
      const center = map.getCenter().toArray()
      pending = { center, scale, zoom, relief, bearing, tracking, tracks: layer.tracks }
      const view = selectArea(layer, center, scale, zoom, relief, map, height)
      worker.postMessage({ type: 'build', view })
      return group.visible
    },
  }
}
