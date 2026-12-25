// The only file that calls three: it makes the map's meshes, colours them, moves the camera, picks and disposes.
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { fitDistance, FOV, towardCamera, VIEWS, type ViewName } from './camera'
import type { InfraMapLayout, MapBox, Vec3 } from './layout'
import { namespaceSeries, type InfraMapModel, type MapState } from './model'
import { mix, type MapPalette, type Rgb } from './palette'
import type { Found, Kind, Line, Related } from './view'

export interface SceneData {
  model: InfraMapModel
  layout: InfraMapLayout
  palette: MapPalette
  related: Related | null
  lines: Line[]
  shown: { services: boolean; entries: boolean }
}

export interface MapScene {
  setData(data: SceneData): void
  setSize(width: number, height: number): void
  view(name: ViewName): void
  rotate(dAzimuth: number, dPolar: number): void
  pan(dx: number, dy: number): void
  zoom(factor: number): void
  /** the object at a point of the canvas, in CSS pixels */
  pick(x: number, y: number): Found | null
  /** where a point of the map falls on the canvas, or null behind the camera */
  project(p: Vec3): { x: number; y: number } | null
  dispose(): void
}

const ANIMATE_MS = 9000
const FRAME_MS = 33
const RIPPLE_MS = 1600
const SEGMENTS = 22
const KINDS: Kind[] = ['pods', 'nodes', 'services', 'entries']

/** null when the browser gives no context. `strict` refuses one that is slow. */
export function createScene(canvas: HTMLCanvasElement, options: { strict: boolean; still: boolean; onFrame: () => void }): MapScene | null {
  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, failIfMajorPerformanceCaveat: options.strict })
  } catch {
    return null
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 5000)
  scene.add(new THREE.AmbientLight(0xffffff, 2.2))
  const sun = new THREE.DirectionalLight(0xffffff, 1.3)
  sun.position.set(-0.5, 1, 0.7)
  scene.add(sun)

  const geometries = {
    box: new THREE.BoxGeometry(1, 1, 1),
    round: new RoundedBoxGeometry(1, 1, 1, 2, 0.12),
    // an error is a circle and a warning a triangle, so that they differ without their colours
    ring: new THREE.RingGeometry(0.62, 0.74, 32).rotateX(-Math.PI / 2),
    triangle: new THREE.RingGeometry(0.68, 0.9, 3, 1, Math.PI / 2).rotateX(-Math.PI / 2),
    tube: new THREE.CylinderGeometry(1, 1, 1, 5, 1, true),
  }
  const solid = new THREE.MeshLambertMaterial()
  const flat = new THREE.MeshBasicMaterial()
  const ripple = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })

  const content = new THREE.Group()
  scene.add(content)

  let picks: Array<{ mesh: THREE.InstancedMesh; kind: Kind; ids: number[] }> = []
  let ripples: { mesh: THREE.InstancedMesh; at: Array<{ p: Vec3; r: number }> } | null = null
  let layout: InfraMapLayout | null = null
  const target = new THREE.Vector3()
  let azimuth = VIEWS['3d'][0]
  let polar = VIEWS['3d'][1]
  let distance = 100
  let zoom = 1
  let width = 1
  let height = 1
  let frame = 0
  let last = 0
  let until = 0
  let moved = true
  let gone = false

  const colour = new THREE.Color()
  const paint = (c: Rgb) => colour.setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace)
  const dummy = new THREE.Object3D()

  function instances(geometry: THREE.BufferGeometry, material: THREE.Material, count: number, set: (i: number, o: THREE.Object3D) => Rgb) {
    const mesh = new THREE.InstancedMesh(geometry, material, count)
    for (let i = 0; i < count; i++) {
      dummy.position.set(0, 0, 0)
      dummy.quaternion.identity()
      dummy.scale.set(1, 1, 1)
      const c = set(i, dummy)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
      mesh.setColorAt(i, paint(c))
    }
    content.add(mesh)
    return mesh
  }

  function clear() {
    for (const child of [...content.children]) {
      content.remove(child)
      ;(child as THREE.InstancedMesh).dispose()
    }
    picks = []
    ripples = null
  }

  function place(o: THREE.Object3D, box: MapBox) {
    o.position.set(...box.p)
    o.scale.set(...box.s)
  }

  function setData(data: SceneData) {
    clear()
    const { model, palette, related, shown } = data
    const refit = !layout || layout.width !== data.layout.width || layout.height !== data.layout.height || layout.depth !== data.layout.depth
    layout = data.layout
    renderer.setClearColor(paint(palette.bg))
    const okBlend = palette.dark ? 0.2 : 0.1
    const dimBlend = palette.dark ? 0.68 : 0.78

    const stateColour = (state: MapState, namespace: string | null): Rgb => {
      if (state === 'error') return palette.error
      if (state === 'warn') return palette.warn
      if (state === 'unknown' || namespace === null) return palette.node
      return mix(palette.series[namespaceSeries(namespace)], palette.bg, okBlend)
    }
    const lit = (kind: Kind, i: number, c: Rgb): Rgb => (related && !related[kind].has(i) ? mix(c, palette.bg, dimBlend) : c)

    const problems: Array<{ p: Vec3; r: number }> = []
    const warnings: Array<{ p: Vec3; r: number }> = []
    for (const kind of KINDS) {
      if ((kind === 'services' && !shown.services) || (kind === 'entries' && !shown.entries)) continue
      const boxes: Array<MapBox | null> = data.layout[kind]
      const ids = boxes.flatMap((b, i) => (b ? [i] : []))
      const mesh = instances(kind === 'nodes' ? geometries.box : geometries.round, solid, ids.length, (n, o) => {
        const i = ids[n]
        const box = boxes[i]!
        place(o, box)
        const object = model[kind][i]
        const state = object.state
        if (state === 'error' || state === 'warn') (state === 'error' ? problems : warnings).push({ p: [box.p[0], box.p[1] + box.s[1] / 2 + 0.06, box.p[2]], r: Math.max(box.s[0], 0.8) })
        // a node that was not read is paler than one that is Ready
        if (kind === 'nodes') return lit(kind, i, state === 'ok' ? palette.node : state === 'unknown' ? mix(palette.node, palette.bg, 0.65) : stateColour(state, null))
        return lit(kind, i, stateColour(state, (object as { namespace: string }).namespace))
      })
      picks.push({ mesh, kind, ids })
    }

    const plates = data.layout.plates.filter((p) => (p.kind === 'namespace' ? shown.services : p.kind === 'entries' ? shown.entries : true))
    instances(geometries.box, solid, plates.length, (i, o) => {
      const p = plates[i]
      o.position.set(p.x, p.y - 0.1, p.z)
      o.scale.set(p.w, 0.12, p.d)
      return palette.plate
    })

    const point = (at: Found, side: 1 | -1): THREE.Vector3 | null => {
      const box = data.layout[at.kind][at.index]
      return box ? new THREE.Vector3(box.p[0], box.p[1] + (side * box.s[1]) / 2, box.p[2]) : null
    }
    const segments: Array<{ a: THREE.Vector3; b: THREE.Vector3; c: Rgb }> = []
    for (const line of data.lines) {
      const from = point(line.from, -1)
      const to = point(line.to, 1)
      if (!from || !to) continue
      const bend = (from.y - to.y) * 0.5
      const curve = new THREE.CubicBezierCurve3(from, from.clone().setY(from.y - bend), to.clone().setY(to.y + bend), to)
      const service = line.from.kind === 'services' ? line.from.index : line.to.index
      const c = related ? palette.series[namespaceSeries(model.services[service].namespace)] : palette.line
      const points = curve.getPoints(SEGMENTS)
      for (let k = 0; k < SEGMENTS; k++) segments.push({ a: points[k], b: points[k + 1], c })
    }
    const up = new THREE.Vector3(0, 1, 0)
    const radius = Math.max(0.035, data.layout.width * 0.0007)
    instances(geometries.tube, flat, segments.length, (i, o) => {
      const { a, b, c } = segments[i]
      const along = b.clone().sub(a)
      o.position.copy(a).addScaledVector(along, 0.5)
      o.scale.set(radius, along.length(), radius)
      o.quaternion.setFromUnitVectors(up, along.normalize())
      return c
    })

    const ring = (i: number, o: THREE.Object3D) => {
      o.position.set(...problems[i].p)
      o.scale.set(problems[i].r, 1, problems[i].r)
      return palette.error
    }
    instances(geometries.ring, flat, problems.length, ring)
    instances(geometries.triangle, flat, warnings.length, (i, o) => {
      o.position.set(...warnings[i].p)
      o.scale.set(warnings[i].r, 1, warnings[i].r)
      return palette.warn
    })
    if (problems.length && !options.still) ripples = { mesh: instances(geometries.ring, ripple, problems.length, ring), at: problems }

    if (refit) fit()
    wake()
  }

  function fit() {
    if (!layout) return
    target.set(0, layout.height / 2, 0)
    distance = fitDistance([layout.width / 2, layout.height / 2, layout.depth / 2], azimuth, polar, width / height) * 1.08
    zoom = 1
  }

  function aim() {
    const back = towardCamera(azimuth, polar)
    camera.position.set(back[0], back[1], back[2]).multiplyScalar(distance / zoom).add(target)
    camera.lookAt(target)
    camera.updateMatrixWorld()
  }

  function draw(now: number) {
    frame = 0
    if (gone) return
    const animating = !!ripples && now < until && !document.hidden
    if (animating && !moved && now - last < FRAME_MS) {
      frame = requestAnimationFrame(draw)
      return
    }
    last = now
    if (ripples) {
      const phase = (now % RIPPLE_MS) / RIPPLE_MS
      ripples.mesh.visible = animating
      ripple.opacity = 1 - phase
      ripples.at.forEach(({ p, r }, i) => {
        dummy.quaternion.identity()
        dummy.position.set(...p)
        dummy.scale.set(r * (1 + phase), 1, r * (1 + phase))
        dummy.updateMatrix()
        ripples!.mesh.setMatrixAt(i, dummy.matrix)
      })
      ripples.mesh.instanceMatrix.needsUpdate = true
    }
    aim()
    renderer.render(scene, camera)
    if (moved) {
      moved = false
      options.onFrame()
    }
    if (animating) frame = requestAnimationFrame(draw)
  }

  function request() {
    if (!frame && !gone) frame = requestAnimationFrame(draw)
  }

  // Something changed: draw it, and let the rings move for a while.
  function wake() {
    moved = true
    until = performance.now() + ANIMATE_MS
    request()
  }

  const onVisibility = () => {
    if (!document.hidden) wake()
  }
  document.addEventListener('visibilitychange', onVisibility)

  const raycaster = new THREE.Raycaster()

  return {
    setData,
    setSize(w, h) {
      if (!w || !h || (w === width && h === height)) return
      width = w
      height = h
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      fit()
      wake()
    },
    view(name) {
      ;[azimuth, polar] = VIEWS[name]
      fit()
      wake()
    },
    rotate(dAzimuth, dPolar) {
      azimuth += dAzimuth
      polar = Math.min(1.5, Math.max(0.1, polar + dPolar))
      wake()
    },
    pan(dx, dy) {
      const scale = (2 * (distance / zoom) * Math.tan((FOV * Math.PI) / 360)) / height
      camera.updateMatrixWorld()
      target.addScaledVector(new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0), -dx * scale)
      target.addScaledVector(new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1), dy * scale)
      wake()
    },
    zoom(factor) {
      zoom = Math.min(8, Math.max(0.6, zoom * factor))
      wake()
    },
    pick(x, y) {
      aim()
      raycaster.setFromCamera(new THREE.Vector2((x / width) * 2 - 1, 1 - (y / height) * 2), camera)
      let best: { distance: number; found: Found } | null = null
      for (const { mesh, kind, ids } of picks) {
        const hit = raycaster.intersectObject(mesh, false)[0]
        if (hit?.instanceId !== undefined && (!best || hit.distance < best.distance)) best = { distance: hit.distance, found: { kind, index: ids[hit.instanceId] } }
      }
      return best?.found ?? null
    },
    project(p) {
      const v = new THREE.Vector3(...p).project(camera)
      return v.z > 1 ? null : { x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height }
    },
    dispose() {
      gone = true
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', onVisibility)
      clear()
      for (const g of Object.values(geometries)) g.dispose()
      for (const m of [solid, flat, ripple]) m.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}
