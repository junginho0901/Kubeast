import { describe, expect, it } from 'vitest'
import { node, podMap, reads, svc } from './fixtures.test-util'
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

describe('placeLabels and the lines to the names', () => {
  const box = (l: number, t: number, r: number, b: number): Rect => ({ l, t, r, b })
  const tag = (key: string, own: Rect, over: Partial<Label> = {}): Label => ({ key, text: key, x: (own.l + own.r) / 2, y: own.t, priority: 2, tone: 'error', own, ...over })
  type Out = ReturnType<typeof placeLabels>
  const length = ([x1, y1, x2, y2]: NonNullable<Out[number]['lead']>) => Math.hypot(x2 - x1, y2 - y1)
  const through = (lead: NonNullable<Out[number]['lead']>, r: Rect) => {
    for (let i = 1; i < 100; i++) {
      const x = lead[0] + ((lead[2] - lead[0]) * i) / 100
      const y = lead[1] + ((lead[3] - lead[1]) * i) / 100
      if (x > r.l && x < r.r && y > r.t && y < r.b) return true
    }
    return false
  }
  const turn = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => Math.sign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax))
  const cross = (a: number[], b: number[]) =>
    turn(a[0], a[1], a[2], a[3], b[0], b[1]) * turn(a[0], a[1], a[2], a[3], b[2], b[3]) < 0 && turn(b[0], b[1], b[2], b[3], a[0], a[1]) * turn(b[0], b[1], b[2], b[3], a[2], a[3]) < 0
  const clean = (placed: Out) => {
    for (const a of placed) {
      if (!a.lead) continue
      for (const b of placed) {
        if (a === b) continue
        expect(through(a.lead, box(b.left, b.top, b.left + b.width, b.top + b.height)), `${a.key} line through ${b.key}`).toBe(false)
        if (b.lead) expect(cross(a.lead, b.lead), `${a.key} and ${b.key} lines cross`).toBe(false)
      }
    }
  }
  // a tight cluster of problem boxes, as stacks of failing pods are
  const cluster = (n: number) => Array.from({ length: n }, (_, i) => box(380 + (i % 8) * 14, 280 + Math.floor(i / 8) * 14, 392 + (i % 8) * 14, 292 + Math.floor(i / 8) * 14))

  it('with many problems keeps every line short, and none through a name or another line', () => {
    const own = cluster(40)
    const placed = placeLabels(own.map((o, i) => tag(`svc-${i}`, o)), { width: 800, height: 600 }, { hard: own, soft: own })
    expect(placed.length).toBeGreaterThan(0)
    expect(placed.length).toBeLessThanOrEqual(MAX_PROBLEM_NAMES)
    expect(MAX_PROBLEM_NAMES).toBe(12)
    for (const l of placed) if (l.lead) expect(length(l.lead)).toBeLessThanOrEqual(3 * l.height)
    clean(placed)
  })

  it('lets a line be longer where the problems are few, so that each one is named', () => {
    const own = box(290, 290, 310, 310)
    const wall = box(180, 180, 420, 420)
    const [placed] = placeLabels([tag('mine', own)], { width: 600, height: 600 }, { hard: [own, wall], soft: [] })
    expect(length(placed.lead!)).toBeGreaterThan(3 * placed.height)
    const many = Array.from({ length: 13 }, (_, i) => tag(`far-${i}`, box(1000, 1000, 1001, 1001), { priority: 9 }))
    expect(placeLabels([tag('mine', own), ...many], { width: 600, height: 600 }, { hard: [own, wall], soft: [] }).map((l) => l.key)).not.toContain('mine')
  })

  it('always writes the name of what is selected or under the pointer', () => {
    const own = box(40, 40, 60, 60)
    const wall = [box(0, 0, 100, 39), box(0, 61, 100, 100), box(0, 0, 39, 100), box(61, 0, 100, 100)]
    const hard = { hard: [own, ...wall], soft: [] }
    expect(placeLabels([tag('mine', own, { tone: 'selected' })], { width: 100, height: 100 }, hard).map((l) => l.key)).toEqual(['mine'])
    expect(placeLabels([tag('mine', own, { tone: 'plain', hovered: true })], { width: 100, height: 100 }, hard).map((l) => l.key)).toEqual(['mine'])
  })

  const quad = (l: number, t: number, r: number, b: number): Array<[number, number]> => [[l, t], [r, t], [r, b], [l, b]]
  const plate = (spots: Array<[number, number]>): Label => ({ key: 'p', text: 'kube-system', x: 0, y: 0, priority: 3, tone: 'plate', spots, within: quad(100, 100, 300, 200), keepOff: [quad(0, 100, 90, 200)] })

  it('keeps the name of a plate on its own plate, off the others and off every box', () => {
    const canvas = { width: 600, height: 400 }
    // the first place is left of its own plate on another one, the second far from both
    const [placed] = placeLabels([plate([[20, 150], [400, 150], [150, 150]])], canvas)
    expect([placed.left, placed.top]).toEqual([150, 150])
    expect(placeLabels([plate([[150, 150]])], canvas, { hard: [], soft: [box(100, 100, 300, 200)] })).toEqual([])
    // just under the front edge is still its own
    expect(placeLabels([plate([[150, 202]])], canvas)).toHaveLength(1)
    // and just over the back one
    expect(placeLabels([plate([[150, 83]])], canvas)).toHaveLength(1)
    // the corners of a box's outline are empty: the name may take 4px of them
    expect(placeLabels([plate([[150, 150]])], canvas, { hard: [], soft: [box(120, 100, 154, 200)] })).toHaveLength(1)
    expect(placeLabels([plate([[150, 150]])], canvas, { hard: [], soft: [box(120, 100, 156, 200)] })).toEqual([])
  })

  it('gives each plate its own outline and those of the others on its floor', () => {
    const model = buildInfraMap(reads({ pods: podMap([{ ns: 'a' }, { ns: 'b', node: 'n2' }]), services: { items: [svc('x', null, 'a'), svc('y', null, 'b')] }, nodes: { items: [node('n1'), node('n2')] } }))
    const data = { model, layout: layoutInfraMap(model), shown: { services: true, entries: true } }
    const plates = labelsOf((p) => ({ x: p[0] * 10, y: p[2] * 10 }), data, names, null, null).labels.filter((l) => l.tone === 'plate')
    expect(plates.length).toBeGreaterThan(0)
    for (const p of plates) expect(p.within).toHaveLength(4)
    const namespaces = plates.filter((p) => p.key.startsWith('plate:namespace:'))
    expect(namespaces.map((p) => p.keepOff?.length)).toEqual([1, 1])
  })

  it('keeps the name of a plate off another one even where its middle is on its own', () => {
    // the middle of the name is on its plate, its left end on the plate beside it
    expect(placeLabels([plate([[88, 150]])], { width: 600, height: 400 })).toEqual([])
  })

  // pods of one health behind the Service `web`, the Service `empty` with no pod, and an Ingress in front of each
  const problemsOf = (pods: number, health: 1 | 2) => {
    const model = buildInfraMap(
      reads({
        pods: podMap(Array.from({ length: pods }, () => ({ app: 'web', health }))),
        services: { items: [svc('web', 'web'), svc('empty', 'gone')] },
        ingresses: { items: [{ name: 'front', namespace: 'shop', hosts: [], backends: ['web'] }, { name: 'away', namespace: 'shop', hosts: [], backends: ['empty'] }] },
      }),
    )
    const data = { model, layout: layoutInfraMap(model), shown: { services: true, entries: true } }
    return labelsOf(at, data, names, null, null).labels.filter((l) => l.tone === 'error' || l.tone === 'warn')
  }
  const priorities = (labels: Label[]) => Object.fromEntries(labels.map((l) => [l.text, l.priority]))
  // each with a box of its own, far from the others, so that only the order decides which are written
  const written = (labels: Label[]) =>
    placeLabels(
      labels.map((l, i) => {
        const x = 100 + (i % 6) * 200
        const y = 100 + Math.floor(i / 6) * 80
        return { ...l, x, y, own: { l: x - 10, t: y, r: x + 10, b: y + 20 } }
      }),
      { width: 1400, height: 1000 },
    ).map((l) => l.text)

  it('puts the name of a failing Ingress and Service before that of a failing pod', () => {
    const labels = problemsOf(40, 2)
    const of = priorities(labels)
    expect(of['✕ front']).toBeLessThan(of['✕ pod-0000'])
    expect(of['✕ web']).toBeLessThan(of['✕ pod-0000'])
    expect(written(labels)).toEqual(expect.arrayContaining(['✕ front', '✕ web']))
  })

  it('does the same among warnings', () => {
    const labels = problemsOf(40, 1)
    expect([priorities(labels)['▲ empty'], priorities(labels)['▲ away']].every((p) => p !== undefined)).toBe(true)
    expect(written(labels)).toEqual(expect.arrayContaining(['▲ empty', '▲ away']))
  })

  it('never puts a warning before an error', () => {
    const of = priorities(problemsOf(40, 2))
    expect(of['✕ pod-0000']).toBeLessThan(of['▲ empty'])
  })

  it('does not rank by kind where there are no more problems than names', () => {
    for (const [health, mark] of [[1, '▲'], [2, '✕']] as const) {
      const labels = problemsOf(2, health)
      expect(labels.length).toBeLessThanOrEqual(MAX_PROBLEM_NAMES)
      expect(new Set(labels.filter((l) => l.text.startsWith(mark)).map((l) => l.priority)).size).toBe(1)
    }
  })
})
