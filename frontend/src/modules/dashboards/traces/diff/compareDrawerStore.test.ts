import { afterEach, describe, expect, it, vi } from 'vitest'

const trace = vi.hoisted(() => vi.fn())
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../strings', () => ({}))
vi.mock('../../api', () => ({ queryApi: { trace } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('./TraceDiffTable', () => ({ default: () => null }))
vi.mock('../TraceInsights', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: () => null }))

import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { mount, type Mounted } from '../../renderTest'
import TraceCompareDrawer from './TraceCompareDrawer'
import { withCompare } from './compareParam'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('the comparison of two traces', () => {
  it('reads each from the cluster and store its row came from', async () => {
    trace.mockResolvedValue({ spans: [] })
    const search = withCompare('', 'a1', 'b2', [{ cluster: 'c2', source: 'second' }, undefined])
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: [`/x${search}`] }, createElement(TraceCompareDrawer))))
    await new Promise((r) => setTimeout(r, 20))
    expect(trace.mock.calls.map((c) => [c[0], c[1], c[6]])).toEqual([['c2', 'a1', 'second'], ['kind-a', 'b2', undefined]])
  })
})
