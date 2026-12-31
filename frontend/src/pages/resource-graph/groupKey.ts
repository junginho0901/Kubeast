import type { Node, Edge } from '@xyflow/react'
import type { ResourceGraphNode } from '@/services/api'
import type { GroupBy } from './constants'
import { layoutKey } from './layoutCache'
import i18next from 'i18next'
import { NO_GROUP, NOT_READ } from '@/utils/appNames'
import { isPeer } from './traffic'

/** The key of the box a graph node is drawn in under the basis chosen (none: no box). */
export function groupKeyOf(n: ResourceGraphNode, groupBy: GroupBy, peerGroup: string): string {
  if (groupBy === 'none') return ''
  if (isPeer(n)) return groupBy === 'namespace' && n.namespace ? n.namespace : peerGroup
  if (groupBy === 'namespace') return n.namespace || '(cluster)'
  if (groupBy === 'node') return n.nodeName || '(unscheduled)'
  // the server's answer for the other bases; a box with neither mark has no application, or no label
  return n.groupNotRead ? NOT_READ : n.groupKey || NO_GROUP
}

// what the server is asked to group by: a namespace is on every box already
export type ServerGroupBy = Exclude<GroupBy, 'namespace'>
export const serverGroupByOf = (g: GroupBy): ServerGroupBy => (g === 'namespace' ? 'none' : g)

// drawnGroupBy: what the graph on screen is grouped by. The answer for the basis asked before stays while the new one
// is read, and it holds no keys for the new one: it is drawn as it was until the answer asked with the chosen basis is
// here. No grouping and Namespace need nothing from the server.
export function drawnGroupBy(chosen: GroupBy, answered: ServerGroupBy | undefined, last: GroupBy): GroupBy {
  if (chosen === 'none' || chosen === 'namespace') return chosen
  if (chosen === answered) return chosen
  // the last one only where the answer on screen can show it; else what that answer was asked with
  return last === 'none' || last === 'namespace' || last === answered ? last : answered ?? 'none'
}

// what a box of no key says about itself: nothing for the other boxes
export function appGroupHint(key: string, groupBy: GroupBy): string | undefined {
  if (key === NOT_READ) {
    return groupBy === 'app'
      ? word('resourceGraph.appGroup.notReadHint', 'The object that would say which application this belongs to was not read: a kind the graph does not list, one you may not list, or another namespace.')
      : word('resourceGraph.appGroup.notReadLabelHint', 'The object this one belongs to, whose label it would take, was not read: a kind the graph does not list, one you may not list, or another namespace.')
  }
  if (key === NO_GROUP && groupBy === 'app') return word('resourceGraph.appGroup.noApplicationHint', 'No Argo CD or Helm mark, and no app.kubernetes.io/part-of, instance or name label that names an application, on it or on what it belongs to.')
  return undefined
}

const word = (key: string, fallback: string): string => i18next.t(key, { defaultValue: fallback })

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
