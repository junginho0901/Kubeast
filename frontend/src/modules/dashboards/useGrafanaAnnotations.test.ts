import { afterEach, describe, expect, it, vi } from 'vitest'

// How many reads the hook sends for a dashboard's annotations: it is mounted in react-dom with a few DOM parts
// (fakeDom.ts), with the range moved as the dashboard's refresh moves it.

await vi.hoisted(async () => (await import('./panels/fakeDom')).installFakeDom())
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ logs: { state: 'on' }, traces: { state: 'on' } }) }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { queryApi } from './api'
import type { Dashboard } from './model'
import type { FakeNode } from './panels/fakeDom'
import { useGrafanaAnnotations } from './useGrafanaAnnotations'

const FROM = Date.parse('2026-12-01T00:00:00Z')

let root: Root | null = null
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  vi.restoreAllMocks()
})

async function mount(tag: string, asking: boolean) {
  const spec = { panels: { p1: { kind: 'timeseries' } }, layout: {}, annotations: [0, 1, 2, 3, 4, 5].map((n) => ({ name: `a${n}`, store: 'prometheus', expr: `${tag}_${n}`, enable: true })) } as unknown as Dashboard['spec']
  const client = new QueryClient()
  function Probe({ toMs }: { toMs: number }) {
    const fromMs = toMs - 3_600_000
    useGrafanaAnnotations(spec, { cluster: 'c1', range: 'now-1h|now', fromMs, toMs, utcOffsetSec: 0, dashboard: tag, scope: { variables: [], fromMs, toMs } }, 'c1', { asking })
    return null
  }
  const container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const at = async (sec: number) => {
    await act(async () => { root!.render(createElement(QueryClientProvider, { client }, createElement(Probe, { toMs: FROM + sec * 1000 }))) })
    for (let i = 0; i < 5; i++) await act(async () => { await new Promise((done) => setTimeout(done, 0)) })
  }
  await at(0)
  return at
}

describe('the reads of the annotations on screen', () => {
  it('sends five when opened and five more in a minute of a 10 s refresh', async () => {
    const range = vi.spyOn(queryApi, 'range').mockResolvedValue({ available: true, results: [] })
    const at = await mount('refreshed', true)
    expect(range).toHaveBeenCalledTimes(5)
    for (const sec of [10, 20, 30, 40, 50]) await at(sec)
    expect(range).toHaveBeenCalledTimes(5)
    await at(60)
    expect(range).toHaveBeenCalledTimes(10)
  })

  it('sends none while the tab is hidden', async () => {
    const range = vi.spyOn(queryApi, 'range').mockResolvedValue({ available: true, results: [] })
    const at = await mount('hidden', false)
    await at(60)
    expect(range).toHaveBeenCalledTimes(0)
  })
})
