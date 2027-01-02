import { act, createElement, type ReactNode } from 'react'
import type { InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The pickers keep their own names, apart from the rows the Namespaces screen shows and its watch writes.
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 20, fit: false }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: null }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/hooks/useCanCreate', () => ({ useCanCreate: () => true }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => undefined, permissions: {}, clusterNamespaces: undefined }) }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: ({ children, footer, testId }: { children: ReactNode; footer: ReactNode; testId: string }) => createElement('div', { 'data-testid': testId }, children, footer) }))

import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { client } from '@/services/api/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { watchMultiplexer } from '@/services/watchMultiplexer'
import Namespaces from '../Namespaces'

const PATH = '/api/v1/namespaces'
let held: Set<string>
let asked: string[]
let listeners: ((m: unknown) => void)[]
let mounted: Mounted
let qc: QueryClient

const send = (type: string, extra: object = {}) => listeners.forEach((l) => l({ type, clusterId: 'c1', path: PATH, query: 'watch=1', ...extra }))
const event = (type: string, name: string) => send('DATA', { data: { type, object: { name, status: 'Active', labels: {} } } })
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 150)) })
const gone = async (...names: string[]) => {
  for (const name of names) {
    held.delete(name)
    event('DELETED', name)
  }
  await wait()
}
const names = () => asked.filter((a) => a === 'names').length

beforeEach(() => {
  setCurrentClusterRef('c1')
  held = new Set(['alpha', 'beta'])
  asked = []
  listeners = []
  vi.spyOn(Math, 'random').mockReturnValue(0)
  vi.spyOn(watchMultiplexer, 'subscribe').mockImplementation(async (msg, l) => {
    const listener = l as (m: unknown) => void
    listeners.push(listener)
    // the server: RESYNC for a list that missed something while nobody followed it
    if ((msg as { resync?: boolean }).resync) setTimeout(() => send('RESYNC'), 1)
    return () => {}
  })
  vi.spyOn(watchMultiplexer, 'unsubscribe').mockImplementation((_m, l) => { listeners = listeners.filter((x) => x !== l) })
  vi.spyOn(watchMultiplexer, 'onSocketClosed').mockImplementation(() => () => {})
  client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const ok = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config })
    if (config.method === 'post') {
      held.add((JSON.parse(String(config.data)) as { name: string }).name)
      return ok({})
    }
    asked.push((config.params as { names_only?: number }).names_only ? 'names' : 'rows')
    return ok(Array.from(held).sort().map((name) => ({ name, status: 'Active', labels: {} })))
  }
})

afterEach(async () => {
  await mounted.unmount()
  vi.restoreAllMocks()
})

// as the list screens ask for it
function Picker() {
  const { data } = useQuery({ queryKey: ['namespaces'], queryFn: () => api.getNamespaces(), staleTime: 30000 })
  return createElement('div', { 'data-testid': 'picker' }, (data ?? []).map((n) => n.name).join(','))
}
const tree = (screen: typeof Picker | typeof Namespaces) => createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(screen, { key: screen.name })))
const go = async (screen: typeof Picker | typeof Namespaces) => {
  await mounted.render(tree(screen))
  await mounted.settle()
  await wait()
  await mounted.settle()
}
const start = async () => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mounted = await mount(tree(Picker))
  await mounted.settle()
  await go(Namespaces)
}
const picker = async () => {
  await go(Picker)
  return mounted.find('picker')?.textContent
}
const inputs = (n: FakeNode): FakeNode[] => [...(n.nodeName === 'INPUT' ? [n] : []), ...n.childNodes.flatMap(inputs)]

describe('the picker opened after the Namespaces screen', () => {
  it('no longer has the name of a namespace that went', async () => {
    await start()
    await gone('beta')
    expect(await picker()).toBe('alpha')
    expect(asked).toEqual(['names', 'rows', 'names'])
  })

  it('has the namespace just made when another one went right after', async () => {
    await start()
    await mounted.click(mounted.find('namespace-create'))
    await mounted.change(inputs(mounted.find('namespace-create-dialog')!)[0], 'made')
    await mounted.click(mounted.find('namespace-create-confirm'))
    await mounted.settle()
    event('ADDED', 'made')
    await gone('beta')
    expect(await picker()).toBe('alpha,made')
  })

  it('has a name that went and was made again', async () => {
    await start()
    await gone('beta')
    held.add('beta')
    event('ADDED', 'beta')
    await wait()
    expect(await picker()).toBe('alpha,beta')
  })

  it('no longer has a name that went while another list was open', async () => {
    await start()
    await go(Picker)
    await gone('beta') // nobody follows the watch here
    await go(Namespaces)
    expect(await picker()).toBe('alpha')
  })

  it('no longer has a name that went before the watch started over', async () => {
    await start()
    held.delete('beta')
    send('RESYNC')
    await wait()
    expect(await picker()).toBe('alpha')
  })

  it('no longer has a name that went while the names were being read', async () => {
    const answer = client.defaults.adapter as (c: InternalAxiosRequestConfig) => Promise<unknown>
    let open = () => {}
    const gate = new Promise<void>((r) => { open = r })
    let first = true
    client.defaults.adapter = (async (config: InternalAxiosRequestConfig) => {
      const late = first && (config.params as { names_only?: number }).names_only
      if (late) first = false
      const reply = await answer(config)
      if (late) await gate
      return reply
    }) as never
    await start()
    await gone('beta')
    open()
    await wait()
    expect(await picker()).toBe('alpha')
  })

  it('reads the names once when it next opens, however many went', async () => {
    const many = Array.from({ length: 50 }, (_, i) => `ns${i}`)
    many.forEach((n) => held.add(n))
    await start()
    await gone(...many)
    expect(names()).toBe(1)
    expect(await picker()).toBe('alpha,beta')
    expect(names()).toBe(2)
  })
})
