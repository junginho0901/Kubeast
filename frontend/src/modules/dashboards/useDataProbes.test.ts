import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

const run = vi.hoisted(() => vi.fn())
vi.mock('./queries', async (original) => ({ ...(await original<typeof import('./queries')>()), runRequest: run }))

import { mount } from '@/testing/renderTest'
import { planProbes } from './dataProbe'
import type { Panel } from './model'
import type { PanelContext } from './queries'
import { useDataProbes } from './useDataProbes'

const TO = Date.UTC(2026, 11, 9, 6, 0, 0)
const CTX: PanelContext = { cluster: 'kind-a', fromMs: TO - 3_600_000, toMs: TO, widthPx: 800, utcOffsetSec: 0, scope: { variables: [], fromMs: TO - 3_600_000, toMs: TO } }

// two metrics stores of one cluster: the same query of each is a read of its own, answered by that store
describe('the reads of the data conditions', () => {
  it('ask each store the same query names', async () => {
    const panel = (source?: string): Panel => ({ kind: 'timeseries', title: 'p', queries: [{ refId: 'A', expr: 'up', ...(source ? { source } : {}) }] })
    const plan = planProbes([{ id: 'a', panels: [panel()] }, { id: 'b', panels: [panel('long-term')] }], CTX)
    expect(plan.requests.size).toBe(2)
    run.mockImplementation(async (r: { source?: string }) => ({
      frames: r.source ? [] : [{ refId: 'A', name: '', labels: {}, times: [1], values: [1] }], moreSeries: 0,
    }))
    let out: Record<string, boolean | undefined> = {}
    const Probe = () => { out = useDataProbes(plan, true); return null }
    const mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Probe)))
    await mounted.settle()
    await mounted.unmount()
    expect(run).toHaveBeenCalledTimes(2)
    expect([...plan.requests.entries()].map(([k, r]) => [(r as { source?: string }).source ?? '', out[k]])).toEqual([['', true], ['long-term', false]])
  })
})
