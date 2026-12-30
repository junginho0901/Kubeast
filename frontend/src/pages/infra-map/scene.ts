// The only file that calls three: it makes the map's meshes, colours them, moves the camera, picks and disposes.
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { fitView, FOV, towardCamera, VIEWS, type ViewName } from './camera'
import { NARROW } from './labels'
import type { InfraMapLayout, MapBox, Vec3 } from './layout'
import type { InfraMapModel, MapState } from './model'
import { mix, tones, type MapPalette, type Rgb } from './palette'
import type { Found, Kind, Line, Related } from './view'

export interface SceneData {
  model: InfraMapModel
  layout: InfraMapLayout
  palette: MapPalette
  related: Related | null
  lines: Line[]
  shown: { services: boolean; entries: boolean }
  selected?: Found | null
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
// past this many pods their corners are cut once, not twice: a third of the triangles
const MANY_PODS = 600
/** pixels left around the map: the layer names stand at the left of a wide canvas */
const MARGIN = { left: 165, right: 36, top: 36, bottom: 30 }
const NARROW_MARGIN = { left: 10, right: 10, top: 24, bottom: 24 }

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
  scene.add(new THREE.AmbientLight(0xffffff, 2.55))
  const sun = new THREE.DirectionalLight(0xffffff, 0.85)
  sun.position.set(-0.35, 1, 0.75)
  scene.add(sun)

  const geometries = {
    // an error is a circle and a warning a triangle, so that they differ without their colours
    ring: new THREE.RingGeometry(0.64, 0.76, 32).rotateX(-Math.PI / 2),
    halo: new THREE.RingGeometry(1.0, 1.16, 48).rotateX(-Math.PI / 2),
    triangle: new THREE.RingGeometry(0.68, 0.9, 3, 1, Math.PI / 2).rotateX(-Math.PI / 2),
    tube: new THREE.CylinderGeometry(1, 1, 1, 5, 1, true),
  }
  const solid = new THREE.MeshLambertMaterial()
  const flat = new THREE.MeshBasicMaterial()
  const ripple = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })
  // Problems are drawn after the upper plates, which write no depth, so a plate never hides one below it
  const solidTop = new THREE.MeshLambertMaterial({ transparent: true })
  const flatTop = new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide })
  const sheet = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.72, depthWrite: false })
  const edge = new THREE.LineBasicMaterial()
  // the rounded boxes and plates of this map, one geometry for each size
  const sized = new Map<string, THREE.BufferGeometry>()
  const geometry = (key: string, make: () => THREE.BufferGeometry) => {
    let made = sized.get(key)
    if (!made) sized.set(key, (made = make()))
    return made
  }

  // a flat plate with round corners, seen from above
  function slab(w: number, d: number): THREE.BufferGeometry {
    const r = Math.min(0.9, w / 4, d / 4)
    const x = -w / 2
    const y = -d / 2
    const shape = new THREE.Shape()
    shape.moveTo(x + r, y)
    shape.lineTo(-x - r, y)
    shape.quadraticCurveTo(-x, y, -x, y + r)
    shape.lineTo(-x, -y - r)
    shape.quadraticCurveTo(-x, -y, -x - r, -y)
    shape.lineTo(x + r, -y)
    shape.quadraticCurveTo(x, -y, x, -y - r)
    shape.lineTo(x, y + r)
    shape.quadraticCurveTo(x, y, x + r, y)
    return new THREE.ExtrudeGeometry(shape, { depth: 0.12, bevelEnabled: false, curveSegments: 5 }).rotateX(-Math.PI / 2)
  }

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
      if ((child as THREE.InstancedMesh).isInstancedMesh) (child as THREE.InstancedMesh).dispose()
      else (child as THREE.LineSegments).geometry.dispose()
    }
    for (const g of sized.values()) g.dispose()
    sized.clear()
    picks = []
    ripples = null
  }

  function setData(data: SceneData) {
    clear()
    const { model, palette, related, shown } = data
    const refit = !layout || layout.width !== data.layout.width || layout.height !== data.layout.height || layout.depth !== data.layout.depth
    layout = data.layout
    renderer.setClearColor(paint(palette.bg))
    const grey = tones(palette)

    const stateColour = (kind: Kind, state: MapState): Rgb => {
      if (state === 'error') return palette.error
      if (state === 'warn') return palette.warn
      // a node that was not read is paler than one that is Ready
      if (state === 'unknown') return grey.unknown
      return kind === 'nodes' ? grey.node : grey.ok
    }
    const faded = (c: Rgb): Rgb => mix(c, palette.bg, 0.62)
    const lit = (kind: Kind, i: number, c: Rgb): Rgb => (related && !related[kind].has(i) ? faded(c) : c)

    // the circles and triangles; `dim` is one of what a selection does not light
    const problems: Array<{ p: Vec3; r: number; dim: boolean }> = []
    const warnings: Array<{ p: Vec3; r: number; dim: boolean }> = []
    const unknown: number[] = []
    const corner = new THREE.BoxGeometry(1, 1, 1)
    const outline = new THREE.EdgesGeometry(corner)
    const segmentsOfPods = data.layout.pods.length > MANY_PODS ? 1 : 2
    for (const kind of KINDS) {
      if ((kind === 'services' && !shown.services) || (kind === 'entries' && !shown.entries)) continue
      const boxes: Array<MapBox | null> = data.layout[kind]
      // one mesh for each size, and the problems apart from the rest
      const groups = new Map<string, { s: Vec3; problem: boolean; ids: number[] }>()
      boxes.forEach((box, i) => {
        if (!box) return
        const state = model[kind][i].state
        const problem = state === 'error' || state === 'warn'
        const key = `${box.s.join()}:${problem}`
        let group = groups.get(key)
        if (!group) groups.set(key, (group = { s: box.s, problem, ids: [] }))
        group.ids.push(i)
        if (problem) (state === 'error' ? problems : warnings).push({ p: [box.p[0], box.p[1] + box.s[1] / 2 + 0.06, box.p[2]], r: Math.max(box.s[0], 0.8), dim: !!related && !related[kind].has(i) })
        if (state === 'unknown') {
          const at = outline.attributes.position
          for (let v = 0; v < at.count; v++) for (let k = 0; k < 3; k++) unknown.push(box.p[k] + at.getComponent(v, k) * box.s[k] * 0.98)
        }
      })
      for (const [key, { s: size, problem, ids }] of groups) {
        const round = geometry(`${kind}:${key}`, () => new RoundedBoxGeometry(...size, kind === 'pods' ? segmentsOfPods : 2, Math.min(...size) * (kind === 'services' ? 0.2 : 0.3)))
        const mesh = instances(round, problem ? solidTop : solid, ids.length, (n, o) => {
          const i = ids[n]
          o.position.set(...boxes[i]!.p)
          return lit(kind, i, stateColour(kind, model[kind][i].state))
        })
        if (problem) mesh.renderOrder = 2
        picks.push({ mesh, kind, ids })
      }
    }
    corner.dispose()
    outline.dispose()
    if (unknown.length) {
      edge.color.copy(paint(palette.subtle))
      const lines = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(unknown, 3))
      content.add(new THREE.LineSegments(lines, edge))
    }

    // the floor's plates are solid; the upper ones let what is under them show
    const plates = data.layout.plates.filter((p) => (p.kind === 'namespace' ? shown.services : p.kind === 'entries' ? shown.entries : true))
    const bySize = new Map<string, typeof plates>()
    for (const p of plates) {
      const key = `plate:${p.w}:${p.d}:${p.kind === 'namespace' || p.kind === 'entries'}`
      bySize.set(key, [...(bySize.get(key) ?? []), p])
    }
    for (const [key, same] of bySize) {
      const upper = same[0].kind === 'namespace' || same[0].kind === 'entries'
      const mesh = instances(geometry(key, () => slab(same[0].w, same[0].d)), upper ? sheet : solid, same.length, (i, o) => {
        o.position.set(same[i].x, same[i].y - 0.16, same[i].z)
        return grey.plate
      })
      if (upper) mesh.renderOrder = 1
    }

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
      const c = related ? mix(palette.strong, palette.bg, 0.3) : mix(palette.subtle, palette.bg, 0.45)
      const points = curve.getPoints(SEGMENTS)
      for (let k = 0; k < SEGMENTS; k++) segments.push({ a: points[k], b: points[k + 1], c })
    }
    const up = new THREE.Vector3(0, 1, 0)
    const radius = Math.max(0.035, data.layout.width * 0.0007) * (related ? 1.5 : 1)
    instances(geometries.tube, flat, segments.length, (i, o) => {
      const { a, b, c } = segments[i]
      const along = b.clone().sub(a)
      o.position.copy(a).addScaledVector(along, 0.5)
      o.scale.set(radius, along.length(), radius)
      o.quaternion.setFromUnitVectors(up, along.normalize())
      return c
    })

    // nothing stands where its layer is turned off
    const off = (data.selected?.kind === 'services' && !shown.services) || (data.selected?.kind === 'entries' && !shown.entries)
    const chosen = data.selected && !off ? data.layout[data.selected.kind][data.selected.index] : null
    if (chosen) {
      const under = instances(geometries.halo, flat, 1, (_, o) => {
        o.position.set(chosen.p[0], chosen.p[1] - chosen.s[1] / 2 + 0.03, chosen.p[2])
        o.scale.set(Math.max(chosen.s[0], 0.8), 1, Math.max(chosen.s[2], 0.8))
        return palette.strong
      })
      under.renderOrder = 2
    }
    const mark = (at: typeof problems, shape: THREE.BufferGeometry, material: THREE.Material, c: Rgb) => {
      const mesh = instances(shape, material, at.length, (i, o) => {
        o.position.set(...at[i].p)
        o.scale.set(at[i].r, 1, at[i].r)
        return at[i].dim ? faded(c) : c
      })
      mesh.renderOrder = 2
      return mesh
    }
    mark(problems, geometries.ring, flatTop, palette.error)
    mark(warnings, geometries.triangle, flatTop, palette.warn)
    // rings move out only from what is lit
    const moving = problems.filter((p) => !p.dim)
    if (moving.length && !options.still) {
      const mesh = mark(moving, geometries.ring, ripple, palette.error)
      mesh.renderOrder = 3
      ripples = { mesh, at: moving }
    }

    if (refit) fit()
    wake()
  }

  // the corners of the plates and the tops of the boxes: what is drawn, not the box around the whole map
  function fit() {
    if (!layout) return
    const points: Vec3[] = []
    for (const p of layout.plates) for (const sx of [-0.5, 0.5]) for (const sz of [-0.5, 0.5]) points.push([p.x + p.w * sx, p.y, p.z + p.d * sz])
    for (const kind of KINDS) for (const box of layout[kind]) if (box) points.push([box.p[0], box.p[1] + box.s[1] / 2 + 0.3, box.p[2]])
    if (!points.length) points.push([0, 0, 0])
    const found = fitView(points, azimuth, polar, width, height, width < NARROW ? NARROW_MARGIN : MARGIN)
    target.set(...found.target)
    distance = found.distance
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
      for (const m of [solid, flat, ripple, solidTop, flatTop, sheet, edge]) m.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}
