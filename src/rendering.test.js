import test from 'node:test'
import assert from 'node:assert/strict'
import { betweenPoses } from './visual-motion.js'
import { point } from './engine.js'
import { terrainIndex, decodeHeights } from './elevation.js'
import { buildScenery } from './scene-builder.js'

test('camera and trailing cars sample the same curved track between simulation ticks', () => {
  const path = {
    points: [
      [0, 0],
      [0, 10],
      [10, 10],
    ],
    arc: [0, 10, 20],
    len: 20,
  }
  const from = { path, t: { id: 'local' }, i: 1, d: 6, bearing: 179 }
  const to = { ...from, d: 14, bearing: -179, sample: (offset) => point(path, 14 + offset) }
  const halfway = betweenPoses(from, to, 0.5)
  assert.deepEqual(halfway.p, [0, 10])
  assert.deepEqual(halfway.sample(-2), [0, 8])
  assert.deepEqual(halfway.sample(2), [2, 10])
  assert.equal(halfway.bearing, 180)
  assert.equal(betweenPoses(from, to, 1), to)
  for (const change of [{ i: 2 }, { path: { ...path } }, { d: 5 }, { d: 2010 }, { t: { id: 'express' } }]) {
    const jump = { ...to, ...change }
    assert.equal(betweenPoses(from, jump, 0.5), jump)
  }
})

test('terrain sampling follows the best available DEM and interpolates across tile edges', () => {
  const dem = terrainIndex()
  const grid = new Float32Array(256 * 256)
  assert.equal(dem.height([0, 0], 41), 41)
  dem.add([10, 512, 512], grid.fill(5))
  assert.equal(dem.height([0, 0]), 5)
  const tile = new Float32Array(256 * 256)
  tile.set(decodeHeights([127, 255, 128, 255, 128, 1, 128, 255]))
  tile[255] = 10
  dem.add([14, 8192, 8192], tile)
  const pixel = 360 / (2 ** 14 * 256)
  assert.equal(dem.height([0, 0]), -0.5)
  assert.equal(dem.height([0.5 * pixel, 0]), 0.5)
  assert.equal(dem.height([255.5 * pixel, 0]), 10)
  dem.add([14, 8193, 8192], grid.fill(16))
  assert.equal(dem.height([255.5 * pixel, 0]), 13)
})

test('scenery buffers preserve track gauge, terrain grade and shared segment deduplication', () => {
  for (const gauge of [1067, 1435]) {
    const track = {
      ids: [1, 2],
      points: [
        [0, 0],
        [0.0002, 0],
      ],
      gauge,
    }
    const view = {
      center: [0, 0],
      scale: 1 / 40030000,
      zoom: 2,
      relief: true,
      tracks: [track],
      platforms: [],
      woods: [],
      buildings: [],
      sight: [],
      pitch: 65,
      bearing: 0,
    }
    const height = ([lon]) => lon * 10000
    const result = buildScenery(view, height)
    const m = result.boxes.matrices
    assert.ok(m.length > 100)
    assert.ok(m.every(Number.isFinite))
    assert.ok(Math.abs(2 * Math.abs(m[13]) - gauge / 1000) < 0.00001)
    assert.ok(m[2] > 0)
    assert.equal(result.stone.position.length, result.stone.normal.length)
    assert.equal(result.boxes.colors.length / 3, m.length / 16)
    const duplicate = { ...track, ids: [2, 1], points: track.points.slice().reverse() }
    assert.deepEqual(buildScenery({ ...view, tracks: [track, duplicate] }, height).boxes.matrices, m)
  }
})
