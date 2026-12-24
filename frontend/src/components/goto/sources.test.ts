import { describe, expect, it } from 'vitest'
import { searchWithExpression, toSearchResult } from '@/components/search/searchEngine'
import type { ClusterMeta } from '@/services/api/clusters'
import { activeAt, advancedSearchItem, buildGroups, clusterItems, kindItems, layerData, matching, moduleItems, nameExpression, podItems, rank, recentItems, screenItems } from './sources'
import type { GoToGroup } from './types'

const screens = [
  { name: 'Pods', href: '/workloads/pods', group: 'Workloads' },
  { name: 'Nodes', href: '/cluster/nodes', group: 'Cluster' },
  { name: 'Alerts', href: '/alerts', group: 'Core' },
]
const empty = { query: '', recent: [], screens: screenItems(screens), clusters: [], kinds: [], modules: [] as GoToGroup[], pods: null }

describe('Go to: what is listed', () => {
  it('lists only the screens the menu gave it (a screen the person may not open is not in the list)', () => {
    const only = screenItems(screens.slice(0, 1))
    expect(buildGroups({ ...empty, screens: only, query: 'alerts' }).flatMap((g) => g.items)).toEqual([])
  })

  it('ranks a prefix before a word start before a part', () => {
    expect(rank('Pods', 'po')).toBe(0)
    expect(rank('Network policies', 'pol')).toBe(1)
    expect(rank('Deployments', 'ploy')).toBe(2)
    expect(rank('Nodes', 'zz')).toBe(-1)
    expect(matching(screenItems([{ name: 'Daemon pods', href: '/a', group: 'g' }, { name: 'Pods', href: '/b', group: 'g' }]), 'pods')[0].label).toBe('Pods')
  })

  it('goes to a kind on its screen, else to Advanced Search with the kind chosen', () => {
    const items = kindItems([
      { name: 'pods', kind: 'Pod', group: 'core', namespaced: true },
      { name: 'widgets', kind: 'Widget', group: 'example.com', namespaced: true },
      { name: 'bindings', kind: 'Binding', group: 'core', namespaced: true },
    ], screens)
    expect(items.find((i) => i.label === 'Pod')?.action).toEqual({ type: 'navigate', to: '/workloads/pods' })
    expect(items.find((i) => i.label === 'Widget')?.action).toEqual({ type: 'navigate', to: '/cluster/search?types=widgets' })
    expect(items.find((i) => i.label === 'Binding')).toBeUndefined()
  })

  it('only goes: no item is anything but navigate, switch cluster or open', () => {
    const all = [
      ...screenItems(screens),
      ...clusterItems([{ id: 'a', display_name: 'A', display_mark: { color: 'red', label: 'PROD' } } as ClusterMeta]),
      ...podItems([{ name: 'p', namespace: 'n', status: 'Running' }]),
      ...moduleItems([{ id: 'm', label: 'M', to: '/dashboards/1' }]),
      ...recentItems([{ cluster: 'c', kind: 'Pod', name: 'p' }], 'c'),
      advancedSearchItem('x', 'Search'),
    ]
    for (const i of all) expect(['navigate', 'cluster', 'detail']).toContain(i.action.type)
  })

  it('lists clusters only where there is a choice, with the label beside the name', () => {
    const two = clusterItems([{ id: 'a', display_name: 'A', display_mark: { color: 'red', label: 'PROD' } } as ClusterMeta, { id: 'b', display_name: 'B' } as ClusterMeta])
    expect(two[0].detail).toBe('PROD')
    expect(buildGroups({ ...empty, clusters: two.slice(0, 1) }).some((g) => g.id === 'clusters')).toBe(false)
    expect(buildGroups({ ...empty, clusters: two }).some((g) => g.id === 'clusters')).toBe(true)
  })

  it('keeps a group that has a note (refused, failed, reading) and drops one with nothing to say', () => {
    const pods: GoToGroup = { id: 'pods', title: 'Pods', items: [], note: { kind: 'refused', text: 'No.' } }
    const groups = buildGroups({ ...empty, query: 'zzzz', pods })
    expect(groups.map((g) => g.id)).toEqual(['pods'])
  })

  it('tells the chat the typed text and the count of each group', () => {
    const groups = buildGroups({ ...empty, query: 'no' })
    expect(layerData(' no ', groups)).toEqual({ query: 'no', groups: { Screens: 1 } })
  })

  it('searches a typed text in Advanced Search as a name expression the search engine computes', async () => {
    expect(advancedSearchItem('web "1"', 'x').action).toEqual({ type: 'navigate', to: `/cluster/search?q=${encodeURIComponent(nameExpression('web "1"'))}` })
    const items = [{ kind: 'Pod', metadata: { name: 'web-1', namespace: 'd' } }, { kind: 'Pod', metadata: { name: 'db', namespace: 'd' } }]
    const { results, unreadable } = await searchWithExpression(items, nameExpression('web'), { current: false })
    expect(unreadable).toBeUndefined()
    expect(results.map(toSearchResult).map((r) => r.name)).toEqual(['web-1'])
  })
})

describe('the line chosen stays the line chosen', () => {
  const flat = (...ids: string[]) => ids.map((id) => ({ id }))
  it('is followed by its id when a group arrives late and puts lines before it', () => {
    const chosen = { index: 1, id: 'pod:a/b' }
    expect(activeAt(flat('screen:x', 'pod:a/b'), chosen)).toBe(1)
    expect(activeAt(flat('screen:x', 'module:d1', 'module:d2', 'pod:a/b'), chosen)).toBe(3)
  })
  it('keeps its place inside the list when the line is gone, and with no id chosen', () => {
    expect(activeAt(flat('a', 'b'), { index: 5, id: 'gone' })).toBe(1)
    expect(activeAt(flat('a', 'b', 'c'), { index: 2, id: null })).toBe(2)
    expect(activeAt([], { index: 3, id: null })).toBe(0)
  })
})

describe('a note of a group that was read only in part', () => {
  it('is told to the chat as it is shown, with the groups that were refused or failed', () => {
    const modules: GoToGroup[] = [{ id: 'module:dashboards', title: 'Dashboards', items: [], note: { kind: 'partial', text: 'Only the first 100 of 340 dashboards are searched here.' } }]
    const groups = buildGroups({ query: 'a', recent: [], screens: [], clusters: [], kinds: [], modules, pods: null })
    expect(groups.map((g) => g.id)).toEqual(['module:dashboards'])
    expect(layerData('a', groups).notes).toEqual({ Dashboards: 'partial: Only the first 100 of 340 dashboards are searched here.' })
    expect('notes' in layerData('a', [])).toBe(false)
  })
})

describe('Recent keeps the resource that serves a custom resource instance', () => {
  it('opens the same object of the same group: the action and the id carry it', () => {
    const items = recentItems([{ cluster: 'c', kind: 'Certificate', namespace: 'shop', name: 'tls', api: 'cert-manager.io/v1/certificates' }, { cluster: 'c', kind: 'Certificate', namespace: 'shop', name: 'tls', api: 'other.io/v1/certificates' }], 'c')
    expect(items[0].action).toEqual({ type: 'detail', kind: 'Certificate', namespace: 'shop', name: 'tls', api: 'cert-manager.io/v1/certificates' })
    expect(items[0].id).not.toBe(items[1].id)
  })
})
