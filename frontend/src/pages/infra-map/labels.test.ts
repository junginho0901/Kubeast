import { describe, expect, it } from 'vitest'
import { node, podMap, reads } from './fixtures.test-util'
import { labelsOf } from './labels'
import { layoutInfraMap } from './layout'
import { buildInfraMap } from './model'

const names = { entries: 'e', services: 's', nodes: 'n', unscheduled: 'u', noZone: 'z', nodeNotRead: 'status not read' }

describe('labelsOf', () => {
  it('writes a state as a mark before the name, and that a node was not read', () => {
    const model = buildInfraMap(reads({ pods: podMap([{ health: 2 }, { health: 1 }, { node: 'n2' }]), nodes: { failed: 'forbidden' } }))
    const texts = labelsOf(() => ({ x: 1, y: 1 }), { model, layout: layoutInfraMap(model), shown: { services: true, entries: true } }, names, null, null).map((l) => l.text)
    expect(texts).toContain('✕ pod-0000')
    expect(texts).toContain('▲ pod-0001')
    expect(texts).toContain('n2 (status not read)')
    const read = buildInfraMap(reads({ nodes: { items: [node('n3')] } }))
    expect(labelsOf(() => ({ x: 1, y: 1 }), { model: read, layout: layoutInfraMap(read), shown: { services: true, entries: true } }, names, null, null).map((l) => l.text)).toContain('n3')
  })
})
