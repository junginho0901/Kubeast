import { describe, expect, it, vi } from 'vitest'
import type { ResourceGraphNode } from '@/services/api'
import { GROUP_BYS } from './constants'
import { readAddress, writeAddress } from './graphAddress'
import { appGroupHint, drawnGroupBy, groupKeyOf, serverGroupByOf } from './groupKey'
import { appLabels, groupText, NO_GROUP, NOT_READ } from '@/utils/appNames'
import { topologyApi } from '@/services/api/topology'

const sent = vi.hoisted(() => [] as unknown[])
vi.mock('i18next', () => ({ default: { t: (_key: string, o?: { defaultValue?: string }) => o?.defaultValue } }))
vi.mock('@/services/api/client', () => ({ client: { get: async (_url: string, o: { params: unknown }) => { sent.push(o.params); return { data: { nodes: [], edges: [] } } } } }))

const written = (groupBy: (typeof GROUP_BYS)[number]) => writeAddress(new URLSearchParams(), { namespaces: null, groupBy, issues: false, q: '', related: false, kinds: readAddress(new URLSearchParams()).kinds, edges: readAddress(new URLSearchParams()).edges })

describe('the seven bases in the address', () => {
  it('are written and read back, No grouping as no key', () => {
    for (const g of GROUP_BYS) {
      expect(written(g).get('group')).toBe(g === 'none' ? null : g)
      expect(readAddress(written(g)).groupBy).toBe(g)
    }
  })
  it('keeps an older link, and takes an unknown word as No grouping', () => {
    expect(readAddress(new URLSearchParams('group=instance')).groupBy).toBe('instance')
    expect(readAddress(new URLSearchParams('group=team')).groupBy).toBe('none')
  })
})

describe('what a box of no key says about itself', () => {
  it('is by the basis, and nothing for the other boxes', () => {
    expect(appGroupHint(NOT_READ, 'app')).not.toBe(appGroupHint(NOT_READ, 'instance'))
    expect(appGroupHint(NO_GROUP, 'app')).toBeDefined()
    expect([appGroupHint(NO_GROUP, 'instance'), appGroupHint('shop/web', 'app')]).toEqual([undefined, undefined])
  })
})

describe('what is drawn while the chosen basis is being read', () => {
  it('stays as it was until the answer asked with the chosen basis is here', () => {
    for (const [from, to] of [['node', 'app'], ['app', 'node'], ['app', 'part-of']] as const) {
      expect(drawnGroupBy(to, serverGroupByOf(from), from)).toBe(from)
      expect(drawnGroupBy(to, serverGroupByOf(to), from)).toBe(to)
    }
  })
  it('never draws an answer by a basis it was not asked with', () => {
    expect(drawnGroupBy('app', 'node', 'part-of')).toBe('node')
    expect(drawnGroupBy('app', undefined, 'node')).toBe('none')
    expect(drawnGroupBy('app', 'node', 'namespace')).toBe('namespace')
  })
  it('changes at once to what needs nothing from the server', () => {
    expect(drawnGroupBy('namespace', 'app', 'app')).toBe('namespace')
    expect(drawnGroupBy('none', 'app', 'app')).toBe('none')
  })
})

describe('the boxes of applications', () => {
  it('say which one only for applications of one name', () => {
    const labels = appLabels({
      'shop/web': { name: 'web', source: 'helm', namespace: 'shop' },
      'argocd/web/': { name: 'web', source: 'argocd' },
      'argocd/web/east': { name: 'web', source: 'argocd', installation: 'east' },
      '/web': { name: 'web', source: 'name' },
      'shop/cart': { name: 'cart', source: 'part-of', namespace: 'shop' },
    })
    expect(labels).toEqual({ 'shop/web': 'web (shop)', 'argocd/web/': 'web (Argo CD)', 'argocd/web/east': 'web (east)', '/web': 'web (cluster-scoped)', 'shop/cart': 'cart' })
    expect(groupText('shop/cart', 'app', labels)).toBe('Application: cart')
  })
  it('keeps what has no application apart from what was not read', () => {
    const node = (extra: Partial<ResourceGraphNode>) => ({ id: 'a', kind: 'ConfigMap', name: 'a', namespace: 'shop', status: 'Active', ...extra })
    expect(groupKeyOf(node({}), 'app', '')).toBe(NO_GROUP)
    expect(groupKeyOf(node({ groupNotRead: true }), 'app', '')).toBe(NOT_READ)
    expect([groupText(NO_GROUP, 'app'), groupText(NO_GROUP, 'instance'), groupText(NOT_READ, 'app')]).toEqual(['No application', 'No label', 'Not read'])
  })
})

describe('the read of the graph', () => {
  it('asks for the basis also with every pod a box', async () => {
    await topologyApi.getResourceGraph(['shop'], { groupPods: false, groupBy: 'app' })
    await topologyApi.getResourceGraph(['shop'], { groupPods: false, groupBy: 'none' })
    expect(sent).toEqual([{ namespaces: 'shop', group_by: 'app' }, { namespaces: 'shop' }])
  })
})
