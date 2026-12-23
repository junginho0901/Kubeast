import type { Node, Edge } from '@xyflow/react'
import type { ResourceGraphNode } from '@/services/api'
import type { GroupBy } from './constants'
import { layoutKey } from './layoutCache'
import { isPeer } from './traffic'

/** The box a graph node is drawn in when boxes group by namespace, node or instance (none: no box). */
export function groupKeyOf(n: ResourceGraphNode, groupBy: GroupBy, peerGroup: string): string {
  if (groupBy === 'none') return ''
  if (isPeer(n)) return groupBy === 'namespace' && n.namespace ? n.namespace : peerGroup
  if (groupBy === 'namespace') return n.namespace || '(cluster)'
  if (groupBy === 'node') return n.nodeName || '(unscheduled)'
  return n.instanceLabel || '(ungrouped)'
}

type Layout = { height: number; rows: string[] } | undefined

/**
 * What a layout depends on: the boxes (their rows, and the group each is drawn in), the lines and the way they are laid
 * out. A pod that moves from "(unscheduled)" to its node has the same id and lines, so the group is part of the key.
 */
export function boxesKey(
  cluster: string,
  head: string,
  groupBy: GroupBy,
  nodes: Node[],
  edges: Edge[],
  graphNodes: ReadonlyArray<ResourceGraphNode> | undefined,
): string {
  const byId = new Map((graphNodes ?? []).map((g) => [g.id, g]))
  const groupOf = (id: string) => {
    const g = byId.get(id)
    return g ? groupKeyOf(g, groupBy, '(peer)') : ''
  }
  return layoutKey(cluster, [
    head,
    ...nodes.map((n) => `${n.id}|${(n.data?.layout as Layout)?.height ?? ''}|${(n.data?.layout as Layout)?.rows.join(',') ?? ''}|${groupBy === 'none' ? '' : groupOf(n.id)}`),
    ...edges.map((e) => `${e.id}|${e.source}|${e.target}|${typeof e.label === 'string' ? e.label : ''}`),
  ])
}
