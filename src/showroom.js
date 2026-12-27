import * as T from 'three'
import { fleet } from './fleet.js'
import { coach } from './coach.js'

// Inspect the very same lead-car mesh used by the live instanced renderer.
export function showroom(canvas, select) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(2, devicePixelRatio))
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(31, 1, 0.1, 150)
  camera.up.set(0, 0, 1)
  const light = new T.DirectionalLight(0xfff3dc, 2.15)
  light.position.set(7, -6, 11)
  const rim = new T.DirectionalLight(0x9fd6ff, 1.65)
  rim.position.set(-5, 5, 3)
  scene.add(new T.HemisphereLight(0xe9f4ff, 0xbabcc1, 1.6), light, rim)
  const material = new T.MeshStandardMaterial({
    vertexColors: true,
    side: T.DoubleSide,
    roughness: 0.45,
    metalness: 0.11,
  })
  let body,
    angle = -0.76,
    tilt = 0.16,
    zoom = 1,
    drag
  function draw() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h || !body) return
    if (camera.aspect !== w / h || canvas.width !== Math.floor(w * renderer.getPixelRatio()))
      renderer.setSize(w, h, false)
    camera.aspect = w / h
    const pitch = fleet[select.value].cabPitch
    const distance = (pitch * 0.5 + Math.max(10, (pitch * 1.4) / camera.aspect)) / zoom
    const x = Math.max(0, Math.min(1, (zoom - 1) / 1.25)) * (pitch * 0.5 - 2.2)
    camera.position.set(
      x + Math.cos(angle) * Math.cos(tilt) * distance,
      Math.sin(angle) * Math.cos(tilt) * distance,
      2.25 + Math.sin(tilt) * distance,
    )
    camera.lookAt(x, 0, 2.1)
    camera.updateProjectionMatrix()
    renderer.render(scene, camera)
  }
  function change() {
    if (body) {
      scene.remove(body)
      body.geometry.dispose()
    }
    body = new T.Mesh(coach(select.value), material)
    scene.add(body)
    angle = -0.76
    tilt = 0.16
    zoom = 1
    draw()
  }
  change()
  select.onchange = change
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId)
    drag = [e.clientX, e.clientY]
  }
  canvas.onpointermove = (e) => {
    if (!drag) return
    angle -= (e.clientX - drag[0]) * 0.009
    tilt = T.MathUtils.clamp(tilt + (e.clientY - drag[1]) * 0.008, -0.18, 1.35)
    drag = [e.clientX, e.clientY]
    draw()
  }
  canvas.onlostpointercapture = () => {
    drag = null
  }
  canvas.onwheel = (e) => {
    e.preventDefault()
    zoom = T.MathUtils.clamp(zoom * Math.exp(-e.deltaY * 0.001), 0.75, 3.7)
    draw()
  }
  for (const b of canvas.parentNode.querySelectorAll('[data-shot]'))
    b.onclick = () => {
      const side = b.dataset.shot === 'side'
      angle = side ? -Math.PI / 2 : -0.28
      zoom = side ? 0.87 : 2.04
      tilt = 0.1
      draw()
    }
  const resize = new ResizeObserver(draw)
  resize.observe(canvas)
  return () => {
    resize.disconnect()
    body.geometry.dispose()
    material.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }
}
