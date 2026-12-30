import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Node } from '@xyflow/react'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import { fakeDocument } from '@/testing/fakeDocument'

// The Resource Graph page and its address: what it opens with, what it writes as a person chooses, the related boxes,
// the path of the box the drawer shows and the groups folded again.
const g = vi.hoisted(() => ({
  params: new URLSearchParams(),
  writes: [] as { params: string; options: unknown }[],
  target: null as unknown,
  related: undefined as unknown,
  nodes: [] as unknown[],
  traffic: undefined as unknown,
  layers: [] as unknown[],
  answered: undefined as string | undefined,
  layoutBasis: undefined as unknown,
}))
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-router-dom', () => ({
  // the router's own params stay as they were: a write has not come back yet when the next one is made
  useSearchParams: () => [g.params, (next: URLSearchParams, options: unknown) => { g.writes.push({ params: next.toString(), options }) }],
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const graph = {
  nodes: [
    { id: 'Deployment/shop/api', kind: 'Deployment', name: 'api', namespace: 'shop', status: 'Available' },
    { id: 'ReplicaSet/shop/api-7c', kind: 'ReplicaSet', name: 'api-7c', namespace: 'shop', status: 'Running' },
    { id: 'Pod/shop/api-7c-x2k', kind: 'Pod', name: 'api-7c-x2k', namespace: 'shop', status: 'Running' },
  ],
  edges: [
    { source: 'Deployment/shop/api', target: 'ReplicaSet/shop/api-7c', type: 'owns' },
    { source: 'ReplicaSet/shop/api-7c', target: 'Pod/shop/api-7c-x2k', type: 'owns' },
  ],
}
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => ({
    data: queryKey[0] === 'namespaces' ? [{ name: 'default' }, { name: 'shop' }] : queryKey[0] === 'resource-graph' ? (g.answered ? { ...graph, groupedBy: g.answered } : graph) : queryKey[0] === 'network-traffic' ? g.traffic : queryKey[0] === 'prometheus-status' && g.traffic ? { available: true } : undefined,
    isLoading: false, isFetching: false, error: null, refetch: async () => ({}),
  }),
}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { g.layers.push(input) } }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: g.traffic ? { prometheus: { enabled: true } } : {} }), prometheusNotAnswering: () => null }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => !!g.traffic }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: g.target }) }))
vi.mock('@/components/resource-detail/NetworkPolicyCheckModal', () => ({ default: () => null }))
vi.mock('@xyflow/react', () => ({
  ReactFlow: function ReactFlow() { return null },
  Controls: () => null, Background: () => null, MiniMap: () => null, BackgroundVariant: { Dots: 'dots' },
  Handle: () => null, Position: {}, BaseEdge: () => null, EdgeLabelRenderer: () => null,
}))
vi.mock('./resource-graph/useResourceGraphLayout', () => ({
  useResourceGraphLayout: ({ groupBy }: { groupBy: unknown }) => ((g.layoutBasis = groupBy), { nodes: g.nodes, edges: [], onNodesChange: () => {}, onEdgesChange: () => {}, layoutReady: true, selfLoops: 0, routed: false, shown: { nodes: 3, edges: 2 }, related: g.related, canResetLayout: false, resetLayout: () => {}, onNodeDragStop: () => {} }),
}))

import ResourceGraph from './ResourceGraph'
import { PathBar } from './resource-graph/PathBar'
import { PodGroupList } from './resource-graph/PodGroupList'
import { Glance } from './resource-graph/Glance'
import { ResourceGraphHeader } from './resource-graph/ResourceGraphHeader'

const { install } = fakeDocument()
beforeEach(() => {
  install()
  g.params = new URLSearchParams()
  g.writes = []
  g.target = null
  g.related = undefined
  g.nodes = []
  g.traffic = undefined
  g.layers = []
  g.answered = undefined
  g.layoutBasis = undefined
})
afterEach(() => { fakeUnmount() })

type Props = Record<string, ReturnType<typeof JSON.parse>>
const page = () => fakeRender(() => ResourceGraph())
const header = (tree: unknown) => elementsOf(tree, (_p, type) => type === ResourceGraphHeader)[0].props as Props
const flow = (tree: unknown) => elementsOf(tree, (_p, type) => typeof type === 'function' && type.name === 'ReactFlow')[0].props as Props

describe('traffic lines from a store that holds several clusters', () => {
  it('say so beside the lines and to the chat', () => {
    g.params = new URLSearchParams('namespace=shop')
    g.traffic = { available: true, source: 'metrics', namespaces: ['shop'], range: '1h0m0s', lines: [], warnings: ['This store holds several clusters'] }
    const controls = elementsOf(header(page()).extra, (_p, type) => typeof type === 'function' && type.name === 'TrafficControls')[0]
    ;(controls.props as Props).setView('both')
    const status = elementsOf(page(), (_p, type) => typeof type === 'function' && type.name === 'TrafficStatus')[0]
    expect((status.props as Props).result.warnings).toBeDefined()
    fakeUnmount()
    expect(renderToStaticMarkup(createElement(status.type as never, status.props as never))).toContain('This store holds several clusters')
    expect(JSON.stringify(g.layers.at(-1))).toContain('This store holds several clusters')
  })
})

describe('Resource Graph address', () => {
  it('opens as the address says and writes nothing for it', () => {
    g.params = new URLSearchParams('namespace=shop&group=node&q=api&status=issues&related=1&kinds=Pod,Service&edges=owns&detail=Pod/shop/a')
    const h = header(page())
    expect([...h.selectedNamespaces]).toEqual(['shop'])
    expect(h.groupBy).toBe('node')
    expect(h.searchQuery).toBe('api')
    expect(h.statusFilter).toBe('issues')
    expect(h.related).toBe(true)
    expect([...h.kindFilters]).toEqual(['Pod', 'Service'])
    expect([...h.edgeTypeFilters]).toEqual(['owns', 'tls'])
    expect(g.writes).toEqual([])
  })

  it('opens an old ?namespace= link as before and a link with values it does not know as the defaults', () => {
    g.params = new URLSearchParams('namespace=shop,kube-system&group=zone&kinds=Nope')
    const h = header(page())
    expect([...h.selectedNamespaces]).toEqual(['shop', 'kube-system'])
    expect(h.groupBy).toBe('none')
    expect(h.kindFilters.has('Pod')).toBe(true)
  })

  it('writes a choice as a replace, keeps the drawer and the flow chips, and builds a second write on the first', () => {
    g.params = new URLSearchParams('detail=Pod/shop/a&flow=port%3A80')
    header(page()).setGroupBy('namespace')
    page()
    expect(g.writes).toHaveLength(1)
    expect(g.writes[0].options).toEqual({ replace: true })
    expect(new URLSearchParams(g.writes[0].params).get('group')).toBe('namespace')
    expect(new URLSearchParams(g.writes[0].params).get('detail')).toBe('Pod/shop/a')
    expect(new URLSearchParams(g.writes[0].params).getAll('flow')).toEqual(['port:80'])
    // the router has not given the first write back: the second still holds it
    header(page()).setSearchQuery('api')
    page()
    const last = new URLSearchParams(g.writes[g.writes.length - 1].params)
    expect(last.get('group')).toBe('namespace')
    expect(last.get('q')).toBe('api')
    expect(last.get('detail')).toBe('Pod/shop/a')
  })

  it('writes the related switch and takes a choice back out of the address when it is the default again', () => {
    header(page()).setRelated(true)
    page()
    expect(new URLSearchParams(g.writes[0].params).get('related')).toBe('1')
    header(page()).setRelated(false)
    page()
    expect(g.writes[g.writes.length - 1].params).toBe('')
  })
})

describe('Resource Graph address from outside', () => {
  it('takes in an address that comes while it is open, and lets by the one it wrote itself', () => {
    header(page()).setGroupBy('namespace')
    page()
    expect(g.writes).toHaveLength(1)
    // the router gives its own write back: nothing is read from it, nothing is written
    g.params = new URLSearchParams(g.writes[0].params)
    expect(header(page()).groupBy).toBe('namespace')
    expect(g.writes).toHaveLength(1)
    // a link, Back or a bookmark brings another address
    g.params = new URLSearchParams('group=node&q=zz&status=issues&namespace=shop')
    const h = header(page())
    expect(h.groupBy).toBe('node')
    expect(h.searchQuery).toBe('zz')
    expect(h.statusFilter).toBe('issues')
    expect([...h.selectedNamespaces]).toEqual(['shop'])
    const writes = g.writes.length
    page()
    page()
    expect(g.writes.length, 'no write chases the address it just took in').toBe(writes)
    // an address with the graph's keys gone is the defaults again
    g.params = new URLSearchParams('detail=Pod/shop/a')
    expect(header(page()).groupBy).toBe('none')
    expect(header(page()).searchQuery).toBe('')
  })

  it('lets by two writes of its own that the router gives back one after the other', () => {
    header(page()).setGroupBy('namespace')
    page()
    header(page()).setSearchQuery('api')
    page()
    expect(g.writes).toHaveLength(2)
    g.params = new URLSearchParams(g.writes[0].params)
    expect(header(page()).searchQuery, 'the first write coming back does not undo the second').toBe('api')
    g.params = new URLSearchParams(g.writes[1].params)
    const h = header(page())
    expect([h.groupBy, h.searchQuery]).toEqual(['namespace', 'api'])
  })
})

describe('Resource Graph related boxes', () => {
  it('says so when nothing matched, and does not draw an empty graph', () => {
    g.params = new URLSearchParams('status=issues&related=1&namespace=shop')
    g.related = { matched: new Set(), ids: new Set(), counts: { matched: 0, shown: 0 } }
    const tree = page()
    expect(elementsOf(tree, (p) => p['data-testid'] === 'related-none')).toHaveLength(1)
    expect(elementsOf(tree, (_p, type) => typeof type === 'function' && type.name === 'ReactFlow')).toHaveLength(0)
    expect(header(tree).relatedCounts).toEqual({ matched: 0, shown: 0 })
  })

  it('gives the header the counts only while the switch is usable', () => {
    g.params = new URLSearchParams('related=1&namespace=shop')
    g.related = { matched: new Set(['a']), ids: new Set(['a', 'b']), counts: { matched: 1, shown: 2 } }
    expect(header(page()).relatedCounts, 'related on with no Issues and no search is not in effect').toBeUndefined()
    g.params = new URLSearchParams('related=1&status=issues&namespace=shop')
    fakeUnmount()
    expect(header(page()).relatedCounts).toEqual({ matched: 1, shown: 2 })
  })
})

describe('Resource Graph path and selection', () => {
  const box: Node = { id: 'Pod/shop/api-7c-x2k', position: { x: 0, y: 0 }, data: { raw: graph.nodes[2] } }
  const other: Node = { id: 'Deployment/shop/api', position: { x: 0, y: 0 }, data: { raw: graph.nodes[0] } }

  it('shows the path of the object the drawer shows, and none with the drawer closed', () => {
    g.params = new URLSearchParams('namespace=shop')
    expect(elementsOf(page(), (_p, type) => type === PathBar)).toHaveLength(0)
    g.target = { kind: 'Pod', name: 'api-7c-x2k', namespace: 'shop' }
    const path = elementsOf(page(), (_p, type) => type === PathBar)[0].props.path as { steps: { kind: string; name: string }[] }
    expect(path.steps.map((s) => `${s.kind} ${s.name}`)).toEqual(['Deployment api', 'ReplicaSet api-7c', 'Pod api-7c-x2k'])
  })

  it('puts a ring on the box the drawer shows, also with no lines on screen', () => {
    g.params = new URLSearchParams('namespace=shop')
    g.nodes = [box, other]
    g.target = { kind: 'Pod', name: 'api-7c-x2k', namespace: 'shop' }
    const nodes = flow(page()).nodes as Node[]
    expect(nodes.find((n) => n.id === box.id)?.style?.boxShadow).toContain('primary-bright')
    expect(nodes.find((n) => n.id === other.id)?.style?.boxShadow).toBeUndefined()
  })
})

describe('Resource Graph while another basis is being read', () => {
  it('draws, lays out, tells the chat and names the path by the basis of the answer on screen', () => {
    g.params = new URLSearchParams('namespace=shop&group=node')
    g.answered = 'node'
    g.target = { kind: 'Pod', name: 'api-7c-x2k', namespace: 'shop' }
    header(page()).setGroupBy('app')
    const tree = page()
    expect(header(tree).groupBy).toBe('app')
    expect(g.layoutBasis).toBe('node')
    const path = elementsOf(tree, (_p, type) => type === PathBar)[0].props.path as { group?: { by: string } }
    expect(path.group?.by).toBe('node')
    expect(elementsOf(tree, (_p, type) => type === Glance)[0].props.groupBy).toBe('node')
    const said = g.layers.at(-1) as { data: { filters: { group_by: string }; visible_items: { box?: string }[] } }
    expect(said.data.filters.group_by).toBe('node')
    // the title of a node's box ends with the node, here none
    expect(said.data.visible_items).toHaveLength(3)
    for (const item of said.data.visible_items) expect(item.box).toContain('(unscheduled)')
  })
})

describe('Resource Graph groups opened one by one', () => {
  const group: Node = { id: 'pods-web', position: { x: 0, y: 0 }, data: { raw: { id: 'pods-web', kind: 'Pod', name: 'web (12)', namespace: 'shop', status: 'Running', group: true, count: 12, ownerKind: 'Deployment', ownerName: 'web' } } }

  it('folds them again with one button, shown only while some are open', () => {
    g.params = new URLSearchParams('namespace=shop')
    g.nodes = [group]
    expect(header(page()).expandedGroups).toBe(0)
    ;(flow(page()).onNodeClick as (e: unknown, n: Node) => void)({}, group)
    ;(elementsOf(page(), (_p, type) => type === PodGroupList)[0].props.onExpand as (id: string) => void)('pods-web')
    expect(header(page()).expandedGroups).toBe(1)
    header(page()).collapseGroups()
    expect(header(page()).expandedGroups).toBe(0)
  })
})

describe('Resource Graph link with more namespaces than an address holds', () => {
  const said = (tree: unknown) => elementsOf(tree, (p) => p['data-testid'] === 'resource-graph-namespaces-not-kept').length
  it('says the link did not keep them, until the person picks', () => {
    g.params = new URLSearchParams('namespaces_over=31')
    const tree = page()
    expect(said(tree)).toBe(1)
    expect(g.writes.map((w) => w.params)).toEqual([])
    header(tree).setSelectedNamespaces(new Set(['shop']))
    expect(said(page())).toBe(0)
  })
  it('says nothing for a plain link', () => {
    expect(said(page())).toBe(0)
  })
})
