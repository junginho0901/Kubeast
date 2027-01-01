import { useState, useCallback, useEffect, useMemo, useRef, type SetStateAction } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  ReactFlow,
  type Edge,
  type Node,
  Controls,
  Background,
  MiniMap,
  BackgroundVariant,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Info, ShieldAlert } from '@/components/ui/icons'
import { api, isForbiddenError, ResourceGraphNode, type TrafficEnd, type TrafficLine, type TrafficResult } from '@/services/api'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useConfirm } from '@/services/confirm'
import { retryUnlessTimedOut } from '@/services/queryDefaults'
import NetworkPolicyCheckModal from '@/components/resource-detail/NetworkPolicyCheckModal'
import { useCluster } from '@/contexts/ClusterContext'
import { useAIContext } from '@/hooks/useAIContext'
import { failureText } from '@/utils/failureText'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { usePermission } from '@/hooks/usePermission'
import { buildResourceLink } from '@/utils/resourceLink'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'
import { keepSameRead } from '@/utils/keepSameRead'
import { storeWarningText } from '@/utils/storeWarningText'
import { baseColorMode, useColorMode } from '@/utils/colorMode'
import {
  ALL_EDGE_TYPES,
  edgeLabel,
  edgeStroke,
  edgeStyles,
  isIssueNode,
  nodeColor,
  type GroupBy,
} from './resource-graph/constants'
import { Glance } from './resource-graph/Glance'
import { useGlance } from './resource-graph/useGlance'
import { lineForKey } from './resource-graph/lineKey'
import { focusBoxBack, nodeForKey } from './resource-graph/nodeKey'
import { PodGroupList } from './resource-graph/PodGroupList'
import { ResourceGraphHeader } from './resource-graph/ResourceGraphHeader'
import { useResourceGraphLayout } from './resource-graph/useResourceGraphLayout'
import { graphTotals } from './resource-graph/counts'
import { TrafficControls } from './resource-graph/TrafficControls'
import { TrafficPanel } from './resource-graph/TrafficPanel'
import { FlowFilterBar } from './resource-graph/FlowFilterBar'
import { filterLines, flowFilterContext, parseChips } from './resource-graph/flowFilter'
import { RoutedEdge } from './resource-graph/RoutedEdge'
import { addressStep, MAX_ADDRESS_NAMESPACES, readAddress, writeAddress } from './resource-graph/graphAddress'
import { PathBar } from './resource-graph/PathBar'
import { pathTo, type PathStep } from './resource-graph/graphPath'
import { drawnGroupBy, groupKeyOf, serverGroupByOf } from './resource-graph/groupKey'
import { appLabels, groupText } from '@/utils/appNames'
import { TimingsPanel } from './resource-graph/TimingsPanel'
import { now, recordTiming } from './resource-graph/graphTimings'
import { isPeer, lineColorFor, metricsFailure, openableEnd, pickedLine, trafficParams, trafficSources, type GraphView, type LineCheck, type TrafficSource } from './resource-graph/traffic'
import { ActionButton } from '@/components/ui/ActionButton'
import HoverCard from '@/components/ui/HoverCard'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { Divider } from '@/components/ui/Divider'

const edgeTypes = { routed: RoutedEdge }

// focusLines: with a traffic line or a node hovered (or a line selected), its lines stay lit and the rest fade,
// so a line can be followed to its end.
function focusLines(nodes: Node[], edges: Edge[], focus: { edge?: string; node?: string } | null, highContrast: boolean): { nodes: Node[]; edges: Edge[] } {
  if (!focus) return { nodes, edges }
  const lit = new Set<string>()
  const litNodes = new Set<string>()
  // a line split by port (Traffic view) lights all its parts
  const lineOf = (e: Edge) => (e.data?.lineId as string | undefined) ?? e.id
  const focusLine = focus.edge ? lineOf(edges.find((e) => e.id === focus.edge) ?? ({ id: focus.edge } as Edge)) : undefined
  for (const e of edges) {
    if (focusLine ? lineOf(e) === focusLine : e.source === focus.node || e.target === focus.node) {
      lit.add(e.id)
      litNodes.add(e.source)
      litNodes.add(e.target)
    }
  }
  if (focus.node) litNodes.add(focus.node)
  if (lit.size === 0) return { nodes, edges }
  // High contrast keeps what is faded readable
  const faded = highContrast ? 0.6 : 0.3
  const fadedWords = 0.7 // the number on a faded line stays readable
  return {
    edges: edges.map((e) => (lit.has(e.id)
      ? { ...e, animated: !!e.data?.line && e.data?.state !== 'dropped', zIndex: 2 }
      : { ...e, style: { ...e.style, opacity: faded }, labelStyle: { ...e.labelStyle, opacity: fadedWords }, labelBgStyle: { ...e.labelBgStyle, fillOpacity: fadedWords } })),
    nodes: nodes.map((n) => (litNodes.has(n.id) || n.id.startsWith('group-') ? n : { ...n, style: { ...n.style, opacity: highContrast ? 0.6 : 0.35 } })),
  }
}

export default function ResourceGraph() {
  const { t } = useTranslation()
  const colorMode = baseColorMode(useColorMode())
  const { open: openDetail, target: drawerTarget } = useResourceDetail()
  // React Flow's control buttons and mini map name themselves in English unless given these
  const flowLabels = useMemo(() => ({
    // Controls puts this label on its panel, a div with no role, where ARIA allows no aria-label and a screen reader
    // drops it; left out, the panel has none and each of its buttons keeps its own
    'controls.ariaLabel': undefined,
    'controls.zoomIn.ariaLabel': t('resourceGraph.controls.zoomIn', 'Zoom in'),
    'controls.zoomOut.ariaLabel': t('resourceGraph.controls.zoomOut', 'Zoom out'),
    'controls.fitView.ariaLabel': t('resourceGraph.controls.fitView', 'Fit view'),
    'controls.interactive.ariaLabel': t('resourceGraph.controls.interactive', 'Toggle interactivity'),
    'minimap.ariaLabel': t('resourceGraph.controls.miniMap', 'Mini map'),
  }), [t])

  // State
  const [searchParams, setSearchParams] = useSearchParams()
  // The address holds the graph's choices (graphAddress.ts): read once as the page opens, then written whenever they
  // change, as a replace so Back does not step through them. Every write goes through patchAddress, which builds on the
  // address as the last write left it: React Router's functional form loses the first of two writes in one tick.
  const addressRef = useRef(searchParams)
  // the address as the router last gave it: only a change there replaces what the last write left in addressRef
  const routerSeen = useRef(searchParams.toString())
  if (routerSeen.current !== searchParams.toString()) {
    routerSeen.current = searchParams.toString()
    addressRef.current = searchParams
  }
  // what this page wrote and the router has not given back yet: an address that is none of them came from outside
  const ownWrites = useRef<string[]>([])
  const addressAdopted = useRef(searchParams.toString())
  const patchAddress = useCallback((change: (prev: URLSearchParams) => URLSearchParams) => {
    const next = change(addressRef.current)
    if (next.toString() === addressRef.current.toString()) return
    addressRef.current = next
    ownWrites.current.push(next.toString())
    setSearchParams(next, { replace: true })
  }, [setSearchParams])
  const [initial] = useState(() => readAddress(searchParams))
  // the flow filter chips, kept in the address (?flow=…, one per chip)
  const flowRaw = searchParams.getAll('flow').join('\n')
  const flowChips = useMemo(() => parseChips(flowRaw ? flowRaw.split('\n') : []), [flowRaw])
  const setFlowChips = useCallback((next: string[]) => {
    patchAddress((prev) => {
      const p = new URLSearchParams(prev)
      p.delete('flow')
      for (const c of next) p.append('flow', c)
      return p
    })
  }, [patchAddress])
  // null until the user picks: then the namespaces in ?namespace= (also the old topology links), else `default`.
  const [pickedNamespaces, setPickedNamespaces] = useState<Set<string> | null>(() => (initial.namespaces ? new Set(initial.namespaces) : null))
  // the address says more namespaces were chosen than it holds: said until the person picks
  const [namespacesNotKept, setNamespacesNotKept] = useState(initial.namespacesNotKept)
  const notKept = pickedNamespaces === null ? namespacesNotKept : undefined
  // closed on a narrow screen, where it would cover the graph
  const [legendOpen, setLegendOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 768)
  const [isNsDropdownOpen, setIsNsDropdownOpen] = useState(false)
  const [kindFilters, setKindFilters] = useState<Set<string>>(() => initial.kinds)
  const [edgeTypeFilters, setEdgeTypeFilters] = useState<Set<string>>(() => initial.edges)
  const [showFilters, setShowFilters] = useState(false)
  const [searchQuery, setSearchQuery] = useState(initial.q)
  const [groupBy, setGroupBy] = useState<GroupBy>(initial.groupBy)
  const [statusFilter, setStatusFilter] = useState<'all' | 'issues'>(initial.issues ? 'issues' : 'all')
  // Show related: Issues or the search keeps the boxes joined to what it found (related.ts)
  const [related, setRelated] = useState(initial.related)
  const [timingsOpen, setTimingsOpen] = useState(false)
  const flowInstance = useRef<{ fitView(options: { nodes: { id: string }[]; duration?: number; maxZoom?: number }): unknown } | null>(null)
  useEffect(() => {
    patchAddress((prev) => writeAddress(prev, {
      namespaces: pickedNamespaces ? [...pickedNamespaces] : null,
      namespacesNotKept: notKept,
      groupBy,
      issues: statusFilter === 'issues',
      q: searchQuery,
      related,
      kinds: kindFilters,
      edges: edgeTypeFilters,
    }))
  }, [patchAddress, pickedNamespaces, notKept, groupBy, statusFilter, searchQuery, related, kindFilters, edgeTypeFilters])
  // An address from outside while the page is open (a link in the drawer, the chat, the command window, Back or
  // Forward, a bookmark) is taken into the page's choices. The address this page wrote itself comes back once and is
  // let by, so the two never chase each other.
  const addressNow = searchParams.toString()
  useEffect(() => {
    const step = addressStep(ownWrites.current, addressAdopted.current, addressNow)
    ownWrites.current = step.own
    addressAdopted.current = step.adopted
    if (!step.adopt) return
    const a = readAddress(new URLSearchParams(addressNow))
    const sameSet = (x: Set<string> | null, y: Set<string> | null) => (x === null || y === null ? x === y : x.size === y.size && [...x].every((v) => y.has(v)))
    setPickedNamespaces((prev) => { const next = a.namespaces ? new Set(a.namespaces) : null; return sameSet(prev, next) ? prev : next })
    setNamespacesNotKept(a.namespacesNotKept)
    setGroupBy(a.groupBy)
    setStatusFilter(a.issues ? 'issues' : 'all')
    setSearchQuery(a.q)
    setRelated(a.related)
    setKindFilters((prev) => (sameSet(prev, a.kinds) ? prev : a.kinds))
    setEdgeTypeFilters((prev) => (sameSet(prev, a.edges) ? prev : a.edges))
  }, [addressNow])
  // Traffic lines (off until switched on): the sources this cluster has and the user may read
  const { currentCluster } = useCluster()
  const features = useClusterFeatures().data
  const { has } = usePermission()
  const prometheus = useQuery({
    queryKey: ['prometheus-status', currentCluster],
    queryFn: () => api.getPrometheusStatus(),
    enabled: features?.prometheus?.enabled === true,
    staleTime: 60_000,
    retry: false,
  })
  const prometheusAvailable = prometheus.data?.available === true
  const sources = useMemo(
    () => (has('resource.networkflow.read') ? trafficSources(features, currentCluster, prometheusAvailable) : []),
    [has, features, currentCluster, prometheusAvailable],
  )
  // a Prometheus that is set but did not answer keeps the switch, with its reason in the metrics sources' place
  const metricsDown = has('resource.networkflow.read') ? metricsFailure(features, prometheus.data, prometheus.error) : null
  const metricsDownText = metricsDown ? t('dashboard.prometheusNotAnswering', { defaultValue: 'Prometheus did not answer: {{reason}}', reason: metricsDown }) : undefined
  const [pickedView, setView] = useState<GraphView>('structure')
  const [pickedSource, setSource] = useState<TrafficSource | null>(null)
  const view: GraphView = sources.length > 0 || metricsDown ? pickedView : 'structure'
  const source = pickedSource && sources.includes(pickedSource) ? pickedSource : sources[0]
  const [selected, setSelected] = useState<{ id: string; line: TrafficLine } | null>(null)
  // the line pressed, or opened with Enter, to open the traffic panel, which Escape and its X give the focus back to
  const lineOpener = useRef<{ focus(): void } | null>(null)
  // the panel's title, which takes the focus once the panel an Enter opened is drawn (`focusPanel`, set by that Enter)
  const panelTitle = useRef<HTMLHeadingElement | null>(null)
  const focusPanel = useRef(false)
  // the box that opened the drawer with Enter, which closing the drawer gives the focus back to
  const boxOpener = useRef<{ focus(): void; isConnected: boolean } | null>(null)
  const closeLine = useCallback(() => setSelected(null), [])
  const [hoverEdge, setHoverEdge] = useState<string | null>(null)
  const [hoverNode, setHoverNode] = useState<string | null>(null)
  const [why, setWhy] = useState<LineCheck | null>(null)
  // pods of a large owner come as groups (resource_graph_groups.go): all of them drawn pod by pod, or some
  const [groupPods, setGroupPods] = useState(true)
  const [expanded, setExpanded] = useState<string[]>([])
  const [openGroup, setOpenGroup] = useState<ResourceGraphNode | null>(null)
  const confirm = useConfirm()

  // Data fetching
  const { data: namespaces, error: namespacesError } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
  })
  // the namespace list that could not be read leaves no namespace chosen and nothing read: the page says why (a refusal is the banner's)
  const namespacesFailed = namespacesError && !namespaces && !isForbiddenError(namespacesError) ? failureText(namespacesError) : null

  const selectedNamespaces = useMemo(
    () => pickedNamespaces ?? new Set(namespaces?.some((ns) => ns.name === 'default') ? ['default'] : []),
    [pickedNamespaces, namespaces],
  )
  const setSelectedNamespaces = useCallback(
    (next: SetStateAction<Set<string>>) => {
      setPickedNamespaces((prev) => (typeof next === 'function' ? next(prev ?? selectedNamespaces) : next))
    },
    [selectedNamespaces],
  )

  const nsArray = useMemo(() => {
    if (selectedNamespaces.size === 0) return undefined
    return [...selectedNamespaces]
  }, [selectedNamespaces])

  const hasSelection = selectedNamespaces.size > 0

  // the server gives each box's key and keeps a group of pods inside one, so every basis but a namespace is asked of it
  const serverGroupBy = serverGroupByOf(groupBy)
  // the graph stays while the same namespaces are grouped or expanded another way; other namespaces wait for their own
  const graphKey = ['resource-graph', nsArray, groupPods, serverGroupBy, expanded]
  const { data: graphData, isLoading, error: graphError, refetch: refetchGraph } = useQuery({
    queryKey: graphKey,
    // with the signal, choosing other namespaces or leaving the screen ends the request, which the server works on till then
    queryFn: async ({ signal }) => {
      const t0 = now()
      const read = await api.getResourceGraph(nsArray, { groupPods, groupBy: serverGroupBy, expand: expanded }, signal)
      recordTiming('read', now() - t0, { nodes: read.nodes?.length ?? 0, edges: read.edges?.length ?? 0 })
      // the answer keeps what it was asked with: it may still be on screen after another basis is chosen
      return { ...read, groupedBy: serverGroupBy }
    },
    enabled: hasSelection,
    placeholderData: keepSameRead(graphKey, [2, 3, 4]),
    retry: retryUnlessTimedOut(1),
  })
  const lastDrawn = useRef<GroupBy>('none')
  const drawnBy = drawnGroupBy(groupBy, graphData?.groupedBy, lastDrawn.current)
  lastDrawn.current = drawnBy
  const appNames = useMemo(() => appLabels(graphData?.group_names), [graphData])
  // the pods the graph holds: a group counts its members
  const podCounts = useMemo(() => {
    let pods = 0, groups = 0, apart = 0
    for (const n of graphData?.nodes ?? []) {
      if (n.kind !== 'Pod') continue
      if (n.group) {
        groups++
        pods += n.count ?? 0
      } else {
        apart++
        pods++
      }
    }
    return { pods, groups, apart }
  }, [graphData])
  const graphErrorCode = (graphError as { response?: { status?: number } } | null)?.response?.status
  // the server's own reason when it wrote one, not the client's "status code" text
  const graphErrorDetail = (graphError as { response?: { data?: { detail?: unknown } } } | null)?.response?.data?.detail
  const graphErrorReason = typeof graphErrorDetail === 'string' && graphErrorDetail.trim() ? graphErrorDetail.trim() : ''
  // a first read that was refused (403) or did not answer; a graph held from an earlier read stays on screen
  const graphRefused = !!graphError && !graphData && !!classifyReadFailure(graphError).refused
  // what the screen says when the graph could not be read and none is held; the floating chat is told the same
  const graphErrorText = graphError && !graphData
    ? graphRefused
      ? t('common.forbiddenEmpty', { resource: 'Resource Graph', defaultValue: 'You do not have permission to view {{resource}} in this cluster.' })
      : graphErrorCode && graphErrorReason
      ? t('common.loadErrorEmptyReason', { context: graphErrorCode === 429 ? '429' : '', resource: 'Resource Graph', code: graphErrorCode, reason: graphErrorReason, defaultValue: 'Could not load {{resource}} (server error {{code}}): {{reason}}' })
      : graphErrorCode
      ? t('common.loadErrorEmpty', { context: graphErrorCode === 429 ? '429' : '', resource: 'Resource Graph', code: graphErrorCode, defaultValue: 'Could not load {{resource}} (server error {{code}}).' })
      : t('common.loadErrorEmptyNetwork', { resource: 'Resource Graph', defaultValue: 'Could not load {{resource}} (no response from the server).' })
    : null
  const forbiddenKinds = graphData?.forbidden_kinds ?? []

  // Read once when switched on, and on refresh: a Relay read is recorded in the audit log.
  const trafficQuery = useQuery({
    queryKey: ['network-traffic', currentCluster, nsArray, source],
    queryFn: () => api.getNetworkTraffic(nsArray ?? [], trafficParams(source!)),
    enabled: view !== 'structure' && !!source && hasSelection,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
  const traffic = view !== 'structure' && trafficQuery.data?.available ? trafficQuery.data : undefined
  // the lines the chips let through (all of them with no chip)
  const graphNodes = graphData?.nodes
  const lines = useMemo(() => (traffic ? filterLines(traffic.lines, flowChips, graphNodes ?? []) : undefined), [traffic, flowChips, graphNodes])
  // the line picked, only while the answer on screen holds it
  const picked = pickedLine(selected, lines)
  const selectedLine = picked?.line ?? null
  const trafficError = trafficQuery.error as { response?: { status?: number; data?: { detail?: string; error?: string } }; message?: string } | null
  const trafficErrorText = trafficError ? trafficError.response?.data?.detail ?? trafficError.response?.data?.error ?? trafficError.message : undefined

  // 플로팅 AI 위젯용 스냅샷
  const { nodes: laidNodes, edges: laidEdges, onNodesChange, onEdgesChange, layoutReady, selfLoops, routed, shown, related: relatedDrawn, canResetLayout, resetLayout, onNodeDragStop } = useResourceGraphLayout({
    graphData,
    kindFilters,
    edgeTypeFilters,
    searchQuery,
    statusFilter,
    groupBy: drawnBy,
    view,
    traffic: lines,
    colorMode,
    cluster: currentCluster,
    related,
  })
  // Show related works while Issues or a search is on
  const relatedOn = related && (statusFilter === 'issues' || !!searchQuery)
  // the header and the floating chat count the same: the boxes and lines drawn of the graph's (graphTotals)
  const totals = useMemo(() => graphTotals(graphData), [graphData])

  // visible_items: 화면에 그려진 노드 중 (1) 검색·필터 통과 + (2) 문제 있는 것 우선,
  // 토큰 한도 안에서 30 개 cap. 사용자가 그래프에 보이는 박스에 대해 묻기 위함.
  const aiSnapshot = useMemo(() => {
    // the summary is cut at 300 letters: a long list of names would take the counts, the refused kinds or the error with it (the names are in the data)
    const names = nsArray?.join(', ')
    const nsSaid = names === undefined ? 'none selected' : names.length > 60 ? `${nsArray!.length} namespaces` : names
    if (graphErrorText) return { source: 'base' as const, summary: `resource graph · ${nsSaid} · ${graphErrorText}`, data: { filters: { namespaces: nsArray }, ...failureFields('', graphError) } }
    if (!graphData) return namespacesFailed ? { source: 'base' as const, summary: `resource graph · namespaces not read: ${namespacesFailed}`, data: failureFields('namespaces', namespacesError) } : null
    const totalNodes = totals.nodes
    const totalEdges = totals.edges
    const byKind: Record<string, number> = {}
    for (const n of graphData.nodes ?? []) {
      byKind[n.kind] = (byKind[n.kind] ?? 0) + (n.group ? n.count ?? 0 : 1)
    }

    // 사용자가 화면에서 적용 중인 필터를 그대로 LLM 컨텍스트에도 반영
    const allNodes = graphData.nodes ?? []
    const q = (searchQuery || '').trim().toLowerCase()
    // with Show related on, the boxes drawn: what matched and what its lines join (the layout hook holds both)
    const drawnRelated = relatedOn ? relatedDrawn : undefined
    const filteredNodes = drawnRelated ? allNodes.filter((n) => drawnRelated.ids.has(n.id)) : allNodes.filter((n) => {
      if (kindFilters.size > 0 && !kindFilters.has(n.kind)) return false
      if (q && !(n.name?.toLowerCase().includes(q) || n.namespace?.toLowerCase().includes(q) || n.members?.some((m) => m.toLowerCase().includes(q)))) return false
      if (statusFilter === 'issues' && !isIssueNode(n)) return false
      return true
    })

    // 문제 있는 노드(Issues 필터와 같은 상태)를 앞쪽으로 정렬 → 상위 30개; the boxes that matched come before the related ones
    const isProblem = (n: { status?: string; health?: string }) => isIssueNode(n)
    const rank = (n: ResourceGraphNode) => (drawnRelated && !drawnRelated.matched.has(n.id) ? 2 : 0) + (isProblem(n) ? 0 : 1)
    const sorted = [...filteredNodes].sort((a, b) => rank(a) - rank(b))
    const TOP_N = 30
    // the title of the box each one is drawn in (the namespace is on the row already)
    const boxOf = (n: ResourceGraphNode) => (drawnBy === 'none' || drawnBy === 'namespace' ? undefined : groupText(groupKeyOf(n, drawnBy, ''), drawnBy, appNames))
    const visibleItems = sorted.slice(0, TOP_N).map((n) => (n.group ? {
      kind: n.kind,
      box: boxOf(n),
      group: true,
      count: n.count,
      owner: n.ownerKind && n.ownerName ? `${n.ownerKind}/${n.ownerName}` : undefined,
      name: n.name,
      namespace: n.namespace || undefined,
      status: n.status,
      restarted: n.restarted || undefined,
      _link: n.ownerKind && n.ownerName ? buildResourceLink(n.ownerKind, n.namespace, n.ownerName) : undefined,
    } : {
      kind: n.kind,
      box: boxOf(n),
      name: n.name,
      namespace: n.namespace || undefined,
      status: n.status,
      health: n.health,
      ready: n.ready,
      _link: buildResourceLink(n.kind, n.namespace, n.name),
    }))
    const problematicCount = filteredNodes.filter(isProblem).length
    // the page's notice in the floating chat: a kind left out because the cluster refuses it is not a kind with no objects
    const refusedKinds = graphData.forbidden_kinds ?? []

    return {
      source: 'base' as const,
      summary: `resource graph · ${nsSaid}${notKept ? ` · the link had ${notKept} namespaces chosen, which it does not keep` : ''} · nodes: ${shown.nodes} of ${totalNodes}, edges: ${shown.edges} of ${totalEdges} shown${problematicCount > 0 ? `, problem ${problematicCount}` : ''}${drawnRelated ? `, matched ${drawnRelated.counts.matched}, shown with related ${drawnRelated.counts.shown}` : ''}${refusedKinds.length ? ` · kinds without permission to view: ${refusedKinds.join(', ')}` : ''}`,
      data: {
        forbidden_kinds: refusedKinds.length ? refusedKinds : undefined,
        link_namespaces_not_kept: notKept,
        filters: {
          namespaces: nsArray,
          kind_filters: Array.from(kindFilters),
          edge_type_filters: Array.from(edgeTypeFilters),
          search: searchQuery || undefined,
          group_by: drawnBy,
          status_filter: statusFilter,
          related: relatedOn || undefined,
          ...(traffic ? flowFilterContext(flowChips) : {}),
        },
        stats: { total_nodes: totalNodes, total_edges: totalEdges, shown_nodes: shown.nodes, shown_edges: shown.edges, by_kind: byKind, filtered_total: filteredNodes.length, problematic: problematicCount, pod_groups: podCounts.groups || undefined },
        visible_items: visibleItems,
        // the traffic lines on screen, counted only: the AI reads flows itself (network_flows)
        traffic: traffic ? { view, source, lines: traffic.lines.length, dropped_lines: traffic.lines.filter((l) => l.dropped > 0).length, truncated: traffic.truncated || undefined, store_warnings: traffic.warnings } : undefined,
        // the metrics sources are left out: the cluster's Prometheus is set but did not answer, for this reason
        prometheus_not_answering: metricsDown ?? undefined,
      },
    }
  }, [graphData, graphError, graphErrorText, namespacesFailed, namespacesError, nsArray, kindFilters, edgeTypeFilters, searchQuery, statusFilter, relatedOn, relatedDrawn, traffic, flowChips, view, source, podCounts, totals, shown, metricsDown, notKept, drawnBy, appNames])

  useAIContext(aiSnapshot, [aiSnapshot])
  // the box whose drawer is open: in the Traffic view it keeps its lines lit (a stand-in by the end it stands for), in
  // every view it has a ring
  const drawerNode = useMemo(() => {
    if (!drawerTarget) return undefined
    const t = drawerTarget
    return laidNodes.find((n) => {
      const raw = n.data?.raw as ResourceGraphNode | undefined
      if (!raw) return false
      if (isPeer(raw)) return raw.end.kind === t.kind && raw.end.name === t.name && raw.end.namespace === t.namespace
      return raw.kind === t.kind && raw.name === t.name && (raw.namespace || undefined) === (t.namespace || undefined)
    })?.id
  }, [drawerTarget, laidNodes])
  const focus = !routed ? null
    : hoverEdge ? { edge: hoverEdge }
      : hoverNode ? { node: hoverNode }
        : picked ? { edge: picked.id }
          : drawerNode ? { node: drawerNode } : null
  const { nodes: focused, edges } = useMemo(() => focusLines(laidNodes, laidEdges, focus, colorMode === 'hc'), [laidNodes, laidEdges, focus?.edge, focus?.node, colorMode]) // eslint-disable-line react-hooks/exhaustive-deps
  // the box the drawer shows has a ring, also with no lines on screen (the structure view)
  const nodes = useMemo(
    () => (drawerNode ? focused.map((n) => (n.id === drawerNode ? { ...n, style: { ...n.style, boxShadow: '0 0 0 3px var(--color-primary-bright)' } } : n)) : focused),
    [focused, drawerNode],
  )
  // the path of that object, from its group down: a step opens that object and brings its box into view
  const graphPath = useMemo(
    () => (drawerTarget && graphData ? pathTo(drawerTarget, graphData.nodes ?? [], graphData.edges ?? [], drawnBy, appNames) : null),
    [drawerTarget, graphData, drawnBy, appNames],
  )
  const openPathStep = useCallback((step: PathStep) => {
    openDetail({ kind: step.kind, name: step.name, namespace: step.namespace || undefined })
    if (step.id) void flowInstance.current?.fitView({ nodes: [{ id: step.id }], duration: 300, maxZoom: 1 })
  }, [openDetail])
  const glance = useGlance(nodes)

  // Interactions
  const openEnd = useCallback((e: TrafficEnd) => {
    if (openableEnd(e)) openDetail({ kind: e.kind, name: e.name, namespace: e.namespace })
  }, [openDetail])

  // what a box opens, pressed or on Enter: a peer's drawer, a group's pods window, else the object's drawer
  const openNode = useCallback((raw: ResourceGraphNode): 'drawer' | 'group' | null => {
    if (isPeer(raw)) {
      if (!openableEnd(raw.end)) return null
      openEnd(raw.end)
      return 'drawer'
    }
    if (raw.group) {
      setOpenGroup(raw)
      return 'group'
    }
    openDetail({ kind: raw.kind, name: raw.name, namespace: raw.namespace })
    return 'drawer'
  }, [openDetail, openEnd])

  const onNodeClick = useCallback((_: React.MouseEvent, node: Node) => {
    const raw = node.data?.raw as ResourceGraphNode | undefined
    if (raw) openNode(raw)
  }, [openNode])

  // Enter on a box with the keyboard focus opens what a press does; the group window gives the focus back to the box
  // itself (ModalOverlay), and the drawer's close does through `boxOpener`
  const onNodeKey = useCallback((e: React.KeyboardEvent) => {
    const hit = nodeForKey({ key: e.key, isComposing: e.nativeEvent.isComposing, target: e.target }, nodes)
    if (hit) boxOpener.current = openNode(hit.raw) === 'drawer' ? hit.element : null
  }, [nodes, openNode])
  const drawerOpen = !!drawerTarget
  useEffect(() => {
    if (drawerOpen) return
    focusBoxBack(document, boxOpener.current)
    boxOpener.current = null
  }, [drawerOpen])

  const onEdgeClick = useCallback((e: React.MouseEvent, edge: Edge) => {
    const line = edge.data?.line as TrafficLine | undefined
    if (!line) return
    const pressed = e.currentTarget
    lineOpener.current = pressed instanceof SVGElement || pressed instanceof HTMLElement ? pressed : null
    setSelected({ id: edge.id, line })
  }, [])

  // Enter on a line with the keyboard focus opens its panel as a press does, with the focus on the panel's title, and
  // Escape or the panel's X gives the focus back to the line
  const onLineKey = useCallback((e: React.KeyboardEvent) => {
    const hit = lineForKey({ key: e.key, isComposing: e.nativeEvent.isComposing, target: e.target }, edges)
    if (!hit) return
    lineOpener.current = hit.element
    focusPanel.current = true
    setSelected({ id: hit.id, line: hit.line })
  }, [edges])
  useEffect(() => {
    if (!focusPanel.current) return
    focusPanel.current = false
    panelTitle.current?.focus()
  }, [selected])
  const onGraphKey = useCallback((e: React.KeyboardEvent) => {
    onLineKey(e)
    onNodeKey(e)
  }, [onLineKey, onNodeKey])

  const onEdgeMouseEnter = useCallback((_: React.MouseEvent, edge: Edge) => {
    if (edge.data?.line) setHoverEdge(edge.id)
  }, [])
  const onEdgeMouseLeave = useCallback(() => setHoverEdge(null), [])

  const { onNodeMouseEnter: glanceEnter, onNodeMouseLeave: glanceLeave } = glance
  const onNodeMouseEnter = useCallback((e: React.MouseEvent, node: Node) => {
    setHoverNode(node.id)
    glanceEnter(e, node)
  }, [glanceEnter])

  const onNodeMouseLeave = useCallback(() => {
    glanceLeave()
    setHoverNode(null)
  }, [glanceLeave])

  const setGrouping = useCallback(async (on: boolean) => {
    if (on) {
      setGroupPods(true)
      setExpanded([])
      return
    }
    // every pod a box: past a few thousand the layout takes long, said once
    if (podCounts.pods > 2000 && !(await confirm({
      title: t('resourceGraph.group.expandAllTitle', 'Draw every pod'),
      message: t('resourceGraph.group.expandAllMessage', { defaultValue: 'Pods the graph will draw one by one: {{n}}. This can be slow.', n: podCounts.pods }),
      confirmLabel: t('resourceGraph.group.expandAllConfirm', 'Draw them'),
    }))) return
    setGroupPods(false)
  }, [confirm, podCounts.pods, t])

  const nodeCount = totals.nodes

  return (
    <div className="flex flex-col" style={{ height: 'calc(100vh - var(--spacing) * 16 - var(--app-bar-h, 0px))' }}>
      <ResourceGraphHeader
        shown={shown}
        totals={totals}
        trafficLineCount={lines?.length}
        namespaces={namespaces}
        selectedNamespaces={selectedNamespaces}
        setSelectedNamespaces={setSelectedNamespaces}
        isNsDropdownOpen={isNsDropdownOpen}
        setIsNsDropdownOpen={setIsNsDropdownOpen}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        groupBy={groupBy}
        setGroupBy={setGroupBy}
        statusFilter={statusFilter}
        setStatusFilter={setStatusFilter}
        showFilters={showFilters}
        setShowFilters={setShowFilters}
        kindFilters={kindFilters}
        setKindFilters={setKindFilters}
        edgeTypeFilters={edgeTypeFilters}
        setEdgeTypeFilters={setEdgeTypeFilters}
        podCounts={podCounts}
        groupPods={groupPods && expanded.length === 0 ? 'grouped' : groupPods ? 'some' : 'all'}
        setGroupPods={(on) => void setGrouping(on)}
        expandedGroups={groupPods ? expanded.length : 0}
        collapseGroups={() => setExpanded([])}
        related={related}
        setRelated={setRelated}
        relatedCounts={relatedOn ? relatedDrawn?.counts : undefined}
        canResetLayout={canResetLayout}
        resetLayout={resetLayout}
        timingsOpen={timingsOpen}
        toggleTimings={() => setTimingsOpen((v) => !v)}
        extra={(sources.length > 0 && source) || metricsDown ? (
          <TrafficControls
            view={view}
            setView={(v) => { setView(v); setSelected(null) }}
            sources={sources}
            source={source}
            setSource={(s) => { setSource(s); setSelected(null) }}
            metricsFailure={metricsDown}
            onRefresh={() => {
              setSelected(null)
              if (source) void trafficQuery.refetch()
              if (metricsDown) void prometheus.refetch()
            }}
            fetching={trafficQuery.isFetching || prometheus.isFetching}
          />
        ) : undefined}
      />

      {notKept !== undefined && (
        <p role="status" className="px-4 py-1 text-sm text-fg-warning-contrast" data-testid="resource-graph-namespaces-not-kept">
          {t('resourceGraph.namespacesNotKept', { chosen: notKept, max: MAX_ADDRESS_NAMESPACES })}
        </p>
      )}

      {hasSelection && view !== 'structure' && source && (
        <FlowFilterBar chips={flowChips.map((c) => c.text)} setChips={setFlowChips} />
      )}

      {graphPath && graphPath.steps.length > 0 && <PathBar path={graphPath} onOpen={openPathStep} />}

      {/* Graph */}
      <div className="flex-1 relative" style={{ minHeight: 0 }}>
        {timingsOpen && <TimingsPanel onClose={() => setTimingsOpen(false)} />}
        {!hasSelection ? (
          <div className="w-full h-full flex flex-col items-center justify-center text-fg-neutral-muted">
            <div className="w-full max-w-lg px-5 py-6 text-center">
              <div className="text-6xl mb-6 opacity-30">🔗</div>
              <h2 className="text-screen-title text-fg-neutral mb-3">{t('resourceGraph.title', 'Resource Graph')}</h2>
              <p className="text-sm text-fg-neutral-muted mb-6 leading-relaxed">
                {t('resourceGraph.emptyDesc1')}<br />
                {t('resourceGraph.emptyDesc2')}<br />
                {t('resourceGraph.emptyDesc3')}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8 text-xs">
                <div className="p-3 border-t border-stroke-neutral-muted">
                  <div className="text-lg mb-1">📊</div>
                  <div className="text-fg-neutral font-medium">{t('resourceGraph.featureGroupingTitle')}</div>
                  <div className="text-fg-neutral-subtle mt-1 whitespace-pre-line">{t('resourceGraph.featureGroupingDesc')}</div>
                </div>
                <div className="p-3 border-t border-stroke-neutral-muted">
                  <div className="text-lg mb-1">🔍</div>
                  <div className="text-fg-neutral font-medium">{t('resourceGraph.featureFilteringTitle')}</div>
                  <div className="text-fg-neutral-subtle mt-1 whitespace-pre-line">{t('resourceGraph.featureFilteringDesc')}</div>
                </div>
                <div className="p-3 border-t border-stroke-neutral-muted">
                  <div className="text-lg mb-1">👆</div>
                  <div className="text-fg-neutral font-medium">{t('resourceGraph.featureInteractionTitle')}</div>
                  <div className="text-fg-neutral-subtle mt-1 whitespace-pre-line">{t('resourceGraph.featureInteractionDesc')}</div>
                </div>
              </div>
              {namespacesFailed && (
                <p className="mb-3 text-sm text-fg-critical break-words" data-testid="resource-graph-namespaces-failed">
                  {t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: namespacesFailed })}
                </p>
              )}
              <p className="text-sm text-fg-neutral-subtle">
                {t('resourceGraph.selectNamespaceHint')}
              </p>
            </div>
          </div>
        ) : graphError && !graphData ? (
          <ResultSection
            size="large"
            className="h-full justify-center"
            data-testid={graphRefused ? 'resource-graph-refused' : 'resource-graph-error'}
            icon={<Info />}
            title={graphErrorText}
            action={
              <ActionButton onClick={() => void refetchGraph()}>
                {t('common.retry', { defaultValue: 'Retry' })}
              </ActionButton>
            }
          />
        ) : isLoading || !layoutReady || (view !== 'structure' && trafficQuery.isLoading) ? (
          <LoadingSection className="h-full justify-center" />
        ) : relatedOn && relatedDrawn && relatedDrawn.counts.matched === 0 ? (
          <ResultSection size="large" className="h-full justify-center" data-testid="related-none" icon={<Info />} title={t('resourceGraph.noMatch', 'Nothing matched, so there is nothing to show with related boxes.')} />
        ) : view === 'traffic' && nodes.length === 0 ? (
          <ResultSection
            size="large"
            className="h-full justify-center"
            data-testid="traffic-empty"
            icon={<Info />}
            title={trafficErrorText
              ? trafficErrorText
              : !source && metricsDownText
                ? metricsDownText
                : trafficQuery.data && !trafficQuery.data.available
                  ? t(`resourceGraph.traffic.unavailable.${trafficQuery.data.reason}`, unavailableText[trafficQuery.data.reason ?? 'no_metrics'])
                  : t('resourceGraph.traffic.none', 'No traffic between these namespaces’ workloads in what was read.')}
          />
        ) : nodeCount === 0 ? (
          <ResultSection size="large" className="h-full justify-center" icon={<Info />} title={t('resourceGraph.noData', 'No resources found.')} />
        ) : (
          <div style={{ width: '100%', height: '100%' }} className="[&_.react-flow\_\_attribution]:hidden!">
            <ReactFlow
              // routed lines do not use the side handles: hidden, so no dot suggests a line ends there
              className={routed ? '[&_[data-handlepos]]:opacity-0!' : undefined}
              nodes={nodes}
              edges={edges}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onNodeDragStop={onNodeDragStop}
              onInit={(instance) => { flowInstance.current = instance }}
              onNodeClick={onNodeClick}
              onEdgeClick={onEdgeClick}
              onEdgeMouseEnter={onEdgeMouseEnter}
              onEdgeMouseLeave={onEdgeMouseLeave}
              edgeTypes={edgeTypes}
              nodesDraggable={!routed}
              onNodeMouseEnter={onNodeMouseEnter}
              onNodeMouseLeave={onNodeMouseLeave}
              // on React Flow's own box: a box with the keyboard focus shows its glance
              onFocus={glance.onFocus}
              onBlur={glance.onBlur}
              onKeyDown={onGraphKey}
              fitView
              // with lines on screen, room for the status box above and the open legend on the left, so they cover no box
              // room at the bottom for the zoom buttons, and from 768 to 1279px for the small map, so neither lies over a box
              fitViewOptions={{ padding: { top: routed ? '64px' : 0.2, right: routed ? 0.1 : 0.2, bottom: typeof window !== 'undefined' && window.innerWidth >= 768 && window.innerWidth < 1280 ? '176px' : '64px', left: legendOpen && (routed || (typeof window !== 'undefined' && window.innerWidth < 1280)) ? '180px' : routed ? 0.1 : 0.2 } }}
              minZoom={0.05}
              maxZoom={2}
              ariaLabelConfig={flowLabels}
            >
              <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="var(--color-slate-700)" />
              {/* bottom centre: the legend holds the bottom-left corner and the traffic panel the right edge */}
              <Controls position="bottom-center" orientation="horizontal" className="overflow-hidden rounded-full! px-1! border! border-stroke-neutral-weak! bg-bg-layer-default! [&>button]:bg-bg-layer-default! [&>button]:border-stroke-neutral-muted! [&>button]:text-fg-neutral! [&>button:hover]:bg-bg-neutral-weak!" />
              <MiniMap
                className="max-md:hidden!"
                nodeColor={node => {
                  const raw = node.data?.raw as ResourceGraphNode | undefined
                  return raw ? nodeColor(raw, colorMode) :'var(--color-slate-500)'
                }}
                maskColor="color-mix(in srgb, var(--color-slate-900) 70%, transparent)"
                style={{ background: 'var(--color-slate-800)', border: '1px solid var(--color-hairline)', borderRadius: 'var(--radius-xl)' }}
              />
            </ReactFlow>
          </div>
        )}

        {hasSelection && forbiddenKinds.length > 0 && (
          <HoverCard
            interactive
            x={0}
            y={12}
            style={{ left: '50%' }}
            className="!z-10 -translate-x-1/2 flex items-center gap-2 w-max max-w-[calc(100%-24px)] px-3 py-1.5 text-fg-warning-contrast break-words shadow-sm"
            data-testid="resource-graph-forbidden"
          >
            <ShieldAlert className="h-4 w-4 shrink-0 text-fg-warning-contrast" />
            {t('common.forbiddenEmpty', { resource: forbiddenKinds.join(', '), defaultValue: 'You do not have permission to view {{resource}} in this cluster.' })}
          </HoverCard>
        )}

        {/* Traffic: what was read and what the lines leave out */}
        {hasSelection && view !== 'structure' && !trafficQuery.isLoading && (view === 'both' || nodes.length > 0) && (
          <TrafficStatus
            error={trafficErrorText ?? (source ? undefined : metricsDownText)}
            result={trafficQuery.data}
            selfLoops={selfLoops}
          />
        )}

        {selectedLine && traffic && (
          <TrafficPanel line={selectedLine} result={traffic} opener={lineOpener} titleRef={panelTitle} onClose={closeLine} onWhy={setWhy} onOpen={openEnd} />
        )}
        {why && <NetworkPolicyCheckModal self={why.self} selfName={why.selfName} namespace={why.namespace} initial={why.initial} onClose={() => setWhy(null)} />}
        {openGroup && (
          <PodGroupList
            group={openGroup}
            onClose={() => setOpenGroup(null)}
            onExpand={(id) => {
              setExpanded((prev) => (prev.includes(id) ? prev : [...prev, id]))
              setOpenGroup(null)
            }}
            onOpen={(target) => {
              setOpenGroup(null)
              openDetail(target)
            }}
          />
        )}

        {/* Glance */}
        <Glance node={glance.shown?.node ?? null} groupBy={drawnBy} appNames={appNames} apps={graphData?.group_names} position={glance.shown ?? { x: 0, y: 0 }} {...glance.tip} />

        {/* Legend (bottom left) — only with a graph on screen (the empty state
            has nothing to decode and the panel overlapped its cards at 1024px),
            and collapsible to a single line */}
        {(graphData?.nodes?.length ?? 0) > 0 && (
        <HoverCard interactive className="!z-10 bottom-4 left-4 p-3 text-xs space-y-1.5 z-10 max-h-[calc(100%-32px)] overflow-y-auto">
          <ActionButton
            variant="ghost"
            size="tiny"
            onClick={() => setLegendOpen((v) => !v)}
            className="w-full min-h-7 justify-between gap-3 px-0!"
            aria-expanded={legendOpen}
          >
            <span>{t('resourceGraph.legend', 'Legend')}</span>
            <span>{legendOpen ? '−' : '+'}</span>
          </ActionButton>
          {legendOpen && view !== 'traffic' && ALL_EDGE_TYPES.filter(type => edgeTypeFilters.has(type)).slice(0, 7).map(type => {
            const style = edgeStyles[type]
            const stroke = edgeStroke(type, colorMode)
            return (
              <div key={type} className="flex items-center gap-2">
                <svg width="24" height="8" className="shrink-0">
                  <line x1="0" y1="4" x2="20" y2="4" stroke={stroke} strokeWidth="2" strokeDasharray={style.strokeDasharray || ''} />
                  <polygon points="20,1 24,4 20,7" fill={stroke} />
                </svg>
                <span className="text-fg-neutral-muted">{edgeLabel(type, (k, f) => t(k, f))}</span>
              </div>
            )
          })}
          {legendOpen && traffic && (
          <div className="mt-1.5 space-y-1" data-testid="traffic-legend">
            <Divider className="mb-1.5" />
            {(['allowed', 'mixed', 'dropped'] as const).map((st) => (
              <div key={st} className="flex items-center gap-2">
                <svg width="24" height="8" className="shrink-0">
                  <line x1="0" y1="4" x2="20" y2="4" stroke={lineColorFor(st, colorMode)} strokeWidth="2.5" strokeDasharray={st === 'dropped' ? '6 4' : ''} />
                  <polygon points="20,1 24,4 20,7" fill={lineColorFor(st, colorMode)} />
                </svg>
                <span className="text-fg-neutral-muted">{t(`resourceGraph.traffic.legend.${st}`, legendText[st])}</span>
              </div>
            ))}
            <div className="flex items-center gap-2">
              <span className="w-3 h-3 rounded-sm border-2 border-dashed border-stroke-neutral-contrast" />
              <span className="text-fg-neutral-muted">{t('resourceGraph.traffic.legend.peer', 'not in this graph')}</span>
            </div>
            <div className="text-fg-neutral-subtle max-w-[160px]">
              {traffic.source === 'relay'
                ? t('resourceGraph.traffic.legend.unitRelay', 'port · number of flows')
                : t('resourceGraph.traffic.legend.unitMetrics', 'number = TCP connections · ✕ dropped packets')}
            </div>
          </div>
          )}
          {legendOpen && (
          <div className="mt-1.5 space-y-1">
            <Divider className="mb-1.5" />
            {podCounts.groups > 0 && (
              <div className="flex items-center gap-2" data-testid="legend-group">
                <span className="flex w-3 flex-wrap gap-px">{[0, 1, 2, 3].map((i) => <span key={i} className="block h-[3px] w-[5px] bg-bg-positive-solid" />)}</span>
                <span className="text-fg-neutral-muted max-w-[160px]">{t('resourceGraph.group.legend', 'Pod group (healthy, same lines)')}</span>
              </div>
            )}
            <div className="flex items-center gap-2">
              <span className="w-3 h-3 rounded-sm border-2 border-stroke-positive-solid" />
              <span className="text-fg-neutral-muted">{t('resourceGraph.legendRunning', 'Running / Active')}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-3 h-3 rounded-sm border-2 border-stroke-warning-solid" />
              <span className="text-fg-neutral-muted">{t('resourceGraph.legendPending', 'Pending / Warning')}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-3 h-3 rounded-sm border-2 border-stroke-critical-solid" />
              <span className="text-fg-neutral-muted">{t('resourceGraph.legendFailed', 'Failed / Error')}</span>
            </div>
          </div>
          )}
        </HoverCard>
        )}
      </div>
    </div>
  )
}

const unavailableText: Record<string, string> = {
  no_prometheus: 'This cluster has no Prometheus Kubeast can read.',
  no_metrics: "The cluster's Prometheus has no Hubble TCP or drop metric. See the cluster requirements (Hubble metrics).",
  no_context_labels: "The cluster's Hubble metrics have no pod or workload labels. See the cluster requirements (Hubble metrics).",
}

const legendText = { allowed: 'allowed', mixed: 'partly dropped', dropped: 'dropped' }

// TrafficStatus says what the lines come from and what they leave out.
function TrafficStatus({ error, result, selfLoops }: { error?: string; result?: TrafficResult; selfLoops: number }) {
  const { t } = useTranslation()
  const lines: { key: string; text: string; warn?: boolean }[] = []
  if (error) lines.push({ key: 'error', text: error, warn: true })
  else if (result && !result.available) lines.push({ key: 'unavailable', text: t(`resourceGraph.traffic.unavailable.${result.reason}`, unavailableText[result.reason ?? 'no_metrics']), warn: true })
  else if (result) {
    lines.push({
      key: 'source',
      text: result.source === 'metrics'
        ? t('resourceGraph.traffic.statusMetrics', { defaultValue: '{{lines}} lines from the Hubble metrics (last {{w}})', lines: result.lines.length, count: result.lines.length, w: result.range })
        : result.provider === 'calico'
          ? t('resourceGraph.traffic.statusCalico', { defaultValue: "{{lines}} lines from {{flows}} recent flow records of Calico's Whisker, counted in packets (last {{w}})", lines: result.lines.length, count: result.lines.length, flows: result.flows ?? 0, w: result.since })
          : t('resourceGraph.traffic.statusRelay', { defaultValue: '{{lines}} lines from {{flows}} recent flows of the Hubble Relay (last {{w}})', lines: result.lines.length, count: result.lines.length, flows: result.flows ?? 0, w: result.since }),
    })
    if (result.truncated) lines.push({ key: 'truncated', text: t('resourceGraph.traffic.truncated', 'Only the latest flows the Relay returned: older traffic is not drawn.'), warn: true })
    if (result.lines_truncated) lines.push({ key: 'lines', text: t('resourceGraph.traffic.linesTruncated', 'Only the busiest 300 lines are drawn.'), warn: true })
    if ((result.unplaced_drops ?? 0) > 0) lines.push({ key: 'unplaced', text: t('resourceGraph.traffic.unplacedDrops', { defaultValue: '{{n}} drops in the cluster (last {{w}}) name no pod at either end, so they are in no line.', n: result.unplaced_drops, count: result.unplaced_drops, w: result.range }), warn: true })
    for (const w of result.warnings ?? []) lines.push({ key: w, text: storeWarningText(t, w), warn: true })
    for (const n of result.notes ?? []) lines.push({ key: n, text: t(`resourceGraph.traffic.note.${n}`, noteText[n] ?? n), warn: n !== 'counted_at_both_ends' })
    if ((result.lost_events ?? 0) > 0) lines.push({ key: 'lost', text: t('netflows.lost', { defaultValue: 'Hubble reported {{n}} lost events: some flows may be missing.', n: result.lost_events, count: result.lost_events }), warn: true })
    if (result.redacted) lines.push({ key: 'redacted', text: t('resourceGraph.traffic.redacted', 'Peers outside your namespaces show their namespace only.') })
    if (selfLoops > 0) lines.push({ key: 'self', text: t('resourceGraph.traffic.selfLoops', { defaultValue: '{{n}} lines inside one workload are not drawn.', n: selfLoops, count: selfLoops }) })
  }
  if (lines.length === 0) return null
  return (
    <HoverCard interactive x={12} y={12} className="!z-10 w-max max-w-[min(28rem,calc(100%-24px))] px-3 py-2 space-y-0.5 break-words shadow-sm" data-testid="traffic-status">
      {lines.map((l) => <p key={l.key} className={l.warn ? 'text-fg-warning-contrast' : 'text-fg-neutral'} data-testid={`traffic-status-${l.key}`}>{l.text}</p>)}
    </HoverCard>
  )
}

const noteText: Record<string, string> = {
  no_tcp_metric: "The cluster's Hubble TCP metric is missing or has no workload labels: only drops are drawn.",
  no_drop_metric: "The cluster's Hubble drop metric is missing or has no workload labels: drops are not drawn.",
  counted_at_both_ends: 'The metric has no traffic_direction label: a connection seen at both ends counts twice.',
  pods_only_no_outside: "The metric names pods only and cannot tell a Service's address from one outside the pods: connections leaving towards an unnamed address are not drawn.",
  drop_peer_unnamed: 'The drop metric names one side of a drop only — the pod on the node that saw it (Retina without remote context) — so the other side is shown as not named, not as outside the pods.',
}
