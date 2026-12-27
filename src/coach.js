import * as T from 'three'
import { fleet } from './fleet.js'

// All geometry shares a local frame: +X toward the driving end, +Z up.
// Body, cab glass, marker lights and stripes use the same surface functions.
export function coach(key, cab = true, tail = false, night = false, gauge = 1.067) {
  const spec = fleet[key],
    { width, roof, paint, stripe, fast, doors } = spec
  const half = width / 2,
    h = (cab ? spec.cabPitch : spec.pitch) / 2 - 0.13
  const start = cab ? h - spec.nose : h,
    points = [],
    colors = [],
    palette = new Map()
  const dark = 0x152032,
    metal = 0x828e99,
    black = 0x101924,
    glass = night ? 0xffdf9c : 0x284453,
    light = tail ? 0xf02c30 : 0xfff4b0,
    lower = spec.lower ?? 0x535e67
  function quad(a, b, c, d, color) {
    if (!palette.has(color)) palette.set(color, new T.Color(color).toArray())
    const rgb = palette.get(color)
    points.push(...a, ...b, ...c, ...c, ...d, ...a)
    for (let i = 0; i < 6; i++) colors.push(...rgb)
  }
  function strip(fn, u0, u1, v0, v1, color, n = 1, m = 1) {
    for (let i = 0; i < n; i++)
      for (let j = 0; j < m; j++) {
        const a = u0 + ((u1 - u0) * i) / n,
          b = u0 + ((u1 - u0) * (i + 1)) / n,
          c = v0 + ((v1 - v0) * j) / m,
          d = v0 + ((v1 - v0) * (j + 1)) / m
        quad(fn(a, c), fn(b, c), fn(b, d), fn(a, d), color)
      }
  }
  function box(x, y, z, l, w, height, color) {
    const a = x - l / 2,
      b = x + l / 2,
      c = y - w / 2,
      d = y + w / 2,
      e = z - height / 2,
      f = z + height / 2
    for (const u of [a, b]) quad([u, c, e], [u, d, e], [u, d, f], [u, c, f], color)
    for (const v of [c, d]) quad([a, v, e], [b, v, e], [b, v, f], [a, v, f], color)
    for (const r of [e, f]) quad([a, c, r], [b, c, r], [b, d, r], [a, d, r], color)
  }
  function disc(fn, u, v, w, r, color, n = 12) {
    for (let i = 0; i < n; i++) {
      const at = (k) => fn(u + w * Math.cos((2 * Math.PI * k) / n), v + r * Math.sin((2 * Math.PI * k) / n))
      const center = fn(u, v)
      quad(center, at(i), at(i + 1), center, color)
    }
  }
  const clamp = (x) => Math.min(1, Math.max(0, x)),
    smooth = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x))
  const base = key === 'yui' ? 0.42 : 0.88,
    band = key === 'e5' ? 2.25 : key === 'yui' ? 1.7 : 1.91
  const bandHeight = key === 'thsr' ? 0.4 : key === 'kyushu' ? 0.055 : key === 'e5' ? 0.095 : 0.18
  const levels = [
    base,
    1.15,
    1.25,
    1.45,
    band - bandHeight,
    band,
    2.24,
    2.42,
    roof - 0.55,
    roof - 0.31,
    roof - 0.15,
    roof - 0.045,
    roof,
  ].sort((a, b) => a - b)
  function cross(z) {
    const top = clamp((z - roof + 0.56) / 0.56)
    return half * (1 - 0.135 * (1 - smooth((z - base) / 0.67)) - 0.045 * top - 0.23 * top ** 5)
  }
  function sideColor(z) {
    if (z < 1.38 || (key === 'yui' && z < band - bandHeight)) return lower
    if (z <= band && z >= band - bandHeight) return stripe
    if (key === 'push' && z > 2.24 && z < roof - 0.55) return stripe
    if (key === 'e7' && z > roof - 0.31) return spec.cap
    if (key === 'e5' && z > band) return spec.cap
    if (key === 'toei5500' && z > roof - 0.31) return stripe
    if (key === 'emu3000' && z > 2.42 && z < roof - 0.55) return dark
    return paint
  }
  function shell(fn, colorFn, steps = 1) {
    for (let i = 1; i < levels.length; i++) {
      const l = levels[i - 1],
        r = levels[i]
      for (const sign of [-1, 1])
        for (let j = 0; j < steps; j++) {
          const u = j / steps,
            v = (j + 1) / steps
          quad(
            fn(u, sign, l),
            fn(v, sign, l),
            fn(v, sign, r),
            fn(u, sign, r),
            colorFn((u + v) / 2, (l + r) / 2),
          )
        }
    }
    for (const z of [base, roof]) strip((u, s) => fn(u, s, z), 0, 1, -1, 1, colorFn(0, z), steps)
  }
  shell(
    (u, sign, z) => [-h + (start + h) * u, sign * cross(z), z],
    (_, z) => sideColor(z),
  )
  box(-h, 0, 2.34, 0.025, width * 0.87, 2.68, paint)
  box(-h - 0.09, 0, 2.22, 0.26, 1.65, 2.46, dark)
  if (!cab) box(h, 0, 2.34, 0.025, width * 0.87, 2.68, paint)
  if (cab && fast) {
    // Separate hood height, cab crest and plan taper for each streamlined nose.
    const narrow = key === 'e5',
      duck = key === 'n700',
      crest = narrow ? 0.22 : duck ? 0.26 : 0.32
    const nose = (u, s, z) => {
      const ht = (narrow ? 0.616 : duck ? 0.535 : 0.51) * smooth((u - crest + 0.11) / 0.49) + 0.175 * u ** 5
      const w = Math.sqrt(Math.max(0.0004, 1 - u ** (narrow ? 2.75 : duck ? 4.6 : 3.45)))
      const mid = duck ? 1.25 : 1.19
      if (key === 'thsr' && z >= band - bandHeight) {
        const f = z <= band ? (z - band + bandHeight) / bandHeight : (roof - z) / (roof - band)
        z += f * 0.83 * smooth(u * 1.55)
      }
      return [start + u * spec.nose, s * cross(z) * w, mid + (z - mid) * (1 - ht)]
    }
    shell(
      nose,
      (u, z) => {
        if (z < 1.25) return lower
        if (key === 'thsr' && z <= band) return stripe
        if (key === 'e7' && z > roof - 0.55) return spec.cap
        if (key === 'e7' && z > roof - 0.85) return stripe
        if (key === 'e5' && z > band) return spec.cap
        if (z <= band && z >= band - bandHeight && (u < 0.46 || narrow)) return stripe
        return paint
      },
      24,
    )
    const top = (u, s, offset = 0.025) => {
      const [x, y, z] = nose(u, s, roof)
      return [x, y * 1.2, z + offset - 0.016 * s * s]
    }
    const wind = (u, s) =>
      top(
        u + 0.036 * (1 - s * s),
        s * (0.91 - 0.28 * smooth((u - crest + 0.1) / 0.31)),
        0.07 * (1 - s * s) + 0.027,
      )
    strip(wind, crest - 0.124, crest + 0.172, -1, 1, black, 8, 10)
    for (const sign of [-1, 1]) {
      strip(
        (u, s) => {
          const p = wind(u, s)
          p[2] += 0.012
          return p
        },
        crest - 0.08,
        crest + 0.147,
        0.022 * sign,
        0.89 * sign,
        0x254355,
        7,
        5,
      )
      const lamp = (u, s) => top(u, s, 0.05)
      disc(lamp, 0.585, sign * 0.76, 0.061, 0.128, black)
      disc((u, s) => top(u, s, 0.064), 0.585, sign * 0.76, 0.025, 0.079, light)
    }
  } else if (cab) {
    const depth = spec.nose
    const face = (u, z, off = 0) => {
      const curve =
        0.18 * u * u +
        0.12 * Math.abs(u) ** 8 +
        0.31 * smooth((z - 2.28) / (roof - 2.28)) +
        0.22 * (1 - smooth((z - base) / 0.75))
      return [h - depth * curve + off, u * cross(z), z]
    }
    shell(
      (v, s, z) => [start + (face(1, z)[0] - start) * v, s * cross(z), z],
      (_, z) => sideColor(z),
    )
    for (let j = 1; j < levels.length; j++)
      strip(face, -1, 1, levels[j - 1], levels[j], sideColor((levels[j - 1] + levels[j]) / 2), 16, 1)
    const maskColor = key === 'puyuma' ? stripe : key === 'push' || key === 'taroko' ? paint : black
    const taper = (z) => (spec.sweep ? 0.48 + 0.48 * smooth((z - 1.35) / 1.7) : 0.96)
    function panel(x0, x1, z0, z1, color, offset, tapered = false) {
      strip((u, z) => face(u * (tapered ? taper(z) : 1), z, offset), x0, x1, z0, z1, color, 14, 10)
    }
    const maskBottom = spec.sweep ? 1.53 : spec.gangway ? 2.06 : 2.15
    if (key === 'toei5500') panel(-1, 1, 1.42, roof - 0.09, stripe, 0.028, true)
    panel(-0.96, 0.96, maskBottom, roof - 0.16, maskColor, 0.048, true)
    if (key === 'puyuma') panel(-0.44, 0.44, 1.04, 1.58, stripe, 0.053)
    if (key === 'push') panel(-0.98, 0.98, 1.35, 2.16, stripe, 0.053)
    if (key === 'emu900') panel(-0.45, 0.45, 1.64, 1.72, 0xe0f9ff, 0.06)
    const door = spec.gangway
    if (door) {
      panel(-0.31, 0.31, 1.4, roof - 0.2, 0x313c4a, 0.065)
      panel(-0.245, 0.245, 2.16, roof - 0.58, glass, 0.079)
    }
    for (const sign of [-1, 1]) {
      const x = door ? 0.36 : 0.018
      panel(sign * x, sign * 0.81, 2.42, roof - 0.56, black, 0.076, true)
      panel(sign * (x + 0.03), sign * 0.76, 2.51, roof - 0.63, 0x2c5063, 0.098, true)
      strip((u, z) => face(sign * u, z + 0.21 * u, 0.126), x + 0.02, 0.59, 2.5, 2.525, black, 5)
      if (key !== 'yui' && key !== 'val') {
        const pos = spec.sweep ? 0.45 : 0.68
        const lightZ = key === 'toei5500' ? 1.62 : key === 'push' ? 1.73 : 1.99
        disc((u, z) => face(u, z, 0.081), pos * sign, lightZ, 0.156, 0.158, black)
        for (const dx of [-0.058, 0.058])
          disc((u, z) => face(u, z, 0.109), (pos + dx) * sign, lightZ, 0.043, 0.065, light, 8)
      }
      if (key === 'emu900' || key === 'puyuma')
        disc((u, z) => face(u, z, 0.074), sign * 0.53, roof - 0.38, 0.072, 0.09, light)
    }
    panel(-0.286, 0.286, roof - 0.5, roof - 0.23, dark, 0.094)
    for (let i = -3; i <= 3; i++)
      panel(
        i * 0.06 - 0.018,
        i * 0.06 + 0.018,
        roof - 0.427,
        roof - 0.317,
        night ? 0xffb66b : 0x6ba998,
        0.105,
      )
    if (!spec.sweep) {
      box(h - 0.21, 0, 1.12, 0.39, 1.14, 0.56, black)
      box(h - 0.015, 0, 1.07, 0.26, 0.55, 0.32, metal)
    }
  }
  const engine = key === 'push' && cab
  const doorCount = fast && cab ? 1 : doors
  const doorW = fast ? 0.88 : doors > 2 ? 1.34 : 1.05
  const xs = Array.from({ length: doorCount }, (_, i) =>
    doorCount === 1 ? start - 1.15 : -h + 1.48 + ((start + h - 2.96) * i) / (doorCount - 1),
  )
  const side = (x, z, l, d, c, offset = 0.015) => box(x, 0, z, l, width + offset * 2, d, c)
  if (!engine) {
    for (const x of xs) {
      side(x, 2.4, doorW, 2.04, dark)
      side(x, 2.41, doorW - 0.07, 1.99, fast ? paint : metal, 0.025)
      side(x, band - bandHeight / 2, doorW - 0.07, bandHeight, stripe, 0.033)
      side(x, 2.86, doorW - 0.19, 0.79, glass, 0.035)
      if (doors > 2) side(x, 2.38, 0.044, 2.02, black, 0.04)
    }
    const ranges = [-h + 0.32, ...xs, h]
    for (let i = 1; i < ranges.length; i++) {
      const left = ranges[i - 1] + (i > 1 ? doorW / 2 + 0.16 : 0.15),
        right = Math.min(start - 0.24, ranges[i] - (i <= xs.length ? doorW / 2 + 0.17 : 0.2))
      const n = Math.floor((right - left) / (fast ? 0.96 : 1.57))
      for (let j = 0; j < n; j++) {
        const size = (right - left) / n,
          x = left + size * (j + 0.5),
          w = fast ? 0.55 : Math.min(1.76, size - 0.18)
        side(x, 2.84, w, 0.85, black)
        side(x, 2.84, w - 0.08, 0.75, glass, 0.024)
        if (!fast && w > 1.4) side(x, 2.84, 0.035, 0.81, black, 0.032)
      }
    }
  } else for (let i = 0; i < 18; i++) side(-h + 2 + i * 0.56, 2.88, 0.22, 0.9, dark)
  if (key === 'thsr' || key === 'n700' || key === 'puyuma' || key === 'jr225' || key === 'jr323')
    side(
      (start - h) / 2,
      band - bandHeight - 0.085,
      start + h,
      0.063,
      key === 'thsr' ? dark : key === 'jr323' ? 0x704236 : stripe,
      0.044,
    )
  if (key === 'jr225') side((start - h) / 2, band + 0.085, start + h, 0.088, 0xbd985d, 0.04)
  if (key === 'toei5500') side((start - h) / 2, roof - 0.28, start + h, 0.17, stripe, 0.018)
  const cut = cab && fast ? Math.max(4.7, spec.nose * 0.4) : 1.3
  box((1.3 - cut) * 0.5, 0, 0.99, 2 * h - 1.3 - cut, width * 0.69, 0.44, black)
  for (const x of [-h + 2.65, h - cut - 1.35]) {
    box(x, 0, 0.86, 3.05, 2.42, 0.65, 0x282e35)
    if (fast) box(x, 0, 1.04, 3.28, width * 0.83, 0.49, lower)
    for (const side of [-1, 1])
      for (const dx of [-0.94, 0.94]) {
        const wheel = (u, v) => [u, side * (gauge / 2 + 0.06), v]
        disc(wheel, x + dx, 0.855, 0.4, 0.4, black)
        disc((u, v) => [u, side * (gauge / 2 + 0.075), v], x + dx, 0.855, 0.225, 0.225, metal, 8)
      }
  }
  if (!fast)
    for (const x of [-h * 0.49, h * 0.31]) {
      box(x, 0, roof + 0.094, 2.2, 1.89, 0.2, metal)
      for (let i = -3; i <= 3; i++) box(x + 0.23 * i, 0, roof + 0.202, 0.09, 1.29, 0.022, dark)
    }
  if ((!cab || engine) && !['val', 'yui', 'taipei'].includes(key)) {
    for (const [a, b, c, d] of [
      [-0.65, roof + 0.08, 0.59, roof + 0.67],
      [0.59, roof + 0.67, -0.68, roof + 1.22],
    ]) {
      const angle = Math.atan2(d - b, c - a),
        x = Math.sin(angle) * 0.05,
        z = Math.cos(angle) * 0.05
      for (const y of [-0.28, 0.28])
        quad([a - x, y, b + z], [c - x, y, d + z], [c + x, y, d - z], [a + x, y, b - z], black)
    }
    box(-0.68, 0, roof + 1.22, 0.14, 2.16, 0.085, dark)
  }
  // Chassis service cabinets, ventilated grilles and roof conduits.
  if (!fast && key !== 'yui') {
    for (const x of [-2, 1, 3]) {
      box(x, 0, 0.94, 1.55, width * 0.82, 0.62, 0x46515a)
      for (let j = -3; j <= 3; j++) box(x + j * 0.18, 0, 0.95, 0.076, width * 0.83, 0.34, dark)
    }
    for (const s of [-1, 1]) box((start - h) * 0.5, s * 0.88, roof + 0.03, start + h, 0.055, 0.065, metal)
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  geo.computeVertexNormals()
  return geo
}
