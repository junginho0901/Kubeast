import { afterEach, describe, expect, it, vi } from 'vitest'

// A panel reads while it is near the screen as it is now: away from it, a refresh tick and the Refresh button read
// nothing for it and its drawing stays; coming back reads once. The hooks and the query cache are the real ones, the
// observer and the store's read are stand-ins.

const calls = vi.hoisted(() => ({ reads: 0 }))

vi.mock('./queries', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  runRequest: async () => { calls.reads++; return { frames: [], moreSeries: 0, logs: [], logsTruncated: false } },
}))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { mount, type Mounted } from './renderTest'
import { isRefreshKey, type PanelRequest } from './queries'
import { useNearScreen } from './screenHooks'
import { usePanelResult } from './usePanelResult'

type Entry = { isIntersecting: boolean }
const observers: Array<(entries: Entry[]) => void> = []
class FakeObserver {
  constructor(cb: (entries: Entry[]) => void) { observers.push(cb) }
  observe() {}
  disconnect() {}
}
vi.stubGlobal('IntersectionObserver', FakeObserver)

const request = (end: number): PanelRequest => ({ kind: 'prometheus', refId: 'A', cluster: 'c1', instant: false, legend: '', interval: '30s', expr: 'up', start: end - 3600, end, step: 30 } as unknown as PanelRequest)

function Probe({ end }: { end: number }) {
  const [ref, near] = useNearScreen<HTMLDivElement>()
  usePanelResult([request(end)], near, 'v')
  return createElement('div', { ref })
}

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  observers.length = 0
  calls.reads = 0
})

const tell = async (isIntersecting: boolean) => {
  const { act } = await import('react')
  await act(async () => { observers.at(-1)?.([{ isIntersecting }]) })
  await mounted?.settle()
}

describe('a panel that leaves the screen', () => {
  it('reads on entering, nothing on a tick or on Refresh while away, and once when it comes back', async () => {
    const qc = new QueryClient()
    const draw = (end: number) => createElement(QueryClientProvider, { client: qc }, createElement(Probe, { end }))
    mounted = await mount(draw(1_000_000))
    await mounted.settle()
    expect(calls.reads).toBe(0)
    await tell(true)
    expect(calls.reads).toBe(1)
    await tell(false)
    // a refresh tick moves the range: another key, which nothing reads while the panel is away
    await mounted.render(draw(1_000_030))
    await mounted.settle()
    await qc.invalidateQueries({ queryKey: ['dashboards'], predicate: (q) => isRefreshKey(q.queryKey) })
    await mounted.settle()
    await mounted.render(draw(1_000_060))
    await mounted.settle()
    expect(calls.reads).toBe(1)
    await tell(true)
    expect(calls.reads).toBe(2)
  })

  it('reads nothing on coming back when no tick came while it was away', async () => {
    const qc = new QueryClient()
    mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(Probe, { end: 1_000_000 })))
    await tell(true)
    expect(calls.reads).toBe(1)
    await tell(false)
    await tell(true)
    expect(calls.reads).toBe(1)
  })
})
