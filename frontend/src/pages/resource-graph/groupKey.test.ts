import { describe, expect, it } from 'vitest'
import type { Node } from '@xyflow/react'
import type { ResourceGraphNode } from '@/services/api'
import { boxesKey } from './groupKey'

const pod = (nodeName: string | undefined, ns = 'shop'): ResourceGraphNode =>
  ({ id: 'pod-web-0', kind: 'Pod', name: 'web-0', namespace: ns, nodeName } as unknown as ResourceGraphNode)
const boxes: Node[] = [{ id: 'pod-web-0', position: { x: 0, y: 0 }, data: {} }]

// A pod keeps its name and its lines while it waits for a node and after one takes it: the laid-out boxes must not be
// reused, or the pod stays drawn inside the "(unscheduled)" box.
describe('the key of a layout', () => {
  it('differs when a pod moves from no node to a node, grouped by node', () => {
    const before = boxesKey('c1', 'node', 'node', boxes, [], [pod(undefined)])
    const after = boxesKey('c1', 'node', 'node', boxes, [], [pod('ip-10-0-1-5')])
    expect(after).not.toBe(before)
    expect(boxesKey('c1', 'node', 'node', boxes, [], [pod('ip-10-0-1-6')])).not.toBe(after)
  })
  it('differs when a pod of the same name moves to another node, and by namespace and instance', () => {
    expect(boxesKey('c1', 'n', 'node', boxes, [], [pod('a')])).not.toBe(boxesKey('c1', 'n', 'node', boxes, [], [pod('b')]))
    expect(boxesKey('c1', 'n', 'namespace', boxes, [], [pod('a', 'x')])).not.toBe(boxesKey('c1', 'n', 'namespace', boxes, [], [pod('a', 'y')]))
    const inst = (label?: string) => ({ ...pod('a'), instanceLabel: label }) as ResourceGraphNode
    expect(boxesKey('c1', 'n', 'instance', boxes, [], [inst('x')])).not.toBe(boxesKey('c1', 'n', 'instance', boxes, [], [inst('y')]))
  })
  it('does not depend on the node a pod sits on when nothing is grouped by it', () => {
    expect(boxesKey('c1', 'none', 'none', boxes, [], [pod('a')])).toBe(boxesKey('c1', 'none', 'none', boxes, [], [pod('b')]))
  })
})
