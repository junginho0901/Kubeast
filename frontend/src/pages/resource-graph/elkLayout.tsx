// ELK 기반 react-flow 레이아웃 함수
//
// frontend/src/pages/ResourceGraph.tsx 의 applyElkLayout 함수 추출.
// groupBy='none' = flat layered / 그 외 = compound (group container) 레이아웃.
// JSX 라벨 (Layers icon) 사용으로 .tsx 확장자.

import type { Node, Edge } from '@xyflow/react'
import { Position } from '@xyflow/react'
import ELK from 'elkjs/lib/elk.bundled.js'
import { Layers } from '@/components/ui/icons'
import i18next from 'i18next'
import type { ResourceGraphNode, ResourceGraphEdge } from '@/services/api'
import { kindWeight, type GroupBy } from './constants'
import { isPeer, rowCenter, BOX_HEIGHT } from './traffic'
import { appGroupHint, groupKeyOf } from './groupKey'
import { groupText } from '@/utils/appNames'
import type { Placement } from './layoutCache'

const elk = new ELK()

const kindPartition = (n: Node) =>
  String(-(kindWeight[(n.data?.raw as ResourceGraphNode | undefined)?.kind ?? ''] || 0))

// Traffic view: an end outside the cluster's pods that only sends (every line of it leaves it) goes in the first,
// leftmost column; the other boxes share the next one. Without such an end there is no partition at all, and the
// layout is the one it was.
export function flowPartitions(rfNodes: Node[], edges: { source: string; target: string }[]): Map<string, string> | null {
  const sends = new Set<string>()
  const receives = new Set<string>()
  for (const e of edges) {
    sends.add(e.source)
    receives.add(e.target)
  }
  const first = new Set(rfNodes.filter((n) => {
    const raw = n.data?.raw as ResourceGraphNode | undefined
    return !!raw && isPeer(raw) && !!raw.end.outside && sends.has(n.id) && !receives.has(n.id)
  }).map((n) => n.id))
  if (first.size === 0) return null
  return new Map(rfNodes.map((n) => [n.id, first.has(n.id) ? '0' : '1']))
}

// With traffic lines on screen the layout routes every line (routed): ELK draws right-angled routes between
// the boxes and places each line's count where it overlaps nothing, and the lines are drawn along those routes
// (RoutedEdge) instead of as free curves over the boxes. The traffic view lays the nodes out by its lines, left
// to right, without the kind rows; the both view keeps the rows.
export interface LayoutOptions {
  byTraffic?: boolean
  routed?: boolean
  // the name each application's box shows, by its key (appLabels)
  appNames?: Record<string, string>
}

// What RoutedEdge draws: the points of the route and the middle of the count, in flow coordinates.
export interface EdgeRoute {
  points: { x: number; y: number }[]
  label?: { x: number; y: number }
}

const LABEL_HEIGHT = 16
const labelWidth = (text: string) => Math.ceil(text.length * 6.5) + 12

// A box with port rows (Traffic view) has fixed ports: one out on the right, one in on the left at the head and
// one at each row, where the lines to that port end.
type BoxLayout = { height: number; rows: string[] }
const boxLayout = (n: Node) => n.data?.layout as BoxLayout | undefined

function elkNode(n: Node, partition?: string) {
  const layout = boxLayout(n)
  const port = (id: string, x: number, y: number, side: string) => ({ id, x, y, width: 0, height: 0, layoutOptions: { 'elk.port.side': side } })
  return {
    id: n.id,
    width: 200,
    height: layout?.height ?? BOX_HEIGHT,
    layoutOptions: {
      ...(partition !== undefined ? { 'partitioning.partition': partition } : {}),
      ...(layout ? { 'elk.portConstraints': 'FIXED_POS' } : {}),
    },
    ...(layout ? {
      ports: [
        port(`${n.id}::out`, 200, BOX_HEIGHT / 2, 'EAST'),
        port(`${n.id}::in`, 0, BOX_HEIGHT / 2, 'WEST'),
        ...layout.rows.map((k, i) => port(`${n.id}::in::${k}`, 0, rowCenter(i), 'WEST')),
      ],
    } : {}),
  }
}

function elkEdge(e: Edge, id: string, routed: boolean, withRows: Set<string>) {
  const text = typeof e.label === 'string' ? e.label : ''
  const row = (e.data as { row?: string } | undefined)?.row
  return {
    id,
    sources: [withRows.has(e.source) ? `${e.source}::out` : e.source],
    targets: [withRows.has(e.target) ? (row ? `${e.target}::in::${row}` : `${e.target}::in`) : e.target],
    ...(routed && text ? { labels: [{ id: `${id}-l`, text, width: labelWidth(text), height: LABEL_HEIGHT }] } : {}),
  }
}

// routesOf reads ELK's routes off the edges it laid out (edge coordinates at the root: elk.json.edgeCoords), by line id.
function routesOf(laid: any[] | undefined, ids: string[], lineIds: string[]): Record<string, EdgeRoute> {
  const byId = new Map((laid ?? []).map((e: any) => [e.id, e]))
  const routes: Record<string, EdgeRoute> = {}
  ids.forEach((id, i) => {
    const r = byId.get(id)
    const s = r?.sections?.[0]
    if (!s) return
    const l = r.labels?.[0]
    routes[lineIds[i]] = {
      points: [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map((p: any) => ({ x: p.x, y: p.y })),
      label: l ? { x: l.x + l.width / 2, y: l.y + l.height / 2 } : undefined,
    }
  })
  return routes
}

// withRoutes puts the routes on the lines they belong to
function withRoutes(edges: Edge[], routes: Record<string, EdgeRoute>): Edge[] {
  return edges.map((e) => {
    const route = routes[e.id]
    return route ? { ...e, type: 'routed', data: { ...e.data, route } } : e
  })
}

const routedOptions = {
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.json.edgeCoords': 'ROOT',
  'elk.edgeLabels.placement': 'CENTER',
  'elk.spacing.edgeLabel': '4',
  'elk.spacing.edgeEdge': '14',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '14',
}

const emptyPlacement = (): Placement => ({ positions: {}, parents: {}, groups: [], routes: {} })

// applyElkLayout: the layout of a graph (placeElk) put on its boxes and lines (buildLaidOut)
export async function applyElkLayout(
  rfNodes: Node[],
  rfEdges: Edge[],
  groupBy: GroupBy,
  graphData: { nodes: ResourceGraphNode[]; edges: ResourceGraphEdge[] },
  options: LayoutOptions = {},
): Promise<{ nodes: Node[]; edges: Edge[] }> {
  if (rfNodes.length === 0) return { nodes: [], edges: [] }
  return buildLaidOut(rfNodes, rfEdges, await placeElk(rfNodes, rfEdges, groupBy, graphData, options), groupBy, options)
}

// A NetworkPolicy that selects every pod draws one line a pod, and one wildcard Secret draws a line from every Ingress:
// laying those out froze the screen. The first lines of each are laid out, so its box sits by the others; the rest are
// only drawn. Asked once a line, in the graph's own direction.
export function wideLines(): (e: { type: string; source: string; target: string }) => boolean {
  const seen = new Map<string, number>()
  return (e) => {
    const hub = e.type === 'network_policy' ? e.source : e.type === 'tls' ? e.target : ''
    if (!hub) return false
    const n = (seen.get(hub) ?? 0) + 1
    seen.set(hub, n)
    return n > 10
  }
}

// placeElk asks ELK where everything goes and answers in numbers only (a Placement).
export async function placeElk(
  rfNodes: Node[],
  rfEdges: Edge[],
  groupBy: GroupBy,
  graphData: { nodes: ResourceGraphNode[]; edges: ResourceGraphEdge[] },
  { byTraffic = false, routed = false }: LayoutOptions = {},
): Promise<Placement> {
  if (rfNodes.length === 0) return emptyPlacement()
  const direction = byTraffic ? 'RIGHT' : 'DOWN'

  // Build groups
  const groups = new Map<string, ResourceGraphNode[]>()
  const nodeIdToGroup = new Map<string, string>()

  if (groupBy !== 'none') {
    for (const n of graphData.nodes) {
      const key = groupKeyOf(n, groupBy, i18next.t('resourceGraph.traffic.peerGroup', 'outside this view'))
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(n)
      nodeIdToGroup.set(n.id, key)
    }
  }

  const rfNodeIds = new Set(rfNodes.map(n => n.id))
  const validEdges = rfEdges.filter(e => rfNodeIds.has(e.source) && rfNodeIds.has(e.target) && !e.data?.unplaced)
  const elkIds = validEdges.map((_, i) => `elk-e-${i}`)
  const withRows = new Set(rfNodes.filter(n => boxLayout(n)).map(n => n.id))

  const columns = byTraffic ? flowPartitions(rfNodes, validEdges) : null

  if (groupBy === 'none') {
    // Flat layout
    const graph = {
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': direction,
        'elk.edgeRouting': 'SPLINES',
        'elk.spacing.nodeNode': '60',
        'elk.layered.spacing.nodeNodeBetweenLayers': byTraffic ? '140' : '80',
        'partitioning.activate': byTraffic && !columns ? 'false' : 'true',
        // unrelated workloads side by side; at the default 1.6 they stack and seem to connect
        'elk.aspectRatio': '2',
        'elk.nodeSize.minimum': '(200,60)',
        'elk.nodeSize.constraints': '[MINIMUM_SIZE]',
        ...(routed ? routedOptions : {}),
      },
      children: rfNodes.map(n => elkNode(n, columns ? columns.get(n.id) : kindPartition(n))),
      edges: validEdges.map((e, i) => elkEdge(e, elkIds[i], routed, withRows)),
    }

    const result = await elk.layout(graph)
    const placement = emptyPlacement()
    result.children?.forEach(c => { placement.positions[c.id] = { x: c.x!, y: c.y! } })
    if (routed) placement.routes = routesOf(result.edges, elkIds, validEdges.map(e => e.id))
    return placement
  }

  // Grouped layout
  const groupEntries = [...groups.entries()]
  // Build ELK graph with compound nodes
  const elkChildren: any[] = []

  for (const [groupKey, members] of groupEntries) {
    const groupId = `group-${groupKey}`
    const memberIds = new Set(members.map(m => m.id))
    const memberRfNodes = rfNodes.filter(n => memberIds.has(n.id))
    // a group whose objects are all filtered out (or have no line, in the Traffic view) is not drawn
    if (memberRfNodes.length === 0) continue
    const intraEdges = validEdges.filter(e => memberIds.has(e.source) && memberIds.has(e.target))

    elkChildren.push({
      id: groupId,
      // routed: one layered layout through the groups (hierarchyHandling below), each line laid out at the root
      layoutOptions: routed
        ? { 'elk.padding': '[left=16, top=40, right=16, bottom=16]' }
        : intraEdges.length > 0
        ? {
            'elk.algorithm': 'layered',
            'elk.direction': direction,
            'elk.edgeRouting': 'SPLINES',
            'elk.spacing.nodeNode': '40',
            'elk.layered.spacing.nodeNodeBetweenLayers': byTraffic ? '120' : '60',
            'partitioning.activate': byTraffic ? 'false' : 'true',
            'elk.padding': '[left=16, top=40, right=16, bottom=16]',
          }
        : {
            'elk.algorithm': 'rectpacking',
            'elk.spacing.nodeNode': '20',
            'elk.padding': '[left=16, top=40, right=16, bottom=16]',
          },
      children: memberRfNodes.map(n => elkNode(n, kindPartition(n))),
      edges: routed ? [] : intraEdges.map((e, i) => ({
        id: `elk-ge-${groupKey}-${i}`,
        sources: [e.source],
        targets: [e.target],
      })),
    })
  }

  // Cross-group edges
  const crossEdges = validEdges.filter(e => {
    const sg = nodeIdToGroup.get(e.source)
    const tg = nodeIdToGroup.get(e.target)
    return sg !== tg
  })

  const graph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': direction,
      'elk.edgeRouting': 'SPLINES',
      'elk.spacing.nodeNode': '80',
      'elk.layered.spacing.nodeNodeBetweenLayers': '100',
      'elk.aspectRatio': '2',
      ...(routed ? { ...routedOptions, 'elk.hierarchyHandling': 'INCLUDE_CHILDREN' } : {}),
    },
    children: elkChildren,
    edges: routed
      ? validEdges.map((e, i) => elkEdge(e, elkIds[i], true, withRows))
      : crossEdges.map((e, i) => ({
          id: `elk-ce-${i}`,
          sources: [e.source],
          targets: [e.target],
        })),
  }

  const result = await elk.layout(graph)

  // The numbers: each group's box, each box in it, the boxes with no group below them
  const placement = emptyPlacement()
  result.children?.forEach(group => {
    placement.groups.push({ id: group.id, key: group.id.replace('group-', ''), x: group.x!, y: group.y!, width: group.width!, height: group.height!, count: group.children?.length || 0 })
    group.children?.forEach((child: any) => {
      if (!rfNodeIds.has(child.id)) return
      placement.positions[child.id] = { x: child.x!, y: child.y! }
      placement.parents[child.id] = group.id
    })
  })
  rfNodes.filter(n => !(n.id in placement.parents)).forEach((n, i) => {
    placement.positions[n.id] = { x: i * 250, y: ((result as any).height || 500) + 100 }
  })
  if (routed) placement.routes = routesOf(result.edges, elkIds, validEdges.map(e => e.id))
  return placement
}

// buildLaidOut puts a Placement on the boxes and lines: positions, group containers, routes.
export function buildLaidOut(
  rfNodes: Node[],
  rfEdges: Edge[],
  placement: Placement,
  groupBy: GroupBy,
  { byTraffic = false, routed = false, appNames }: LayoutOptions = {},
): { nodes: Node[]; edges: Edge[] } {
  if (rfNodes.length === 0) return { nodes: [], edges: [] }
  const targetPosition = byTraffic ? Position.Left : Position.Top
  const sourcePosition = byTraffic ? Position.Right : Position.Bottom
  const rfNodeIds = new Set(rfNodes.map(n => n.id))
  const validEdges = rfEdges.filter(e => rfNodeIds.has(e.source) && rfNodeIds.has(e.target))
  const edges = routed ? withRoutes(validEdges, placement.routes) : validEdges
  if (groupBy === 'none') {
    return {
      nodes: rfNodes.map(n => ({ ...n, position: placement.positions[n.id] || { x: 0, y: 0 }, targetPosition, sourcePosition })),
      edges,
    }
  }
  const groupNodes: Node[] = placement.groups.map(group => ({
    id: group.id,
    data: {
      label: (
        <div className="flex items-center gap-2 px-3 py-1.5 min-w-0" title={appGroupHint(group.key, groupBy) ?? groupText(group.key, groupBy, appNames)}>
          <Layers className="w-3.5 h-3.5 shrink-0 text-fg-neutral-muted" />
          <span className="min-w-0 truncate text-xs font-semibold text-fg-neutral">{groupText(group.key, groupBy, appNames)}</span>
          <span className="shrink-0 text-t1 text-fg-neutral-subtle">({group.count})</span>
        </div>
      ),
    },
    position: { x: group.x, y: group.y },
    style: {
      width: group.width,
      height: group.height,
      background: 'color-mix(in srgb, var(--color-slate-800) 30%, transparent)',
      border: '1px solid var(--color-slate-700)',
      borderRadius: 'var(--radius-xl)',
      padding: 0,
    },
    selectable: false,
    draggable: false,
  }))
  const childNodes: Node[] = []
  const standaloneNodes: Node[] = []
  for (const n of rfNodes) {
    const position = placement.positions[n.id] || { x: 0, y: 0 }
    const parent = placement.parents[n.id]
    if (parent) childNodes.push({ ...n, position, parentId: parent, extent: 'parent' as const, targetPosition, sourcePosition })
    else standaloneNodes.push({ ...n, position, targetPosition, sourcePosition })
  }
  return { nodes: [...groupNodes, ...childNodes, ...standaloneNodes], edges }
}
