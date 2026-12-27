import { PMTiles } from 'pmtiles'
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import { buildScenery } from './scene-builder.js'
import { decodeHeights, terrainIndex, mercator } from './elevation.js'

const terrain = terrainIndex()
const archive = new PMTiles(
  'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/2026-12-16.0/buildings.pmtiles',
)
const cities = new Map()
const z = 14
let first = true
// Bake these two textures once. ImageBitmap uploads ignore WebGL's flipY,
// so orient the canvas for the UVs before transferring ownership.
function bake(paint) {
  const canvas = new OffscreenCanvas(512, 512)
  const ctx = canvas.getContext('2d')
  ctx.translate(0, 512)
  ctx.scale(1, -1)
  paint(ctx)
  return canvas.transferToImageBitmap()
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

let revision = 0
let current = new Set()
function changed() {
  postMessage({ type: 'dirty', revision: ++revision })
}
function features(data, layer, x, y, woods = false) {
  if (!data) return []
  const tile = new VectorTile(new Pbf(data)).layers[layer]
  const output = []
  for (let i = 0; i < (tile?.length || 0); i++) {
    const f = tile.feature(i)
    if (woods && f.properties.class !== 'wood') continue
    if (f.type === 3 && !f.properties.is_underground && !f.properties.hide_3d) {
      const { geometry, properties } = f.toGeoJSON(x, y, z)
      output.push({ geometry, properties })
    }
  }
  return output
}
async function cityTile(entry, x, y, baseUrl) {
  const key = x + '/' + y
  const base =
    baseUrl &&
    fetch(baseUrl.replace('{z}', z).replace('{x}', x).replace('{y}', y))
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .catch(() => null)
  let source
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      source = await archive.getZxy(z, x, y)
      break
    } catch {
      if (!current.has(key)) return
    }
  }
  try {
    if (source) entry.buildings = features(source.data, 'building', x, y)
    const primary = entry.buildings.length > 0
    if (primary && current.has(key)) changed()
    const data = await base
    if (!entry.buildings.length) entry.buildings = features(data, 'building', x, y)
    entry.woods = features(data, 'landcover', x, y, true)
    if (current.has(key) && ((!primary && entry.buildings.length) || entry.woods.length)) changed()
  } catch {
    /* A missing vector tile leaves the aerial layer visible. */
  }
}
function surroundings(view) {
  const [mx, my] = mercator(view.center)
  const r = 570 * view.scale
  const active = new Set()
  const buildings = [],
    woods = []
  for (let x = Math.floor((mx - r) * 2 ** z); x <= Math.floor((mx + r) * 2 ** z); x++) {
    for (let y = Math.floor((my - r) * 2 ** z); y <= Math.floor((my + r) * 2 ** z); y++) {
      const key = x + '/' + y
      active.add(key)
      let entry = cities.get(key)
      if (!entry) {
        entry = { buildings: [], woods: [] }
        cityTile(entry, x, y, view.baseUrl)
      }
      cities.delete(key)
      cities.set(key, entry)
      for (const f of entry.buildings) buildings.push(f)
      for (const f of entry.woods) woods.push(f)
    }
  }
  current = active
  while (cities.size > 9) cities.delete(cities.keys().next().value)
  return { buildings, woods }
}
async function elevation({ tile, bytes }) {
  try {
    const image = await createImageBitmap(new Blob([bytes]), { colorSpaceConversion: 'none' })
    const ctx = new OffscreenCanvas(256, 256).getContext('2d')
    ctx.drawImage(image, 0, 0)
    image.close()
    const grid = decodeHeights(ctx.getImageData(0, 0, 256, 256).data)
    terrain.add(tile, grid)
    postMessage({ type: 'elevation', tile, grid, revision: ++revision })
  } catch {
    /* Keep using the parent DEM if this tile is unavailable. */
  }
}
self.onmessage = ({ data }) => {
  if (data.type === 'elevation') return elevation(data)
  const { view } = data
  const height = view.relief ? (p) => terrain.height(p, view.altitude) : () => 0
  const result = buildScenery({ ...view, ...surroundings(view) }, height)
  const buffers = Object.values(result).flatMap((a) => Object.values(a).map((b) => b.buffer))
  let textures
  if (first && typeof OffscreenCanvas !== 'undefined') {
    textures = { stone: bake(ballast), walls: bake(facade) }
    buffers.push(textures.stone, textures.walls)
  }
  first = false
  postMessage({ type: 'scene', revision, result, textures }, buffers)
}
