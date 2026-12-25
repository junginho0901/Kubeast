import { describe, expect, it } from 'vitest'
import { node, podMap, reads, svc } from './fixtures.test-util'
import { fitDistance, FOV, towardCamera, VIEWS } from './camera'
import { MAX_LABELS, placeLabels, type Label } from './labels'
import { buildInfraMap } from './model'
import { mix, readPalette, type Rgb } from './palette'
import { findSelected, linesOf, MAX_ENTRY_LINES, MAX_POD_LINES, relatedTo } from './view'

const range = <T,>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i))

const model = buildInfraMap(
  reads({
    pods: podMap([...range(200, () => ({ app: 'web', node: 'n1' })), { app: 'api', node: 'n2' }]),
    nodes: { items: [node('n1'), node('n2')] },
    services: { items: [svc('web', 'web'), svc('api', 'api')] },
    ingresses: { items: [{ name: 'front', namespace: 'shop', hosts: [], backends: ['web'] }] },
  }),
)
const shown = { services: true, entries: true }

describe('a selection', () => {
  it('lights the pods, the node and the Ingress of a Service, and no other Service', () => {
    const related = relatedTo(model, findSelected(model, 'Service/shop/web')!)
    expect(related.pods.size).toBe(200)
    expect([...related.nodes].map((i) => model.nodes[i].name)).toEqual(['n1'])
    expect([...related.entries]).toEqual([0])
    expect(related.services.size).toBe(1)
  })

  it('draws only the Ingress lines with nothing selected', () => {
    expect(linesOf(model, null, shown)).toEqual({ lines: [{ from: { kind: 'entries', index: 0 }, to: { kind: 'services', index: expect.any(Number) } }], podLinesLeft: 0, entryLinesLeft: 0 })
  })

  it('draws the selection pod lines up to the limit and counts the rest', () => {
    const related = relatedTo(model, findSelected(model, 'Service/shop/web')!)
    const { lines, podLinesLeft } = linesOf(model, related, shown)
    expect(lines.filter((l) => l.to.kind === 'pods')).toHaveLength(MAX_POD_LINES)
    expect(podLinesLeft).toBe(200 - MAX_POD_LINES)
  })

  it('counts the Ingress lines past the limit instead of leaving them out quietly', () => {
    const two = buildInfraMap(
      reads({
        services: { items: [svc('a', 'a'), svc('b', 'b')] },
        ingresses: { items: range(MAX_ENTRY_LINES, (i) => ({ name: `i${i}`, namespace: 'shop', hosts: [], backends: ['a', 'b'] })) },
      }),
    )
    const { lines, entryLinesLeft } = linesOf(two, null, shown)
    expect([lines.length, entryLinesLeft]).toEqual([MAX_ENTRY_LINES, MAX_ENTRY_LINES])
  })

  it('selects nothing for what is not on the map', () => {
    expect(findSelected(model, 'Service/other/web')).toBeNull()
    expect(findSelected(model, '')).toBeNull()
  })
})

describe('placeLabels', () => {
  const label = (key: string, x: number, y: number, priority: number): Label => ({ key, text: key, x, y, priority, tone: 'plain' })

  it('keeps the one of higher priority where two would overlap, and drops what leaves the canvas', () => {
    const placed = placeLabels([label('low', 100, 100, 5), label('high', 102, 102, 1), label('out', 2, 100, 0)], { width: 400, height: 300 })
    expect(placed.map((l) => l.key)).toEqual(['high'])
  })

  it('writes no more than the limit', () => {
    const many = range(200, (i) => label(`n${i}`, 40 + (i % 10) * 80, 30 + Math.floor(i / 10) * 30, 1))
    expect(placeLabels(many, { width: 900, height: 900 })).toHaveLength(MAX_LABELS)
  })
})

describe('the camera', () => {
  it.each(Object.entries(VIEWS))('holds every corner in the %s view', (_, [azimuth, polar]) => {
    const half: [number, number, number] = [30, 12, 8]
    const aspect = 1.6
    const distance = fitDistance(half, azimuth, polar, aspect)
    const back = towardCamera(azimuth, polar)
    const right = [Math.cos(azimuth), 0, -Math.sin(azimuth)]
    for (let corner = 0; corner < 8; corner++) {
      const c = [0, 1, 2].map((k) => (corner & (1 << k) ? half[k] : -half[k]))
      const depth = distance - c.reduce((s, v, k) => s + v * back[k], 0)
      const across = Math.abs(c.reduce((s, v, k) => s + v * right[k], 0))
      expect(across).toBeLessThanOrEqual(depth * Math.tan((FOV * Math.PI) / 360) * aspect + 1e-6)
    }
  })
})

describe('the palette', () => {
  const parse = (v: string): Rgb | null => (v.startsWith('#') ? [1, 2, 3] : null)

  it('fails on an empty or unreadable variable instead of drawing black', () => {
    expect(() => readPalette(() => '', parse, false)).toThrow('--color-bg-layer-default')
    expect(() => readPalette((n) => (n === '--color-series-8' ? 'nonsense' : '#fff'), parse, false)).toThrow('--color-series-8')
  })

  it('reads every colour and blends between two', () => {
    expect(readPalette(() => '#fff', parse, true).series[10]).toEqual([1, 2, 3])
    expect(mix([0, 0, 0], [200, 100, 50], 0.5)).toEqual([100, 50, 25])
  })
})
