// Resource graph 의 react-flow 노드/엣지 빌드 + ELK 레이아웃 적용 hook
//
// frontend/src/pages/ResourceGraph.tsx 의 filteredNodes/Edges useMemo + ELK
// useEffect 를 묶어 추출. 결과 nodes/edges + layoutReady 플래그 반환.

import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import {
  type Node,
  type Edge,
  useNodesState,
  useEdgesState,
  MarkerType,
} from '@xyflow/react'
import { useQueryClient } from '@tanstack/react-query'
import i18next from 'i18next'
import type { ResourceGraphNode, ResourceGraphEdge, ResourceGraphGroupName, TrafficEnd, TrafficLine } from '@/services/api'
import type { ColorMode } from '@/utils/colorMode'
import { edgeDrawn, edgeStroke, isIssueNode, kindIcon, nodeColor, pointsUp, type GroupBy } from './constants'
import { buildLaidOut, placeElk, wideLines } from './elkLayout'
import { layoutCache, layoutOnce } from './layoutCache'
import { boxesKey } from './groupKey'
import { appLabels } from '@/utils/appNames'
import { now, recordTiming } from './graphTimings'
import { relatedOf } from './related'
import { boxHeight, buildTraffic, isPeer, byPort, endText, lineColorFor, lineText, portText, BOX_HEIGHT, ROW_HEIGHT, ROWS_PADDING, type GraphView, type PortEdge, type PortRow, type TrafficEdge } from './traffic'

export interface ResourceGraphLayoutInput {
  graphData: { nodes: ResourceGraphNode[]; edges: ResourceGraphEdge[]; group_names?: Record<string, ResourceGraphGroupName> } | undefined
  kindFilters: Set<string>
  edgeTypeFilters: Set<string>
  searchQuery: string
  statusFilter: 'all' | 'issues'
  groupBy: GroupBy
  view?: GraphView
  // the traffic lines, once read (undefined in the structure view or while loading)
  traffic?: TrafficLine[]
  // the colour mode: the lines and box borders are hex, so a change of mode builds them again
  colorMode?: ColorMode
  // what the layouts kept in this tab's memory are keyed by besides the graph's structure
  cluster?: string
  // Issues or a search keeps the boxes joined to what it found as well
  related?: boolean
}

// a box a search finds: by its name, or by the name of a member when it is a group
const matchesQuery = (n: ResourceGraphNode, q: string) => n.name.toLowerCase().includes(q) || (n.members ?? []).some((m) => m.toLowerCase().includes(q))
const RING = '0 0 0 3px var(--color-primary-bright)'

// count writes a line's number short: 1234 → 1.2k.
export function count(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

function peerKindText(e: TrafficEnd): string {
  if (e.name) return e.kind || i18next.t('resourceGraph.traffic.peerPodOrWorkload', 'Pod or workload')
  if (e.namespace) return 'Namespace'
  if (e.unnamed) return i18next.t('resourceGraph.traffic.peerUnnamed', 'Peer the metric did not name')
  return i18next.t('resourceGraph.traffic.peerOutside', 'Outside the pods')
}

// trafficEdge draws a line, or (Traffic view) its share to one port, which ends at that port's row of the box
// and so carries only its counts; elsewhere the port starts the line's number.
function trafficEdge(t: TrafficEdge | PortEdge, mode: ColorMode): Edge {
  const color = lineColorFor(t.state, mode)
  const share = 'lineId' in t ? t : undefined
  const [allowed, dropped] = share ? [share.allowed, share.dropped] : [t.line.allowed, t.line.dropped]
  const counts = t.state === 'allowed' ? count(allowed) : t.state === 'dropped' ? `✕ ${count(dropped)}` : `${count(allowed)} · ✕ ${count(dropped)}`
  const ports = share ? '' : portText(t.line.ports)
  const label = ports ? `${ports} · ${counts}` : counts
  return {
    id: t.id,
    source: t.source,
    target: t.target,
    style: { stroke: color, strokeWidth: t.width, strokeDasharray: t.state === 'dropped' ? '6 4' : undefined },
    // the arrowhead keeps its size on a wide line
    markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14, markerUnits: 'userSpaceOnUse' },
    label,
    labelStyle: { fill: lineText[t.state], fontSize: 11, fontWeight: 700 },
    labelBgStyle: { fill: 'var(--color-slate-900)', fillOpacity: 1 },
    labelBgPadding: [4, 2] as [number, number],
    labelBgBorderRadius: 4,
    interactionWidth: 16,
    zIndex: 1,
    ariaLabel: `${endText(t.line.from)} → ${endText(t.line.to)}${share?.rowText ? ` (${share.rowText})` : ''}`,
    data: { line: t.line, state: t.state, lineId: share?.lineId ?? t.id, row: share?.row },
  }
}

// rowsBlock lists a receiving box's ports under its head, one row each, where the lines to that port end.
function rowsBlock(rows: PortRow[]) {
  return (
    <div className="border-t border-stroke-neutral-subtle" style={{ paddingTop: ROWS_PADDING / 2, paddingBottom: ROWS_PADDING / 2 }} data-testid="port-rows">
      {rows.map(r => (
        <div key={r.key} className="flex items-center justify-between px-2 font-mono text-t1 text-fg-neutral" style={{ height: ROW_HEIGHT }} data-testid="port-row" data-port-text={r.text}>
          <span>{r.text}</span>
          <span>
            {r.allowed > 0 && <span style={{ color: lineText.allowed }}>{count(r.allowed)}</span>}
            {r.allowed > 0 && r.dropped > 0 && <span className="text-fg-neutral-subtle"> · </span>}
            {r.dropped > 0 && <span style={{ color: lineText.dropped }}>✕ {count(r.dropped)}</span>}
          </span>
        </div>
      ))}
    </div>
  )
}

const GROUP_DOTS = 50

// groupLabel: the box of a group — what it holds, how many, a dot per member (up to GROUP_DOTS, then the rest as a
// number), the members a search found and the pods that restarted.
function groupLabel(n: ResourceGraphNode, icon: string, memberHits: number, mode: ColorMode) {
  const count = n.count ?? 0
  const kindText = n.kind === 'Pod'
    ? i18next.t('resourceGraph.group.pods', { defaultValue: 'Pod group · {{owner}}', owner: n.ownerKind ?? '' })
    : i18next.t('resourceGraph.group.title', { defaultValue: '{{kind}} group', kind: n.kind })
  return (
    <div className="flex items-center gap-1.5 px-2 py-1 min-w-0" data-testid="graph-group" data-count={count}>
      <span className="text-base shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-t1 text-fg-neutral-muted leading-tight truncate">{kindText}</div>
        <div className="text-xs font-medium text-fg-neutral truncate leading-tight">
          {n.status} {count}
          {memberHits > 0 && <span className="ml-1 text-t1 text-fg-brand-contrast">{i18next.t('resourceGraph.group.hits', { defaultValue: '{{n}} match', n: memberHits })}</span>}
          {(n.restarted ?? 0) > 0 && <span className="ml-1 text-t1 text-fg-neutral-muted">↻ {n.restarted}</span>}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-px" aria-hidden="true">
          {Array.from({ length: Math.min(count, GROUP_DOTS) }, (_, i) => (
            <span key={i} className="block h-[3px] w-[5px] rounded-[1px]" style={{ background: nodeColor(n, mode) }} />
          ))}
          {count > GROUP_DOTS && <span className="ml-0.5 text-t1 leading-none text-fg-neutral-muted">+{count - GROUP_DOTS}</span>}
        </div>
      </div>
    </div>
  )
}

// withRows puts the head in BOX_HEIGHT and the rows under it, when the box has rows.
function withRows(head: ReactElement, rows: PortRow[] | undefined) {
  if (!rows) return head
  return (
    <div className="w-full">
      <div className="flex flex-col justify-center" style={{ height: BOX_HEIGHT }}>{head}</div>
      {rowsBlock(rows)}
    </div>
  )
}

export function useResourceGraphLayout({
  graphData,
  kindFilters,
  edgeTypeFilters,
  searchQuery,
  statusFilter,
  groupBy,
  view = 'structure',
  traffic,
  colorMode = 'default',
  cluster = '',
  related = false,
}: ResourceGraphLayoutInput) {
  const [layoutReady, setLayoutReady] = useState(false)
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([])
  // how many boxes were dragged off their place in the layout on screen, and a count that sets the layout on again
  const [movedCount, setMovedCount] = useState(0)
  const [resets, setResets] = useState(0)

  // the search is part of the structure only when it chooses which boxes are drawn (with the related boxes)
  const relatedOn = related && (statusFilter === 'issues' || !!searchQuery)
  const structureQuery = relatedOn ? searchQuery : ''

  const { filteredNodes, filteredEdges, routed, layoutData, selfLoops, shown, drawn } = useMemo(() => {
    if (!graphData?.nodes || !graphData?.edges) return { filteredNodes: [] as Node[], filteredEdges: [] as Edge[], routed: false, layoutData: graphData, selfLoops: 0, shown: { nodes: 0, edges: 0 }, drawn: undefined }

    // Filter nodes
    let gNodes = graphData.nodes.filter(n => kindFilters.has(n.kind))

    let drawn: { matched: Set<string>; ids: Set<string>; counts: { matched: number; shown: number } } | undefined
    if (relatedOn) {
      // what Issues and the search found, and the boxes the lines of the kinds drawn join to them
      const sq = structureQuery.toLowerCase()
      const matched = new Set(gNodes.filter(n => (statusFilter !== 'issues' || isIssueNode(n)) && (!sq || matchesQuery(n, sq))).map(n => n.id))
      const keep = relatedOf(gNodes, graphData.edges.filter(e => edgeTypeFilters.has(e.type)), matched)
      gNodes = gNodes.filter(n => keep.has(n.id))
      drawn = { matched, ids: keep, counts: { matched: matched.size, shown: gNodes.length } }
    } else if (statusFilter === 'issues') {
      gNodes = gNodes.filter(n => isIssueNode(n))
    }

    // Traffic lines: their ends on the nodes shown, or on stand-ins. The traffic view keeps only the nodes
    // that have a line.
    const withTraffic = view !== 'structure' && !!traffic
    const placed = withTraffic ? buildTraffic(traffic, new Map(gNodes.map(n => [n.id, n]))) : { peers: [], edges: [], selfLoops: 0 }
    if (view === 'traffic') {
      const ends = new Set(placed.edges.flatMap(e => [e.source, e.target]))
      gNodes = gNodes.filter(n => ends.has(n.id))
    }
    // the Traffic view splits the lines by port into the receiving boxes' rows
    const split = view === 'traffic' && withTraffic ? byPort(placed.edges) : undefined
    const rowsOf = split?.rows ?? new Map<string, PortRow[]>()
    const layoutOf = (id: string) => {
      const rows = rowsOf.get(id)
      return rows ? { height: boxHeight(rows.length), rows: rows.map(r => r.key) } : undefined
    }

    const nodeIds = new Set(gNodes.map(n => n.id))
    // routed lines start and end on the box the layout assumed (200 × 60), so the box is exactly that tall
    const boxSize = (id: string) => withTraffic ? { height: layoutOf(id)?.height ?? BOX_HEIGHT, display: 'flex', flexDirection: 'column' as const, justifyContent: 'center' } : {}

    // Build RF nodes
    const peerNodes: Node[] = placed.peers.map(p => ({
      id: p.id,
      data: {
        label: withRows(
          <div className="flex items-center gap-1.5 px-2 py-1 min-w-0" data-testid="traffic-peer">
            <span className="text-base shrink-0">{p.end.name ? kindIcon[p.end.kind ?? ''] || '📄' : p.end.namespace ? '🗂' : p.end.unnamed ? '❔' : '🌐'}</span>
            <div className="min-w-0 flex-1">
              <div className="text-t1 text-fg-neutral-muted leading-tight">{peerKindText(p.end)}</div>
              <div className="text-xs font-medium text-fg-neutral truncate leading-tight" title={p.name}>{p.end.unnamed ? i18next.t('resourceGraph.traffic.unnamed', 'not named') : p.name}</div>
              {p.end.name && p.namespace && <div className="text-t1 text-fg-neutral-muted leading-tight truncate">{p.namespace}</div>}
            </div>
          </div>,
          rowsOf.get(p.id),
        ),
        raw: p,
        layout: layoutOf(p.id),
      },
      position: { x: 0, y: 0 },
      style: { background: 'var(--color-slate-900)', border: '2px dashed var(--color-slate-500)', borderRadius: 'var(--radius-xl)', padding: 0, width: 200, ...boxSize(p.id) },
    }))
    // the boxes as the layout sees them: what a search does to them (a ring, dimming, the members it found) is put on
    // the laid out boxes (`decorated` below), so a search does not lay the graph out again
    const rfNodes: Node[] = gNodes.map(n => {
      const icon = kindIcon[n.kind] || '📄'
      const borderColor = nodeColor(n, colorMode)
      return {
        id: n.id,
        data: {
          label: withRows(
            n.group ? groupLabel(n, icon, 0, colorMode) : (
            <div className="flex items-center gap-1.5 px-2 py-1 min-w-0">
              <span className="text-base shrink-0">{icon}</span>
              <div className="min-w-0 flex-1">
                <div className="text-t1 text-fg-neutral-muted leading-tight">{n.kind}</div>
                <div className="text-xs font-medium text-fg-neutral truncate leading-tight">
                  {n.name}
                </div>
                {n.ready && <div className="text-t1 text-fg-neutral-muted leading-tight">{n.ready}</div>}
              </div>
            </div>),
            rowsOf.get(n.id),
          ),
          raw: n,
          icon,
          rows: rowsOf.get(n.id),
          layout: layoutOf(n.id),
        },
        position: { x: 0, y: 0 },
        style: {
          background: 'var(--color-slate-800)',
          border: `2px solid ${borderColor}`,
          borderRadius: 'var(--radius-xl)',
          padding: 0,
          width: 200,
          ...boxSize(n.id),
        },
      }
    })

    // Build RF edges
    const kindOf = new Map(gNodes.map(n => [n.id, n.kind]))
    const onHostNetwork = new Set(gNodes.filter(n => n.hostNetwork).map(n => n.id))
    const unplaced = wideLines()
    const rfEdges: Edge[] = (view === 'traffic' ? [] : graphData.edges)
      .filter(e => edgeTypeFilters.has(e.type) && nodeIds.has(e.source) && nodeIds.has(e.target))
      .map((e, i) => {
        const style = edgeDrawn(e.type, onHostNetwork.has(e.target), (key, fallback) => i18next.t(key, fallback))
        const word = style.word
        const stroke = edgeStroke(e.type, colorMode)
        const arrow = { type: MarkerType.ArrowClosed, color: stroke }
        const up = pointsUp(kindOf.get(e.source) ?? '', kindOf.get(e.target) ?? '')
        return {
          id: `e-${i}`,
          source: up ? e.target : e.source,
          target: up ? e.source : e.target,
          animated: e.type === 'selects',
          ...(unplaced(e) ? { data: { unplaced: true } } : {}),
          style: { stroke, strokeDasharray: style.strokeDasharray, strokeWidth: 1.5 },
          ...(up ? { markerStart: arrow } : { markerEnd: arrow }),
          label: e.count && e.count > 1 ? `${word} · ${e.count}` : word,
          // React Flow's own name is "Edge from <id> to <id>" in English
          ariaLabel: i18next.t('resourceGraph.edgeAria', { defaultValue: '{{source}} → {{target}} ({{relation}})', source: e.source, target: e.target, relation: word }),
          // the mode's text colour, not the line's: the line colours are for the dark grounds and fall under 4.5:1 in light
          labelStyle: { fill: 'var(--color-slate-300)', fontSize: 11 },
          labelBgStyle: { fill: 'var(--color-slate-900)', fillOpacity: 1 },
          labelBgPadding: [4, 2] as [number, number],
          labelBgBorderRadius: 4,
        }
      })

    // with traffic on, every line is laid out and routed around the boxes
    const lines = (split?.edges ?? placed.edges).map(t => trafficEdge(t, colorMode))
    const data = placed.peers.length > 0 ? { nodes: [...graphData.nodes, ...placed.peers], edges: graphData.edges } : graphData
    // the boxes and relationship lines drawn (the search only dims; stand-ins and traffic lines are counted apart)
    const shown = { nodes: rfNodes.length, edges: rfEdges.length }
    return { filteredNodes: [...rfNodes, ...peerNodes], filteredEdges: [...rfEdges, ...lines], routed: withTraffic, layoutData: data, selfLoops: placed.selfLoops, shown, drawn }
  }, [graphData, kindFilters, edgeTypeFilters, statusFilter, view, traffic, relatedOn, structureQuery, colorMode])

  // what the layout depends on: the boxes (and the rows of a box), the lines and the way they are laid out
  const key = useMemo(
    () => boxesKey(cluster, `${groupBy}|${view}|${routed ? 'routed' : 'free'}`, groupBy, filteredNodes, filteredEdges, layoutData?.nodes),
    [filteredNodes, filteredEdges, groupBy, view, routed, cluster, layoutData],
  )

  // what another cluster laid out is of no use; a session ended (the query cache cleared) takes the rest
  const queryClient = useQueryClient()
  useEffect(() => { layoutCache.keepCluster(cluster) }, [cluster])
  useEffect(() => queryClient.getQueryCache().subscribe(() => {
    if (queryClient.getQueryCache().getAll().length === 0) layoutCache.clear()
  }), [queryClient])

  useEffect(() => {
    if (filteredNodes.length === 0 || !layoutData?.nodes) {
      setNodes([])
      setEdges([])
      setMovedCount(0)
      setLayoutReady(true)
      return
    }

    const options = { byTraffic: view === 'traffic', routed, appNames: appLabels(graphData?.group_names) }
    const counts = { nodes: filteredNodes.length, edges: filteredEdges.length }
    // the layout put on the boxes as they are now (their text and colours may have changed), the dragged ones where
    // they were left
    const put = (placement: Parameters<typeof buildLaidOut>[2]) => {
      const laid = buildLaidOut(filteredNodes, filteredEdges, placement, groupBy, options)
      const moved = layoutCache.movedOf(key)
      setNodes(laid.nodes.map(n => (moved[n.id] ? { ...n, position: moved[n.id] } : n)))
      setEdges(laid.edges)
      setMovedCount(Object.keys(moved).length)
      setLayoutReady(true)
      const t0 = now()
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(() => recordTiming('draw', now() - t0, counts)))
    }

    // the same structure again comes at once, with no waiting
    const hit = layoutCache.get(key)
    if (hit) {
      recordTiming('layout', 0, { ...counts, cached: true })
      put(hit.placement)
      return
    }

    setLayoutReady(false)
    // a layout that finishes after the input changed (a view switched while a large graph was laid out) is dropped
    let stale = false
    const t0 = now()
    layoutOnce(layoutCache, key, () => placeElk(filteredNodes, filteredEdges, groupBy, layoutData, options))
      .then(({ placement }) => {
        if (stale) return
        recordTiming('layout', now() - t0, counts)
        put(placement)
      })
      .catch(err => {
        if (stale) return
        console.error('ELK layout error:', err)
        // Fallback: simple grid
        setNodes(filteredNodes.map((n, i) => ({
          ...n,
          position: { x: (i % 8) * 250, y: Math.floor(i / 8) * 100 },
        })))
        setEdges(filteredEdges)
        setLayoutReady(true)
      })
    return () => { stale = true }
  }, [filteredNodes, filteredEdges, routed, groupBy, layoutData, view, key, resets, setNodes, setEdges, graphData?.group_names])

  // the search on the laid out boxes: a ring on what it found and the rest dimmed — with the related boxes on, a ring
  // on what matched and the rest as they are
  const decorated = useMemo(() => {
    const q = searchQuery.toLowerCase()
    if (!searchQuery && !drawn) return nodes
    return nodes.map(n => {
      const raw = n.data?.raw as ResourceGraphNode | undefined
      if (!raw || isPeer(raw)) return n
      const hits = q && raw.group ? (raw.members ?? []).filter(m => m.toLowerCase().includes(q)).length : 0
      const found = drawn ? drawn.matched.has(n.id) : !!q && (raw.name.toLowerCase().includes(q) || hits > 0)
      const style = { ...n.style, boxShadow: found ? RING : undefined, opacity: drawn || !searchQuery || found ? 1 : colorMode === 'hc' ? 0.6 : 0.3 }
      return hits > 0
        ? { ...n, style, data: { ...n.data, label: withRows(groupLabel(raw, n.data?.icon as string, hits, colorMode), n.data?.rows as PortRow[] | undefined) } }
        : { ...n, style }
    })
  }, [nodes, searchQuery, drawn, colorMode])

  // a box let go: where it is stays with this layout
  const onNodeDragStop = useCallback((_: unknown, node: Node, dragged?: Node[]) => {
    for (const d of dragged && dragged.length > 0 ? dragged : [node]) layoutCache.setMoved(key, d.id, { x: d.position.x, y: d.position.y })
    setMovedCount(Object.keys(layoutCache.movedOf(key)).length)
  }, [key])
  const resetLayout = useCallback(() => {
    layoutCache.resetMoved(key)
    setMovedCount(0)
    setResets(n => n + 1)
  }, [key])

  return {
    nodes: decorated,
    edges,
    onNodesChange,
    onEdgesChange,
    layoutReady,
    selfLoops,
    routed,
    shown,
    // the boxes drawn and the ones that matched, when the related boxes are on
    related: drawn,
    canResetLayout: movedCount > 0,
    resetLayout,
    onNodeDragStop,
  }
}
