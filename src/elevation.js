// Same normalised coordinates and Terrarium bilinear interpolation as the
// map. Index decoded tiles instead of calculating map coverage per vertex.
export function mercator([lon, lat]) {
  return [(lon + 180) / 360, (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2]
}
export function decodeHeights(pixels) {
  const metres = new Float32Array(pixels.length / 4)
  for (let i = 0; i < metres.length; i++) {
    const k = 4 * i
    metres[i] = pixels[k] * 256 + pixels[k + 1] + pixels[k + 2] / 256 - 32768
  }
  return metres
}
export function terrainIndex() {
  const tiles = new Map()
  const key = (z, x, y) => z * 2 ** 30 + x * 32768 + y
  return {
    add([z, x, y], values) {
      const id = key(z, x, y)
      tiles.delete(id)
      tiles.set(id, values)
      if (tiles.size > 48) tiles.delete(tiles.keys().next().value)
    },
    height(p, fallback = 0) {
      const [mx, my] = mercator(p)
      for (let z = 14; z >= 10; z--) {
        const x = mx * 2 ** z,
          y = my * 2 ** z,
          tx = Math.floor(x),
          ty = Math.floor(y)
        const tile = tiles.get(key(z, tx, ty))
        if (!tile) continue
        const a = (x - tx) * 256,
          b = (y - ty) * 256,
          i = Math.floor(a),
          j = Math.floor(b)
        const fx = a - i,
          fy = b - j,
          k = i + j * 256
        if (i < 255 && j < 255)
          return (
            (tile[k] * (1 - fx) + tile[k + 1] * fx) * (1 - fy) +
            (tile[k + 256] * (1 - fx) + tile[k + 257] * fx) * fy
          )
        function read(u, v) {
          const neighbor = tiles.get(key(z, tx + (u >> 8), ty + (v >> 8)))
          return neighbor
            ? neighbor[(v & 255) * 256 + (u & 255)]
            : tile[Math.min(v, 255) * 256 + Math.min(u, 255)]
        }
        return (
          (tile[k] * (1 - fx) + read(i + 1, j) * fx) * (1 - fy) +
          (read(i, j + 1) * (1 - fx) + read(i + 1, j + 1) * fx) * fy
        )
      }
      return fallback
    },
  }
}
