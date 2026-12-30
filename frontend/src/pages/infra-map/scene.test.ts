import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { node, podMap, reads, svc } from './fixtures.test-util'
import { layoutInfraMap } from './layout'
import { buildInfraMap } from './model'
import type { MapPalette } from './palette'
import { createScene, type SceneData } from './scene'
import { linesOf } from './view'

const drawn: { scene: THREE.Scene | null; renders: number; lost: number } = { scene: null, renders: 0, lost: 0 }

// three without a GPU: the renderer only remembers what it was given
vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio() {}
    setSize() {}
    setClearColor() {}
    dispose() {}
    forceContextLoss() {
      drawn.lost++
    }
    render(scene: THREE.Scene) {
      drawn.scene = scene
      drawn.renders++
    }
  },
}))

const frames: FrameRequestCallback[] = []
const step = () => frames.splice(0).forEach((f) => f(0))

beforeEach(() => {
  drawn.renders = drawn.lost = 0
  vi.stubGlobal('window', { devicePixelRatio: 1 })
  vi.stubGlobal('document', { hidden: true, addEventListener: () => {}, removeEventListener: () => {} })
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f))
  vi.stubGlobal('cancelAnimationFrame', () => {})
})
afterEach(() => vi.unstubAllGlobals())

const palette: MapPalette = {
  dark: false,
  bg: [255, 255, 255],
  subtle: [120, 120, 120],
  strong: [10, 10, 10],
  error: [250, 0, 0],
  warn: [250, 150, 0],
}

function map(nodesRead: boolean): SceneData {
  const model = buildInfraMap(
    reads({
      pods: podMap([{ app: 'web', health: 2 }, { app: 'api', health: 1 }]),
      nodes: nodesRead ? { items: [node('n1')] } : { failed: 'forbidden' },
      services: { items: [svc('web', 'web'), svc('api', 'api')] },
      ingresses: { items: [{ name: 'front', namespace: 'shop', hosts: [], backends: ['web'] }] },
    }),
  )
  const shown = { services: true, entries: true }
  return { model, layout: layoutInfraMap(model), palette, related: null, lines: linesOf(model, null, shown).lines, shown }
}

function open(data: SceneData) {
  const scene = createScene({} as HTMLCanvasElement, { strict: false, still: true, onFrame: () => {} })!
  scene.setSize(1200, 800)
  scene.setData(data)
  scene.view('top')
  step()
  return scene
}

const meshes = () => {
  const out: THREE.InstancedMesh[] = []
  drawn.scene!.traverse((o) => {
    if ((o as THREE.InstancedMesh).isInstancedMesh) out.push(o as THREE.InstancedMesh)
  })
  return out
}
const rings = (segments: number) =>
  meshes().filter((m) => (m.geometry as THREE.RingGeometry).parameters && (m.geometry as THREE.RingGeometry).parameters.thetaSegments === segments).reduce((n, m) => n + m.count, 0)

describe('the scene', () => {
  it('picks the object under a point, and nothing beside the map', () => {
    const data = map(true)
    const scene = open(data)
    expect(drawn.renders).toBeGreaterThan(0)
    for (const kind of ['pods', 'services', 'entries'] as const) {
      const box = data.layout[kind][0]!
      const at = scene.project([box.p[0], box.p[1] + box.s[1] / 2, box.p[2]])!
      // the topmost thing over that point, seen from above
      const found = scene.pick(at.x, at.y)!
      expect(data.layout[found.kind][found.index]!.p[0]).toBeCloseTo(box.p[0], 0)
      if (kind === 'entries') expect(found).toEqual({ kind: 'entries', index: 0 })
    }
    expect(scene.pick(1, 1)).toBeNull()
    scene.dispose()
    expect(drawn.lost).toBe(1)
  })

  it('rings every error with a circle and every warning with a triangle, an Ingress too', () => {
    const data = map(true)
    open(data)
    const count = (state: string) => (['nodes', 'pods', 'services', 'entries'] as const).reduce((n, k) => n + data.model[k].filter((o) => o.state === state).length, 0)
    expect(data.model.entries[0].state).toBe('error')
    expect(rings(32)).toBe(count('error'))
    expect(rings(3)).toBe(count('warn'))
    expect(count('warn')).toBeGreaterThan(0)
  })

  it('paints a node that was not read otherwise than a Ready one', () => {
    const colourOfNode = (data: SceneData) => {
      open(data)
      const box = data.layout.nodes[0]
      for (const mesh of meshes()) {
        const m = new THREE.Matrix4()
        const c = new THREE.Color()
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, m)
          const p = new THREE.Vector3().setFromMatrixPosition(m)
          if (p.distanceTo(new THREE.Vector3(...box.p)) < 1e-6) {
            mesh.getColorAt(i, c)
            return c.getHex()
          }
        }
      }
      return null
    }
    const read = colourOfNode(map(true))
    const unread = colourOfNode(map(false))
    expect(read).not.toBeNull()
    expect(unread).not.toBe(read)
  })
  it('draws a problem after the upper plates, which write no depth, so none hides it', () => {
    open(map(true))
    const plates = meshes().filter((m) => !(m.material as THREE.Material).depthWrite && (m.material as THREE.Material).transparent && m.renderOrder === 1)
    expect(plates.length).toBeGreaterThan(0)
    const problems = meshes().filter((m) => m.renderOrder > 1)
    expect(problems.length).toBeGreaterThan(0)
    for (const m of problems) expect((m.material as THREE.Material).transparent).toBe(true)
  })

  it('greys the healthy of every namespace alike', () => {
    const model = buildInfraMap(reads({ pods: podMap([{ ns: 'a' }, { ns: 'b' }, { ns: 'c' }]) }))
    const data: SceneData = { ...map(true), model, layout: layoutInfraMap(model), lines: [] }
    open(data)
    const seen = new Set<number>()
    const m = new THREE.Matrix4()
    const c = new THREE.Color()
    for (const mesh of meshes()) {
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, m)
        const p = new THREE.Vector3().setFromMatrixPosition(m)
        if (data.layout.pods.some((b) => p.distanceTo(new THREE.Vector3(...b!.p)) < 1e-6)) {
          mesh.getColorAt(i, c)
          seen.add(c.getHex())
        }
      }
    }
    expect(seen.size).toBe(1)
  })
})
