import { describe, expect, it } from 'vitest'
import { node, podMap, reads } from './fixtures.test-util'
import { labelsOf, MAX_PROBLEM_NAMES, placeLabels, type Label, type Rect } from './labels'
import { layoutInfraMap } from './layout'
import { buildInfraMap } from './model'

const names = { entries: 'e', services: 's', nodes: 'n', unscheduled: 'u', noZone: 'z', nodeNotRead: 'status not read' }

const texts = (...args: Parameters<typeof labelsOf>) => labelsOf(...args).labels.map((l) => l.text)
const at = () => ({ x: 1, y: 1 })

describe('labelsOf', () => {
  const model = buildInfraMap(reads({ pods: podMap([{ health: 2 }, { health: 1 }, { node: 'n2' }]), nodes: { failed: 'forbidden' } }))
  const data = { model, layout: layoutInfraMap(model), shown: { services: true, entries: true } }

  it('writes a state as a mark before the name of a problem', () => {
    expect(texts(at, data, names, null, null)).toEqual(expect.arrayContaining(['✕ pod-0000', '▲ pod-0001']))
  })

  // a healthy or unread object is named only under the pointer or selected, with its neighbours
  it('names a healthy object only under the pointer or selected, and says a node was not read', () => {
    expect(texts(at, data, names, null, null).join(' ')).not.toContain('n2')
    const n2 = { kind: 'nodes' as const, index: model.nodes.findIndex((n) => n.name === 'n2') }
    expect(texts(at, data, names, null, n2)).toContain('n2 (status not read)')
    expect(texts(at, data, names, n2, null)).toContain('n2 (status not read)')
    const read = buildInfraMap(reads({ nodes: { items: [node('n3')] } }))
    expect(texts(at, { ...data, model: read, layout: layoutInfraMap(read) }, names, null, { kind: 'nodes', index: 0 })).toContain('n3')
  })

  it('writes only the mark of a problem on a narrow canvas', () => {
    const narrow = texts(at, data, names, null, null, { narrow: true })
    expect(narrow).toEqual(expect.arrayContaining(['✕', '▲']))
    expect(narrow.join(' ')).not.toContain('pod-0000')
  })

  it('says which boxes a name may not lie on: those of the problems', () => {
    const { hard, soft } = labelsOf(at, data, names, null, null)
    expect([hard.length, soft.length]).toEqual([2, expect.any(Number)])
    expect(soft.length).toBeGreaterThan(hard.length)
  })
})

describe('placeLabels around boxes', () => {
  const box = (l: number, t: number, r: number, b: number): Rect => ({ l, t, r, b })
  const hit = (a: Rect, b: Rect) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t
  const tag = (key: string, own: Rect): Label => ({ key, text: key, x: (own.l + own.r) / 2, y: own.t, priority: 2, tone: 'error', own })
  const placedBox = (l: { left: number; top: number; width: number; height: number }) => box(l.left, l.top, l.left + l.width, l.top + l.height)

  it('never lays a name on another problem box, whether it has to go beside or far off', () => {
    const own = box(190, 190, 210, 210)
    // the other problem stands right above, where the name would go first
    const other = box(150, 150, 250, 189)
    const [placed] = placeLabels([tag('mine', own)], { width: 400, height: 400 }, { hard: [own, other], soft: [own, other] })
    expect(hit(placedBox(placed), other)).toBe(false)
    expect(hit(placedBox(placed), own)).toBe(false)
    expect(placed.lead).not.toBeNull()
  })

  it('leaves a name out rather than cover a problem when there is no room', () => {
    const own = box(40, 40, 60, 60)
    const wall = [box(0, 0, 100, 39), box(0, 61, 100, 100), box(0, 0, 39, 100), box(61, 0, 100, 100)]
    expect(placeLabels([tag('mine', own)], { width: 100, height: 100 }, { hard: [own, ...wall], soft: [] })).toEqual([])
  })

  // thousands of pods give hundreds of problems: the map names the worst, the list beside it has them all
  it('names no more problems than the map can carry, errors first, and still writes the other names', () => {
    const many: Label[] = Array.from({ length: 80 }, (_, i) => ({ key: `p${i}`, text: `p${i}`, x: 40 + (i % 10) * 80, y: 30 + Math.floor(i / 10) * 40, priority: i < 40 ? 2.1 : 2, tone: i < 40 ? 'warn' : 'error' }))
    const plain: Label = { key: 'plate', text: 'plate', x: 450, y: 600, priority: 3, tone: 'plate' }
    const placed = placeLabels([...many, plain], { width: 900, height: 700 })
    expect(placed.filter((l) => l.tone === 'error')).toHaveLength(MAX_PROBLEM_NAMES)
    expect(placed.filter((l) => l.tone === 'warn')).toHaveLength(0)
    expect(placed.map((l) => l.key)).toContain('plate')
  })
})
