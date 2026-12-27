import { describe, expect, it } from 'vitest'
import { node, podMap, reads, svc, type PodSpec } from './fixtures.test-util'
import { layoutInfraMap, type MapBox, type MapPlate } from './layout'
import { buildInfraMap, type InfraMapReads } from './model'

const range = <T,>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i))

function overlapping(boxes: MapBox[]): [number, number] | null {
  for (let a = 0; a < boxes.length; a++) {
    for (let b = a + 1; b < boxes.length; b++) {
      if ([0, 1, 2].every((k) => Math.abs(boxes[a].p[k] - boxes[b].p[k]) < (boxes[a].s[k] + boxes[b].s[k]) / 2 - 1e-6)) return [a, b]
    }
  }
  return null
}

function platesOverlapping(plates: MapPlate[]): boolean {
  return plates.some((a, i) =>
    plates.slice(i + 1).some((b) => a.y === b.y && Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 1e-6 && Math.abs(a.z - b.z) < (a.d + b.d) / 2 - 1e-6),
  )
}

/** Every object read is drawn, once, with real numbers, and no two of a layer share space. */
function drawn(input: InfraMapReads) {
  const model = buildInfraMap(input)
  const layout = layoutInfraMap(model)
  for (const k of ['nodes', 'pods', 'services', 'entries'] as const) {
    const boxes = (layout[k] as Array<MapBox | null>).filter((b): b is MapBox => !!b)
    expect(boxes).toHaveLength(model[k].length - (k === 'pods' ? layout.unscheduledHidden : 0))
    expect(layout[k]).toHaveLength(model[k].length)
    expect(overlapping(boxes)).toBeNull()
  }
  expect(model.pods).toHaveLength(input.pods.pods.length)
  const numbers = [
    ...[...layout.nodes, ...layout.pods.filter((b): b is MapBox => !!b), ...layout.services, ...layout.entries].flatMap((b) => [...b.p, ...b.s]),
    ...layout.plates.flatMap((p) => [p.x, p.y, p.z, p.w, p.d]),
    layout.width,
    layout.depth,
    layout.height,
  ]
  expect(numbers.every(Number.isFinite)).toBe(true)
  expect(platesOverlapping(layout.plates)).toBe(false)
  return { model, layout }
}

function cluster(o: { namespaces?: number; ingresses?: number; zones?: number; nodes?: number; pods?: number; services?: number }): InfraMapReads {
  const { namespaces = 5, ingresses = 3, zones = 3, nodes = 12, pods = 160, services = 4 } = o
  const ns = (i: number) => `ns-${i % Math.max(1, namespaces)}`
  const nodeRows = range(nodes, (i) => node(`n${i}`, zones ? `z${i % zones}` : ''))
  const specs: PodSpec[] = range(pods, (i) => ({ ns: ns(i), node: `n${i % nodes}`, app: `a${i % services}`, health: i % 17 === 0 ? 2 : i % 11 === 0 ? 1 : 0 }))
  const svcs = range(namespaces * services, (i) => svc(`s${Math.floor(i / namespaces)}`, `a${Math.floor(i / namespaces)}`, ns(i)))
  return reads({
    pods: podMap(specs),
    nodes: { items: nodeRows },
    services: { items: svcs },
    ingresses: { items: range(ingresses, (i) => ({ name: `i${i}`, namespace: ns(i), hosts: [], backends: [`s${i % services}`] })) },
  })
}

describe('layoutInfraMap', () => {
  it.each([1, 5, 60])('wraps %i namespaces inside the width of the nodes', (namespaces) => {
    const { layout } = drawn(cluster({ namespaces }))
    const zones = layout.plates.filter((p) => p.kind === 'namespace')
    expect(zones).toHaveLength(namespaces)
    for (const z of zones) expect(Math.abs(z.x) + z.w / 2).toBeLessThanOrEqual(layout.width / 2 + 1e-6)
    if (namespaces === 60) expect(new Set(zones.map((z) => z.z)).size).toBeGreaterThan(1)
  })

  it.each([0, 1, 300])('draws %i Ingresses, in lines inside the width', (ingresses) => {
    const { layout } = drawn(cluster({ ingresses }))
    expect(layout.plates.filter((p) => p.kind === 'entries')).toHaveLength(ingresses ? 1 : 0)
    for (const e of layout.entries) expect(Math.abs(e.p[0]) + e.s[0] / 2).toBeLessThanOrEqual(layout.width / 2 + 1e-6)
  })

  it.each([0, 1, 6])('groups the nodes of %i zones', (zones) => {
    const { layout } = drawn(cluster({ zones }))
    expect(layout.plates.filter((p) => p.kind === 'zone').map((p) => p.name)).toEqual(zones ? range(zones, (i) => `z${i}`) : [''])
  })

  it('stacks 250 pods of one node several to a layer, the same on every node', () => {
    const specs = range(250, () => ({ node: 'n0' })).concat(range(3, () => ({ node: 'n1' })))
    const { layout } = drawn(reads({ pods: podMap(specs), nodes: { items: [node('n0'), node('n1')] } }))
    expect(layout.per).toBe(5)
    expect(new Set(layout.pods.map((p) => p!.s[0])).size).toBe(1)
  })

  it.each([1, 40, 250])('puts a problem above every ok pod of its tower, wider, with up to %i ok pods', (count) => {
    const specs: PodSpec[] = [{ health: 2 }, { health: 1 }, ...range(count, () => ({ health: 0 as const }))]
    const { layout } = drawn(reads({ pods: podMap(specs), nodes: { items: [node('n1')] } }))
    const [error, warn, ...ok] = layout.pods as MapBox[]
    expect(warn.p[1]).toBeGreaterThan(Math.max(...ok.map((p) => p.p[1])))
    expect(error.p[1]).toBeGreaterThan(warn.p[1])
    expect(error.s[0]).toBeGreaterThan(ok[0].s[0])
  })

  it('keeps unscheduled pods on their own plate, no higher than fourteen layers over short nodes', () => {
    const specs: PodSpec[] = [...range(20, () => ({ node: 'n1' })), ...range(900, (i) => ({ node: '', health: (i % 3 === 0 ? 1 : 0) as 0 | 1 }))]
    const { layout } = drawn(reads({ pods: podMap(specs), nodes: { items: [node('n1')] } }))
    const plate = layout.plates.find((p) => p.kind === 'unscheduled')!
    for (const p of layout.pods.slice(20).filter((b): b is MapBox => !!b)) {
      expect(p.p[1]).toBeLessThanOrEqual(0.5 + 13 * 0.6 + 0.25 + 1e-6)
      expect(Math.abs(p.p[0] - plate.x) + p.s[0] / 2).toBeLessThanOrEqual(plate.w / 2 + 1e-6)
      expect(Math.abs(p.p[2] - plate.z) + p.s[2] / 2).toBeLessThanOrEqual(plate.d / 2 + 1e-6)
    }
  })

  it('counts the unscheduled pods past three columns, leaving out the least severe', () => {
    const specs: PodSpec[] = range(3000, (i) => ({ node: '', health: (i % 300 === 299 ? 2 : 0) as 0 | 2 }))
    const { layout } = drawn(reads({ pods: podMap(specs) }))
    const plate = layout.plates.find((p) => p.kind === 'unscheduled')!
    expect(plate.w).toBeLessThanOrEqual(3 * 5.2 + 1.2 + 1e-6)
    expect(layout.unscheduledHidden).toBeGreaterThan(2000)
    expect(layout.pods.filter((b) => !b).length).toBe(layout.unscheduledHidden)
    expect(specs.flatMap((s, i) => (s.health === 2 && !layout.pods[i] ? [i] : []))).toEqual([])
  })

  // nodes, pods on each, not scheduled
  it.each([[1, 20, 900], [3, 10, 500], [3, 4, 1000], [1, 10, 2000], [10, 30, 1000]])('keeps the plate narrow with %i nodes of %i pods and %i waiting', (nodes, each, waiting) => {
    const specs: PodSpec[] = [...range(nodes * each, (i) => ({ node: `n${i % nodes}` })), ...range(waiting, () => ({ node: '' }))]
    const { layout } = drawn(reads({ pods: podMap(specs), nodes: { items: range(nodes, (i) => node(`n${i}`, `z${i % 2}`)) } }))
    expect(layout.plates.find((p) => p.kind === 'unscheduled')!.w).toBeLessThanOrEqual(3 * 5.2 + 1.2 + 1e-6)
    // short node towers do not make short waiting ones: at least 3 columns of 14 layers
    expect(waiting - layout.unscheduledHidden).toBeGreaterThanOrEqual(Math.min(waiting, 3 * 14))
    const drawnAt = layout.pods.slice(nodes * each).filter((b): b is MapBox => !!b)
    expect(new Set(drawnAt.map((b) => b.p[1])).size).toBeGreaterThanOrEqual(10)
  })

  it('draws unscheduled pods with no node at all', () => {
    const { layout } = drawn(reads({ pods: podMap(range(30, () => ({ node: '' }))) }))
    expect(layout.plates.map((p) => p.kind)).toEqual(['unscheduled'])
  })

  it('draws no Service, no pod and nothing at all', () => {
    drawn(reads({ pods: podMap([{}]), nodes: { items: [node('n1')] } }))
    drawn(reads({ services: { items: [svc('a', 'a')] } }))
    const { layout } = drawn(reads())
    expect(layout.plates).toEqual([])
  })

  it('stands the layers over one another at the pod limit', () => {
    const { layout } = drawn(cluster({ nodes: 60, pods: 3000, namespaces: 12, services: 10, ingresses: 40 }))
    const top = Math.max(...layout.pods.map((p) => p!.p[1]))
    const serviceY = Math.min(...layout.services.map((s) => s.p[1]))
    expect(serviceY).toBeGreaterThan(top)
    expect(Math.min(...layout.entries.map((e) => e.p[1]))).toBeGreaterThan(serviceY)
  })
})
