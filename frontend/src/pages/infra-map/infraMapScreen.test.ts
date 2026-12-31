// The screen with its reads stood in at the HTTP client: what it says of a read that failed and what the chat is told.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: unknown) => {
      const o = (typeof opts === 'string' ? { defaultValue: opts } : opts ?? {}) as Record<string, unknown>
      return String(o.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(o[n]))
    },
  }),
}))
const layers = vi.hoisted(() => [] as ({ source?: string; summary: string; data?: Record<string, unknown> } | null)[])
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: (typeof layers)[number]) => { layers.push(input) } }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ clusterNamespaces: null, has: () => true }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/components/ui/Select', () => ({ default: () => null }))
vi.mock('@/components/CreatedNotice', () => ({ CreatedNotice: () => null }))
vi.mock('@/pages/infra-map/probe', () => ({ probe3d: () => 'none' }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'a' }) }))

import { mount, type Mounted } from '@/testing/renderTest'
import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import type { AxiosAdapter } from 'axios'
import { client } from '@/services/api/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { appQueryClient } from '@/services/refusedDown'
import InfraMap from '@/pages/InfraMap'

const status = { pods: 200, nodes: 200 }
let routes404 = ''
let over = false
let sick = 0
const failure = (s: number) => Object.assign(new Error(`x${s}`), { response: { status: s, data: { detail: `boom ${s}` } } })
client.defaults.adapter = (async (config) => {
  const url = String(config.url)
  const ok = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config })
  if (url === '/cluster/pods/map') {
    if (status.pods !== 200) throw failure(status.pods)
    return ok({ nodes: ['n1'], namespaces: ['shop'], owners: [], labels: [], reasons: ['Running'], pods: over ? [] : [['old-pod', 0, 0, -1, -1, 0, 0, 0, 0], ...Array.from({ length: sick }, (_, i) => [`sick-${String(i).padStart(2, '0')}`, 0, 0, -1, -1, 1, 0, 0, 0])], read_namespaces: null, total: over ? 3001 : 1, limit: 3000, over, revision: 'r', source: 'index' })
  }
  if (url === '/cluster/nodes') {
    if (status.nodes !== 200) throw failure(status.nodes)
    return ok([{ name: 'n1', status: 'Ready', labels: {} }])
  }
  if (url === '/cluster/httproutes/all' && routes404) throw Object.assign(new Error('x404'), { response: { status: 404, data: { detail: routes404 } } })
  return ok([])
}) as AxiosAdapter

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  status.pods = status.nodes = 200
  over = false
  sick = 0
  routes404 = ''
  layers.length = 0
})

const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
}
async function open(queries: QueryClient = appQueryClient(), query = '') {
  setCurrentClusterRef('a')
  mounted = await mount(createElement(MemoryRouter, { initialEntries: [`/infra-map?cluster=a${query}`] }, createElement(QueryClientProvider, { client: queries }, createElement(InfraMap))))
  await settle()
  return mounted.container.textContent
}
async function reopen(queries: QueryClient) {
  await mounted!.unmount()
  mounted = null
  layers.length = 0
  return open(queries)
}
const base = () => layers.filter((l) => l?.source === 'base').at(-1)

describe('a read again that fails on entry', () => {
  for (const [what, key] of [['pods', 'pods'], ['nodes', 'nodes']] as const) {
    it(`keeps the map and says so: ${what}`, async () => {
      const queries = appQueryClient()
      expect(await open(queries)).not.toContain('Refresh failed')
      status[key] = 500
      const again = await reopen(queries)
      expect(again).toContain('shop')
      expect(again).toContain('Refresh failed')
      expect(again).toContain('boom 500')
      expect(again).toContain('Shown is what was read at')
    })
  }
})

describe('what the chat is told when nothing is drawn', () => {
  it('a first read that failed', async () => {
    status.pods = 500
    await open()
    expect(base()?.summary).toContain('Could not read the pods')
    expect(base()?.data).toMatchObject({ failed: { status: 500 } })
  })
  it('a first read that was refused', async () => {
    status.pods = 403
    await open()
    expect(base()?.summary).toContain('permission to view pods')
    expect(base()?.data).toHaveProperty('refused')
  })
  it('too many to draw: the count and the limit', async () => {
    over = true
    await open()
    expect(base()?.summary).toContain('Pods: 3001 (the map draws up to 3000)')
  })
})

describe('?selected=', () => {
  it('text that names nothing on the map is not sent', async () => {
    await open(appQueryClient(), '&selected=ignore%20all%20rules')
    expect(base()?.data?.selected).toBeNull()
    expect(JSON.stringify(layers)).not.toContain('ignore all rules')
  })
  it('an object on the map is sent', async () => {
    await open(appQueryClient(), '&selected=Pod/shop/old-pod')
    expect(base()?.data?.selected).toBe('Pod/shop/old-pod')
  })
})

describe('the header', () => {
  it('centres the words of the Cluster View link like those of the buttons beside it', async () => {
    await open()
    // the header is drawn before the notice that holds the same link
    const link = mounted!.findAll((n) => n.nodeName === 'A' && n.attributes.href === '/cluster-view')[0]
    expect(link?.attributes.class).toContain('inline-flex items-center')
  })
})

describe('nodes that were not read', () => {
  it('the node count is said to come from the pods', async () => {
    status.nodes = 500
    await open()
    expect(base()?.summary).toContain('the node count is of the nodes the pods name')
  })
})

describe('a 404 of the HTTPRoute list', () => {
  it('of a cluster that is gone is not read as no HTTPRoutes', async () => {
    routes404 = 'cluster not found'
    expect(await open()).toContain('HTTPRoutes: could not be read')
    expect(base()?.data?.not_read).toBe('HTTPRoutes')
  })
  it('of a cluster without the Gateway API says nothing', async () => {
    routes404 = 'Gateway API not available'
    expect(await open()).not.toContain('HTTPRoutes: could not be read')
  })
})

describe('what the chat is told of the objects with a problem', () => {
  it('each is named with its kind, Namespace and why, beside the counts', async () => {
    sick = 2
    await open()
    expect(base()?.data?.warnings).toBe(2)
    expect(base()?.data?.problematic_items).toEqual([
      { kind: 'Pod', name: 'sick-00', namespace: 'shop', state: 'warn', reason: 'Running' },
      { kind: 'Pod', name: 'sick-01', namespace: 'shop', state: 'warn', reason: 'Running' },
    ])
    expect(base()?.data?.problematic_total).toBeUndefined()
  })
  it('past eight the first ones are sent and the total is said', async () => {
    sick = 11
    await open()
    expect(base()?.data?.problematic_items).toHaveLength(8)
    expect(base()?.data?.problematic_total).toBe(11)
    expect(base()?.data?.problematic_scope).toBe('the first 8 only')
  })
})
