import { afterEach, describe, expect, it, vi } from 'vitest'

// The trace drawer takes the cluster to read from the address (?traceCluster=) when it is not the cluster chosen in the
// console: an exemplar of a dashboard that reads another cluster opens its trace there, as the person (what the person may
// not read on that cluster is that cluster's refusal), and the span links, which lead to the screens of the console's own
// cluster, are not drawn for it.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: object) => (o ? `${key}:${JSON.stringify(o)}` : key) }) }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { subtitle?: unknown; children?: unknown }) => [props.subtitle, props.children] }))
const told = vi.hoisted(() => [] as Array<{ data?: Record<string, unknown> }>)
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (layer: { data?: Record<string, unknown> }) => { told.push(layer) } }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [] }) }))
vi.mock('../strings', () => ({}))
vi.mock('./TraceWaterfall', () => ({
  default: (props: { cluster: string; renderSpanActions?: unknown; store?: { source?: string } }) => `waterfall:${props.cluster}:${props.renderSpanActions ? 'links' : 'no-links'}:store=${props.store?.source ?? ''}`,
}))

import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { mount, type Mounted } from '../renderTest'
import { ClusterContext } from '@/contexts/ClusterContext'
import { traceKey } from '../queries'
import { queryApi } from '../api'
import TraceDrawer from './TraceDrawer'
import TraceSearchTable from './TraceSearchTable'
import { panelReadOf } from '../usePanelResult'
import { traceClusterOf, traceIdOf, withTrace, withoutTrace } from './traceParam'
import type { TraceAnswer } from './traceModel'

const ID = 'ab12cd'
const trace: TraceAnswer = { traceId: ID, total: 1, hidden: 0, errors: 0, truncated: false, spans: [{ spanId: 'a', name: 'GET /orders', service: 'checkout', start: '2026-01-01T00:00:00Z', durationMs: 5 }] }

describe('the address of a trace and its cluster', () => {
  it('names the cluster only when one is given, and takes both out together', () => {
    expect(withTrace('?var-ns=web', ID)).toBe(`?var-ns=web&trace=${ID}`)
    expect(withTrace('?var-ns=web', ID, 'c2')).toBe(`?var-ns=web&trace=${ID}&traceCluster=c2`)
    expect(withTrace(`?trace=old&traceCluster=c9`, ID)).toBe(`?trace=${ID}`)
    expect(traceClusterOf(`?trace=${ID}&traceCluster=c2`)).toBe('c2')
    expect(traceClusterOf(`?trace=${ID}`)).toBeNull()
    expect(traceIdOf(`?trace=${ID}&traceCluster=c2`)).toBe(ID)
    expect(withoutTrace(`?var-ns=web&trace=${ID}&traceCluster=c2`)).toBe('?var-ns=web')
    expect(withoutTrace(`?trace=${ID}&traceCluster=c2`)).toBe('')
    expect(withTrace('', ID, 'c2', 'second')).toBe(`?trace=${ID}&traceCluster=c2&traceSource=second`)
    expect(withTrace(`?trace=old&traceSource=second`, ID)).toBe(`?trace=${ID}`)
    expect(withoutTrace(`?trace=${ID}&traceSource=second`)).toBe('')
  })
})

let mounted: Mounted | undefined
afterEach(async () => {
  await mounted?.unmount()
  mounted = undefined
})

async function open(search: string, selected: string): Promise<string> {
  const client = new QueryClient()
  for (const c of ['c1', 'c2']) client.setQueryData(traceKey(c, ID), trace)
  client.setQueryData(traceKey('c1', ID, undefined, 'second'), { ...trace, truncated: true, total: 7 })
  mounted = await mount(
    createElement(QueryClientProvider, { client },
      createElement(ClusterContext.Provider, { value: { currentCluster: selected } as never },
        createElement(MemoryRouter, { initialEntries: [`/dashboards/d-1${search}`] }, createElement(TraceDrawer)))),
  )
  await mounted.settle()
  return mounted.text()
}

describe('the trace drawer', () => {
  it('reads the cluster the address names and draws no span links for it', async () => {
    const text = await open(`?trace=${ID}&traceCluster=c2`, 'c1')
    expect(text).toContain('"cluster":"c2"')
    expect(text).toContain('waterfall:c2:no-links')
  })

  it('reads the trace store the address names, not the one `source` names', async () => {
    const asked = vi.spyOn(queryApi, 'trace').mockResolvedValue(trace)
    await open(`?trace=cd34&traceSource=second&source=logs`, 'c1')
    expect(asked.mock.calls[0]?.[6]).toBe('second')
    await mounted!.settle()
    // "Compare with the store" asks the store the trace came from
    expect(mounted!.text()).toContain('store=second')
    expect(told.at(-1)?.data?.trace_store).toBe('second')
    asked.mockRestore()
  })

  it('reads the rest of a long trace from the store it was read from', async () => {
    const asked = vi.spyOn(queryApi, 'trace').mockResolvedValue(trace)
    await open(`?trace=${ID}&traceSource=second`, 'c1')
    await mounted!.click(mounted!.find('trace-view-read-rest'))
    await mounted!.settle()
    expect(asked.mock.calls.at(-1)?.[6]).toBe('second')
    asked.mockRestore()
  })

  it("does not draw the default store's read of the same ID for another store", async () => {
    const asked = vi.spyOn(queryApi, 'trace').mockResolvedValue(trace)
    await open(`?trace=${ID}&traceSource=other`, 'c1')
    expect(asked.mock.calls[0]?.[6]).toBe('other')
    asked.mockRestore()
  })

  it('reads the cluster chosen in the console when the address names none, with the span links', async () => {
    const text = await open(`?trace=${ID}`, 'c1')
    expect(text).toContain('"cluster":"c1"')
    expect(text).toContain('waterfall:c1:links')
  })
})

describe('the rows of a trace search', () => {
  it('open the trace on the cluster the search read, not the one chosen in the console', async () => {
    const search = { cluster: 'c2', expr: '{}', start: '2026-01-01T00:00:00Z', end: '2026-01-01T01:00:00Z', limit: 20, spss: 3, source: 'second' }
    mounted = await mount(
      createElement(QueryClientProvider, { client: new QueryClient() },
        createElement(ClusterContext.Provider, { value: { currentCluster: 'c1' } as never },
          createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1'] },
            createElement(TraceSearchTable, { traces: [{ traceId: ID, rootServiceName: 'checkout', rootTraceName: 'GET /orders', startTimeUnixNano: '1767225600000000000', durationMs: 5 }] as never, title: 't', search })))),
    )
    await mounted.settle()
    const link = mounted.find('trace-search-link')
    expect(link?.attributes.href).toContain(`trace=${ID}&traceCluster=c2&traceSource=second`)
  })
})

describe('a table of two searches', () => {
  it('keeps each row on the cluster and store that found it', () => {
    const answer = (cluster: string, source: string | undefined, traceId: string) => ({
      pending: false, failed: false, error: null, skipped: false, stopped: false, dataUpdatedAt: 1,
      data: { frames: [], moreSeries: 0, logs: [], logsTruncated: false, traces: [{ traceId, matched: 1, spans: [] }], search: { cluster, source, expr: '{}', start: '', end: '', limit: 20, spss: 3 } },
    })
    const { read } = panelReadOf(null, [answer('c2', 'second', 'aa11'), answer('c2', undefined, 'bb22')] as never)
    expect(read.result?.traces?.map((t) => [t.traceId, t.from])).toEqual([['aa11', { cluster: 'c2', source: 'second' }], ['bb22', { cluster: 'c2', source: undefined }]])
  })

  it('links a row by where it was found', async () => {
    mounted = await mount(
      createElement(QueryClientProvider, { client: new QueryClient() },
        createElement(ClusterContext.Provider, { value: { currentCluster: 'c1' } as never },
          createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1'] },
            createElement(TraceSearchTable, { traces: [{ traceId: ID, matched: 1, spans: [], from: { cluster: 'c2', source: 'second' } }], title: 't' })))),
    )
    await mounted.settle()
    expect(mounted.find('trace-search-link')?.attributes.href).toContain(`trace=${ID}&traceCluster=c2&traceSource=second`)
  })
})
