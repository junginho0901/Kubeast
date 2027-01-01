import { createElement, type FunctionComponent } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

// the real client, and the window it and the drawing library read at import
await vi.hoisted(async () => {
  ;(await import('./fakeDom')).installFakeDom()
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
})

// each screen's own read is taken from what it gives useQuery
const asked = vi.hoisted(() => ({ queries: [] as unknown[] }))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: (options: unknown) => { asked.queries.push(options); return { data: undefined, error: null, isLoading: false, isFetching: false, isError: false, refetch: async () => ({}) } },
}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('../strings', () => ({}))

import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { client } from '@/services/api/client'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { useAppMap } from '../appMap/appMapRead'
import ServiceMapPage from '../serviceMap/ServiceMapPage'
import NodeGraphPanel from './NodeGraphPanel'

interface Read {
  queryKey: unknown[]
  queryFn: (context: { signal: AbortSignal }) => Promise<unknown>
  retry?: unknown
}

function readOf(kind: string, screen: FunctionComponent): Read {
  asked.queries.length = 0
  renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/?namespace=shop'] }, createElement(screen)))
  return (asked.queries as Read[]).find((q) => q.queryKey[1] === kind && q.queryKey[2] !== 'namespaces')!
}

const panelProps = { panel: { kind: 'nodeGraph', options: { namespace: 'shop' }, fieldDefaults: {} }, cluster: 'self', fromMs: 0, toMs: 3_600_000, active: true }
const nodeGraph = () => readOf('nodegraph', () => createElement(NodeGraphPanel as unknown as FunctionComponent<object>, panelProps))
const serviceMap = () => readOf('servicemap', ServiceMapPage)
const appMap = () => readOf('appmap', () => { useAppMap('self', 'shop', '1h'); return null })

describe('how long a read of the calls waits for the graph', () => {
  const own = client.defaults.adapter
  afterEach(() => {
    client.defaults.adapter = own
    vi.useRealTimers()
  })

  // a server that answers after `ms`, and the time limit axios ends a request at
  async function run(read: Read, ms: number) {
    vi.useFakeTimers()
    const sent: InternalAxiosRequestConfig[] = []
    client.defaults.adapter = (config) => {
      sent.push(config)
      return new Promise((resolve, reject) => {
        const limit = config.timeout || Infinity
        setTimeout(() => {
          if (ms < limit) resolve({ data: { calls: { available: true } }, status: 200, statusText: 'OK', headers: {}, config })
          else reject(new AxiosError(`timeout of ${limit}ms exceeded`, AxiosError.ECONNABORTED, config))
        }, Math.min(ms, limit))
      })
    }
    const { signal } = new AbortController()
    const result = read.queryFn({ signal }).then(() => 'answered', (error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sent).toHaveLength(1)
    // the request ends when the screen leaves it
    expect(sent[0].signal).toBe(signal)
    return result
  }

  // it reads again by itself every minute: a longer wait would keep the cluster read that much longer each time
  it('the node graph panel keeps the 10 s of other requests', async () => {
    expect(await run(nodeGraph(), 9_000)).toBe('answered')
    expect(await run(nodeGraph(), 45_000)).toBe('timeout of 10000ms exceeded')
  })

  it.each([['the Service map', serviceMap], ['the App map', appMap]])('%s takes an answer after 45 s, and none after 60 s', async (_, screen) => {
    expect(await run(screen(), 45_000)).toBe('answered')
    expect(await run(screen(), 61_000)).toBe('timeout of 60000ms exceeded')
  })

  it.each([['the node graph panel', nodeGraph], ['the Service map', serviceMap], ['the App map', appMap]])('%s does not try a failed read again', (_, screen) => {
    expect(screen().retry).toBe(false)
  })
})
