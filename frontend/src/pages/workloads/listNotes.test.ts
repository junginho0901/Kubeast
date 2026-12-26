import { createElement, type FC } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import type { PodPage } from '@/services/api'
import { useClusterNodesAISnapshot } from '@/pages/cluster-nodes/useClusterNodesAISnapshot'
import type { NodeInfo } from '@/pages/cluster-nodes/clusterNodeHelpers'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { enforceTokenBudget } from '@/utils/aiContext/tokenBudget'
import Deployments from './Deployments'
import Jobs from './Jobs'
import Pods from './Pods'

// The notes the floating chat is told of a list are those of the whole list, or say they are the page's alone.

type Told = { source?: string; data?: { stats?: Record<string, unknown>; interpretations?: string[]; problematic_scope?: string; pagination?: { showing_count: number } } }
const told: Told[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Told | null | undefined) => { if (input) told.push(input) } }))
vi.mock('@/services/useKubeWatchList', () => ({ useKubeWatchList: () => {}, LIST_GATHER_MS: 100 }))
vi.mock('@/hooks/useCanCreate', () => ({ useWritesRefusedIn: () => () => false }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => false }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined, isPlaceholderData: false }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: null }) }))
vi.mock('@/components/ResourceYamlCreateDialog', () => ({ default: () => null }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { told.length = 0 })

function baseOf(page: FC, key: unknown[], answer: unknown, address = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(['namespaces'], [])
  client.setQueryData(key, answer)
  renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [address] }, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client }, createElement(page)))))
  return told.filter((l) => (l.source ?? 'base') === 'base').at(-1)!.data!
}

// 60 rows, the ones with a problem sorted past any first page
const names = Array.from({ length: 60 }, (_, i) => `app-${String(i).padStart(2, '0')}`)

describe('the notes of a list longer than its page', () => {
  it('counts every Deployment, each unavailable one once', () => {
    const rows = names.map((name, i) => ({ name, namespace: 'shop', replicas: 2, ready_replicas: i >= 57 ? 0 : 2, available_replicas: i >= 57 ? 0 : 2, status: i >= 57 ? 'Unavailable' : 'Healthy', image: 'x' }))
    const data = baseOf(Deployments, ['workloads', 'deployments', 'all'], rows)
    expect(data.pagination!.showing_count).toBeLessThan(57)
    expect(data.interpretations).toEqual(['⚠️ 3 Deployment(s) Unavailable'])
  })

  // what the Deployments screen hands over at 15 rows a page (a server render draws fewer)
  it('fits a page of 15 Deployments, 12 of the list in trouble, in the chat\'s 8 KB', () => {
    const rows = Array.from({ length: 120 }, (_, i) => {
      const ready = i < 7 ? 0 : i < 12 ? 2 : 3
      return { name: `checkout-service-${String(i).padStart(3, '0')}`, namespace: 'payments-prod', replicas: 3, ready_replicas: ready, updated_replicas: 3, available_replicas: ready, status: ready === 3 ? 'Available' : 'Progressing', image: '123456789012.dkr.ecr.ap-northeast-2.amazonaws.com/checkout-service:2026-12-26-abcdef1' }
    })
    const data = {
      filters: { namespace: 'all' },
      stats: { total: 120, healthy: 108, degraded: 5, unavailable: 7 },
      ...summarizeList(rows.slice(0, 15), {
        total: 120, all: rows, pageSize: 15, topN: 15,
        filterProblematic: (d) => d.ready_replicas < d.replicas,
        interpret: () => ['⚠️ 7 Deployment(s) Unavailable', '⚠️ 5 Deployment(s) with only some replicas ready'],
        linkBuilder: (d) => `kubest://Deployment/${d.namespace}/${d.name}`,
      }),
    }
    const sent = enforceTokenBudget({ source: 'base', summary: 's', data }).data!
    expect(sent.cut).toBeUndefined()
    expect(sent.visible_items).toHaveLength(15)
    expect(sent.problematic_items).toHaveLength(8)
    expect(sent.problematic_total).toBe(12)
  })

  it('counts every Job', () => {
    const rows = names.map((name, i) => ({ name, namespace: 'shop', status: i >= 57 ? 'Failed' : 'Complete', failed: 0 }))
    const data = baseOf(Jobs, ['workloads', 'jobs', 'all'], rows)
    expect(data.interpretations).toEqual(['⚠️ 3 Job(s) failed'])
  })

  const podPage = (topReasons: { reason: string; count: number }[]): PodPage => ({
    items: names.slice(0, 50).map((name, i) => ({ name, namespace: 'shop', status: i === 0 ? 'CrashLoopBackOff' : 'Running', phase: 'Running', ready: '1/1', restart_count: i === 0 ? 9 : 0, node_name: 'n', pod_ip: '10.0.0.1', created_at: '2026-11-14T00:00:00Z' })),
    total: 60,
    stats: { total: 60, ready: 53, not_ready: 7, pending: 0, terminating: 0, error: 0, restarted: 1, completed: 0, top_reasons: topReasons },
    revision: 'r1',
    source: 'index',
  })

  it('counts Pods by the statuses the server counted, and says which number is the page\'s', () => {
    const data = baseOf(Pods, ['workloads', 'pods-page', { offset: 0, limit: 50 }], podPage([{ reason: 'Running', count: 53 }, { reason: 'CrashLoopBackOff', count: 7 }]))
    expect(data.interpretations).toEqual(['⚠️ 7 Pod(s) in CrashLoopBackOff', 'On this page: ⚠️ 1 Pod(s) with more than 5 restarts'])
    expect(data.problematic_scope).toBe('this page only')
  })

  // the server counts the statuses before the state card cuts the rows
  it('keeps to the page while a state card is pressed', () => {
    const data = baseOf(Pods, ['workloads', 'pods-page', { state: 'not_ready', offset: 0, limit: 50 }], podPage([{ reason: 'CrashLoopBackOff', count: 7 }]), '/?state=not_ready')
    expect(data.interpretations![0]).toBe('On this page: ⚠️ 1 Pod(s) in CrashLoopBackOff')
  })

  // a server that does not filter by several namespaces counts every one of them
  it('keeps to the page when the server counted other namespaces too', () => {
    const data = baseOf(Pods, ['workloads', 'pods-page', { namespaces: 'a,b', offset: 0, limit: 50 }], podPage([{ reason: 'CrashLoopBackOff', count: 7 }]), '/?namespace=a,b')
    expect(data.interpretations![0]).toBe('On this page: ⚠️ 1 Pod(s) in CrashLoopBackOff')
  })

  it('gives the larger of the counted and the shown, and says the statuses are the four most frequent', () => {
    const page = podPage([{ reason: 'Running', count: 40 }, { reason: 'CrashLoopBackOff', count: 7 }, { reason: 'Pending', count: 6 }, { reason: 'Error', count: 5 }])
    page.items = page.items.map((p, i) => (i < 10 ? { ...p, status: i < 7 ? 'CrashLoopBackOff' : 'Init:CrashLoopBackOff' } : p))
    const data = baseOf(Pods, ['workloads', 'pods-page', { offset: 0, limit: 50 }], page)
    expect(data.interpretations![0]).toBe('⚠️ at least 10 Pod(s) in CrashLoopBackOff')
    expect(data.stats).toMatchObject({ top_reasons_are: 'the four most frequent statuses only' })
  })

  it('does not say that of a list with fewer statuses', () => {
    const data = baseOf(Pods, ['workloads', 'pods-page', { offset: 0, limit: 50 }], podPage([{ reason: 'Running', count: 60 }]))
    expect(data.stats).not.toHaveProperty('top_reasons_are', expect.any(String))
  })

  it('counts every node, with no word of the page', () => {
    const nodes = names.map((name, i) => ({ name, status: i >= 57 ? 'NotReady' : 'Ready', roles: [], version: 'v1', age: '1d', internal_ip: '10.0.0.1' })) as unknown as NodeInfo[]
    const Screen = () => {
      useClusterNodesAISnapshot({ nodes, pagedNodes: nodes.slice(0, 10), sortedNodesCount: nodes.length, currentPage: 1, rowsPerPage: 10, searchQuery: '', metricsMap: new Map() })
      return null
    }
    renderToStaticMarkup(createElement(Screen))
    expect(told.at(-1)!.data!.interpretations).toEqual(['⚠️ 3 nodes not Ready'])
  })

  it('says at least when another such status may be past the four listed', () => {
    const data = baseOf(Pods, ['workloads', 'pods-page', { offset: 0, limit: 50 }], podPage([
      { reason: 'Running', count: 40 }, { reason: 'CrashLoopBackOff', count: 7 }, { reason: 'Pending', count: 6 }, { reason: 'Error', count: 5 },
    ]))
    expect(data.interpretations![0]).toBe('⚠️ at least 7 Pod(s) in CrashLoopBackOff')
  })

  it('says a screen that holds one page only is that', () => {
    const rows = [{ bad: true }]
    const one = summarizeList(rows, { total: 9, filterProblematic: (r) => r.bad, interpret: (items) => [`${items.length} bad`] })
    expect(one.interpretations).toEqual(['On this page: 1 bad'])
    expect(one.problematic_scope).toBe('this page only')
    const all = summarizeList(rows, { total: 9, topN: 1, all: [{ bad: true }, { bad: true }], filterProblematic: (r) => r.bad })
    expect(all.problematic_scope).toBe('the first 1 only')
    expect(all.problematic_total).toBe(2)
  })

  it('holds the problem rows of a whole list to eight and says how many there are', () => {
    const bad = Array.from({ length: 12 }, () => ({ bad: true }))
    const held = summarizeList(bad.slice(0, 15), { total: 120, topN: 15, all: bad, filterProblematic: (r) => r.bad })
    expect(held.problematic_items).toHaveLength(8)
    expect(held).toMatchObject({ problematic_scope: 'the first 8 only', problematic_total: 12 })
    const under = summarizeList(bad.slice(0, 3), { total: 120, topN: 15, all: bad.slice(0, 3), filterProblematic: (r) => r.bad })
    expect(under).not.toHaveProperty('problematic_scope')
    expect(under).not.toHaveProperty('problematic_total')
  })
})
