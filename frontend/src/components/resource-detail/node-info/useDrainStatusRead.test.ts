import { mount } from '@/testing/renderTest'
import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A drain status read that fails on its first try and on every one after: the failure is said from its first render to the
// last, not dropped at each fetch start (a query with no data clears its error when the next try begins). The test runs the
// real hook in react-dom with the repository's DOM parts and records every render; time is the fake clock's.

const state = vi.hoisted(() => ({ reads: 0 }))

vi.mock('@/services/queryDefaults', () => ({ unlessRefused: () => 1000 }))
vi.mock('@/services/api', () => ({
  api: {
    getNodeDrainStatus: async (_name: string, id: string) => {
      state.reads += 1
      // a read takes time: the query is fetching, with its error cleared, while it is on its way
      await new Promise((r) => setTimeout(r, 15))
      throw Object.assign(new Error('HTTP 502'), { response: { status: 502, data: { detail: 'said ' + id } } })
    },
  },
}))

import { useDrainStatusRead } from './useDrainStatusRead'

const seen: Array<unknown> = []
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(1000) })

function Probe({ id = 'd1' }: { id?: string }) {
  seen.push(useDrainStatusRead('n1', id).readError)
  return null
}

beforeEach(() => { vi.useFakeTimers(); state.reads = 0; seen.length = 0 })
afterEach(() => { vi.useRealTimers() })

describe('useDrainStatusRead', () => {
  it('says a failed read from its first failure on, through every later try that fails again', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const m = await mount(createElement(QueryClientProvider, { client: qc }, createElement(Probe)))
    for (let i = 0; i < 4; i++) await tick()
    await m.unmount()
    expect(state.reads).toBeGreaterThan(3)
    const first = seen.findIndex((e) => e != null)
    expect(first).toBeGreaterThanOrEqual(0)
    expect(seen.slice(first).every((e) => e != null)).toBe(true)
  })

  it('never says another drain\'s failure when a drain read again begins its try', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const draw = (id: string) => createElement(QueryClientProvider, { client: qc }, createElement(Probe, { id }))
    const m = await mount(draw('dA'))
    await tick()
    await m.render(draw('dB'))
    await tick()
    seen.length = 0
    await m.render(draw('dA'))
    await tick()
    await m.unmount()
    const said = seen.filter((e) => e != null).map((e) => (e as { response: { data: { detail: string } } }).response.data.detail)
    expect(said.length).toBeGreaterThan(0)
    expect(said.every((s) => s === 'said dA')).toBe(true)
  })
})
