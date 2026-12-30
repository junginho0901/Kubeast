import type { ResourceGraphEdge, ResourceGraphNode } from '@/services/api'
import { isPeer } from './traffic'
import { groupKeyOf } from './groupKey'
import { groupValue } from '@/utils/appNames'
import type { GroupBy } from './constants'

export interface PathStep {
  // the box this step is, when the graph has one (an owner chain stops at the boxes the graph holds)
  id?: string
  kind: string
  name: string
  namespace: string
  // a step that is a pod of a group box, not a box of its own
  inGroup?: boolean
}

export interface GraphPath {
  // what the page groups by and what that box is called, or undefined with no grouping
  group?: { by: Exclude<GroupBy, 'none'>; value: string }
  steps: PathStep[]
}

const step = (n: ResourceGraphNode): PathStep => ({ id: n.id, kind: n.kind, name: n.group ? (n.ownerName ?? n.name) : n.name, namespace: n.namespace })

// pathTo: from the object the drawer shows up its owners, along `owns` lines only. A box with two owners goes to the
// owner with the smaller id; a loop ends where it comes back. A pod that is a member of a group box ends the path,
// carrying the group box's id.
export function pathTo(
  target: { kind: string; name: string; namespace?: string },
  nodes: ResourceGraphNode[],
  edges: ResourceGraphEdge[],
  groupBy: GroupBy = 'none',
  labels: Record<string, string> = {},
): GraphPath | null {
  const ns = target.namespace ?? ''
  const real = nodes.filter((n) => !isPeer(n))
  let start = real.find((n) => !n.group && n.kind === target.kind && n.name === target.name && (n.namespace || '') === ns)
  let tail: PathStep | undefined
  if (!start) {
    start = real.find((n) => n.group && n.kind === target.kind && (n.namespace || '') === ns && (n.members ?? []).includes(target.name))
    if (!start) return null
    tail = { id: start.id, kind: target.kind, name: target.name, namespace: ns, inGroup: true }
  }
  const byId = new Map(real.map((n) => [n.id, n]))
  const owners = new Map<string, string[]>()
  for (const e of edges) {
    if (e.type !== 'owns' || !byId.has(e.source) || !byId.has(e.target)) continue
    ;(owners.get(e.target) ?? owners.set(e.target, []).get(e.target)!).push(e.source)
  }
  const chain: ResourceGraphNode[] = [start]
  const seen = new Set([start.id])
  for (let at = start; ;) {
    const up = [...(owners.get(at.id) ?? [])].sort().find((id) => !seen.has(id))
    const parent = up ? byId.get(up) : undefined
    if (!parent) break
    seen.add(parent.id)
    chain.push(parent)
    at = parent
  }
  const steps = chain.reverse().map(step)
  // the group box is where the pod is drawn, not a step of its own
  if (tail) steps.splice(steps.length - 1, 1, tail)
  const value = groupBy !== 'none' ? groupValue(groupKeyOf(start, groupBy, ''), groupBy, labels) : ''
  return { group: groupBy !== 'none' ? { by: groupBy, value } : undefined, steps }
}
