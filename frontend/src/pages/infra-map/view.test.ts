import { describe, expect, it } from 'vitest'
import { node, podMap, reads, svc } from './fixtures.test-util'
import { fitView, FOV, towardCamera, VIEWS } from './camera'
import { MAX_LABELS, placeLabels, type Label } from './labels'
import { buildInfraMap } from './model'
import { mix, readPalette, tones, type Rgb } from './palette'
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
    // the one of lower priority may go to another side of its point, never over the first
    expect(placed[0].key).toBe('high')
    expect(placed.map((l) => l.key)).not.toContain('out')
  })

  it('writes no more than the limit', () => {
    const many = range(200, (i) => label(`n${i}`, 40 + (i % 10) * 80, 30 + Math.floor(i / 10) * 30, 1))
    expect(placeLabels(many, { width: 900, height: 900 })).toHaveLength(MAX_LABELS)
  })
})

describe('the camera', () => {
  const margin = { left: 170, right: 40, top: 34, bottom: 30 }
  const half = [30, 12, 8]
  const points = Array.from({ length: 8 }, (_, corner) => [0, 1, 2].map((k) => (corner & (1 << k) ? half[k] : -half[k])) as [number, number, number])

  // where the canvas puts each point, in pixels
  const on = (view: ReturnType<typeof fitView>, azimuth: number, polar: number, width: number, height: number) => {
    const back = towardCamera(azimuth, polar)
    const right = [Math.cos(azimuth), 0, -Math.sin(azimuth)]
    const up = [back[1] * right[2] - back[2] * right[1], back[2] * right[0] - back[0] * right[2], back[0] * right[1] - back[1] * right[0]]
    const dot = (a: number[], b: number[]) => a.reduce((s, v, k) => s + v * b[k], 0)
    const tan = Math.tan((FOV * Math.PI) / 360)
    return points.map((p) => {
      const from = p.map((v, k) => v - view.target[k])
      const depth = view.distance - dot(from, back)
      return { x: (dot(from, right) / (depth * tan * (width / height)) + 1) * (width / 2), y: (1 - dot(from, up) / (depth * tan)) * (height / 2) }
    })
  }

  it.each(Object.entries(VIEWS))('fills the canvas inside its margins in the %s view', (_, [azimuth, polar]) => {
    for (const [width, height] of [[900, 600], [500, 900]]) {
      const at = on(fitView(points, azimuth, polar, width, height, margin), azimuth, polar, width, height)
      const [x0, x1, y0, y1] = [Math.min(...at.map((p) => p.x)), Math.max(...at.map((p) => p.x)), Math.min(...at.map((p) => p.y)), Math.max(...at.map((p) => p.y))]
      expect(x0).toBeGreaterThanOrEqual(margin.left - 0.5)
      expect(x1).toBeLessThanOrEqual(width - margin.right + 0.5)
      expect(y0).toBeGreaterThanOrEqual(margin.top - 0.5)
      expect(y1).toBeLessThanOrEqual(height - margin.bottom + 0.5)
      // one pair of sides is reached: the map is as large as it can be
      expect(Math.max((x1 - x0) / (width - margin.left - margin.right), (y1 - y0) / (height - margin.top - margin.bottom))).toBeGreaterThan(0.99)
    }
  })
})

describe('the palette', () => {
  const parse = (v: string): Rgb | null => (v.startsWith('#') ? [1, 2, 3] : null)

  it('fails on an empty or unreadable variable instead of drawing black', () => {
    expect(() => readPalette(() => '', parse, false)).toThrow('--color-bg-layer-default')
    expect(() => readPalette((n) => (n === '--color-mark-warning' ? 'nonsense' : '#fff'), parse, false)).toThrow('--color-mark-warning')
  })

  it('reads every colour and blends between two', () => {
    expect(readPalette(() => '#fff', parse, true).warn).toEqual([1, 2, 3])
    expect(mix([0, 0, 0], [200, 100, 50], 0.5)).toEqual([100, 50, 25])
  })

  it('greys what is healthy, its node and an unknown apart from each other', () => {
    for (const dark of [false, true]) {
      const t = tones({ ...readPalette(() => '#fff', parse, dark), bg: dark ? [0, 0, 0] : [255, 255, 255], subtle: [128, 128, 128] })
      expect(new Set([t.ok, t.node, t.plate, t.unknown].map(String)).size).toBe(4)
    }
  })
})
