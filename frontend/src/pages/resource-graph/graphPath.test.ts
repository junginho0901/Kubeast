import { describe, expect, it } from 'vitest'
import type { ResourceGraphEdge, ResourceGraphNode } from '@/services/api'
import { pathTo } from './graphPath'

const n = (kind: string, name: string, extra: Partial<ResourceGraphNode> = {}): ResourceGraphNode => ({ id: `${kind}/shop/${name}`, kind, name, namespace: 'shop', status: 'Running', ...extra })
const owns = (a: ResourceGraphNode, b: ResourceGraphNode): ResourceGraphEdge => ({ source: a.id, target: b.id, type: 'owns' })
const names = (p: ReturnType<typeof pathTo>) => p?.steps.map((s) => `${s.kind} ${s.name}`)

describe('graph path', () => {
  const dep = n('Deployment', 'api')
  const rs = n('ReplicaSet', 'api-7c')
  const pod = n('Pod', 'api-7c-x2k')

  it('runs from the owner down to the object, along owns lines only', () => {
    const sel: ResourceGraphEdge = { source: 'Service/shop/api', target: pod.id, type: 'selects' }
    expect(names(pathTo(pod, [dep, rs, pod], [owns(dep, rs), owns(rs, pod), sel]))).toEqual(['Deployment api', 'ReplicaSet api-7c', 'Pod api-7c-x2k'])
  })

  it('is one step for an object nothing owns, and null for an object the graph does not hold', () => {
    expect(names(pathTo(dep, [dep], []))).toEqual(['Deployment api'])
    expect(pathTo({ kind: 'Pod', name: 'gone', namespace: 'shop' }, [dep], [])).toBeNull()
  })

  it('takes the owner with the smaller id when there are two', () => {
    const a = n('ReplicaSet', 'a'), z = n('ReplicaSet', 'z')
    expect(names(pathTo(pod, [z, a, pod], [owns(z, pod), owns(a, pod)]))).toEqual(['ReplicaSet a', 'Pod api-7c-x2k'])
  })

  it('ends a loop where it comes back, also a long one', () => {
    const ring = Array.from({ length: 100 }, (_, i) => n('Pod', `p${i}`))
    const edges = ring.map((p, i) => owns(ring[(i + 1) % 100], p))
    expect(pathTo(ring[0], ring, edges)?.steps).toHaveLength(100)
  })

  it('ends the path of a pod of a group box with the pod, on the group box', () => {
    const group = n('Pod', 'api-7c', { id: 'group/api-7c', group: true, count: 24, members: ['api-7c-x2k', 'api-7c-y3m'], ownerKind: 'ReplicaSet', ownerName: 'api-7c' })
    const p = pathTo({ kind: 'Pod', name: 'api-7c-x2k', namespace: 'shop' }, [dep, rs, group], [owns(dep, rs), owns(rs, group)])
    expect(names(p)).toEqual(['Deployment api', 'ReplicaSet api-7c', 'Pod api-7c-x2k'])
    expect(p?.steps[2]).toMatchObject({ inGroup: true, id: 'group/api-7c' })
  })

  it('names what the page groups by', () => {
    const onNode = { ...pod, nodeName: 'node-1' }
    expect(pathTo(onNode, [onNode], [], 'node')?.group).toEqual({ by: 'node', value: 'node-1' })
    expect(pathTo(onNode, [onNode], [], 'namespace')?.group).toEqual({ by: 'namespace', value: 'shop' })
    expect(pathTo(onNode, [onNode], [])?.group).toBeUndefined()
  })
})
