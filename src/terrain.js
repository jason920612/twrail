// Convert GSI signed centimetres to MapLibre Terrarium elevation tiles.
// For voids or unavailable surveys retain the complete regional terrain.
export function convertDEM(pixels) {
  for (let i = 0; i < pixels.length; i += 4) {
    let cm = (pixels[i] << 16) + (pixels[i + 1] << 8) + pixels[i + 2]
    if (cm === 0x800000 || !pixels[i + 3]) return false
    if (cm > 0x800000) cm -= 0x1000000
    const value = Math.round((cm / 100 + 32768) * 256)
    pixels[i] = value >> 16
    pixels[i + 1] = (value >> 8) & 255
    pixels[i + 2] = value & 255
  }
  return true
}
// Share the map's actual image bytes with the geometry worker. Keep a small
// recent window for a viewer that enters close-up after the DEM has loaded.
const recent = new Map(),
  listeners = new Set()
export function subscribeTerrain(fn) {
  listeners.add(fn)
  for (const { tile, bytes } of recent.values()) fn(tile, bytes)
  return () => listeners.delete(fn)
}
export async function terrainTile(params, abort) {
  const result = await fetchTerrain(params, abort)
  const tile = new URL(params.url).pathname.split('/').slice(1).map(Number)
  if (tile[0] >= 10) {
    recent.delete(params.url)
    recent.set(params.url, { tile, bytes: result.data.slice(0) })
    if (recent.size > 30) recent.delete(recent.keys().next().value)
    for (const fn of listeners) fn(tile, result.data)
  }
  return result
}
async function fetchTerrain({ url }, { signal }) {
  const path = new URL(url).pathname
  const [, z, x] = path.split('/').map(Number)
  const lon = (x * 360) / 2 ** z - 180
  if (z >= 14 && lon > 125 && lon < 147) {
    try {
      const res = await fetch('https://cyberjapandata.gsi.go.jp/xyz/dem5a_png' + path + '.png', { signal })
      if (res.ok) {
        const image = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none' })
        const canvas = new OffscreenCanvas(256, 256)
        const ctx = canvas.getContext('2d')
        ctx.drawImage(image, 0, 0)
        image.close()
        const rgba = ctx.getImageData(0, 0, 256, 256)
        if (convertDEM(rgba.data)) {
          ctx.putImageData(rgba, 0, 0)
          return { data: await (await canvas.convertToBlob()).arrayBuffer() }
        }
      }
    } catch (e) {
      if (signal.aborted) throw e
    }
  }
  const res = await fetch('https://s3.amazonaws.com/elevation-tiles-prod/terrarium' + path + '.png', {
    signal,
  })
  if (!res.ok) throw Error('DEM ' + res.status)
  return { data: await res.arrayBuffer() }
}
