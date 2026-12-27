import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The service panel as it draws and what it reads: the names alone until a service is chosen, then two instant queries
// and one search; a plain line where the cluster has no span metrics.

const state = vi.hoisted(() => ({ store: 'tempo' as string, traces: 'on' as string, namespaces: null as string[] | null, services: ['web'] as string[], available: true, instant: vi.fn(), search: vi.fn() }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ traces: { state: state.traces } }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ namespacesOn: () => state.namespaces }) }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('../useTraceStore', () => ({ useTraceStore: () => state.store }))
// the window layer (focus and Escape) has its own test; this DOM has no focus
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: (p: { children: unknown }) => p.children }))
vi.mock('../api', () => ({ queryApi: { instant: state.instant }, traceApi: { search: state.search } }))
const answer = (_c: string, q: string) => Promise.resolve({ available: state.available, results: q.startsWith('group by (service_name)') ? state.services.map((s) => ({ metric: { service_name: s }, value: 1 })) : q.includes('SERVER') ? [{ metric: { span_name: 'GET /a' }, value: 40 }] : [] })
// the reads of a chosen service: every instant query but the names
const serviceReads = () => state.instant.mock.calls.filter((c) => !(c[1] as string).startsWith('group by')).length
vi.mock('@/components/ui/Select', () => ({
  default: (p: { options: { value: string }[]; onChange: (v: string) => void; testId: string }) =>
    createElement('button', { type: 'button', 'data-testid': p.testId, onClick: () => p.onChange(p.options[1].value) }),
}))

import { createElement, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { mount, type Mounted } from '../renderTest'
import ServiceDetailPanel from './ServiceDetailPanel'

let mounted: Mounted | null = null
beforeEach(() => {
  state.store = 'tempo'
  state.traces = 'on'
  state.namespaces = null
  state.services = ['web']
  state.instant.mockReset()
  state.search.mockReset()
  state.instant.mockImplementation(answer)
  state.search.mockResolvedValue({ traces: [{ traceId: 'aa', matched: 1, spans: [{ spanId: 's', name: 'GET /a', start: '', durationMs: 90 }] }] })
})
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const draw = async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(ServiceDetailPanel, { cluster: 'c1', fromMs: 0, toMs: 3_600_000, rangeNow: () => null, onClose: () => undefined }))))
  await mounted.settle()
  return mounted
}

describe('the service panel', () => {
  it('reads the names, then three reads for the chosen service', async () => {
    const m = await draw()
    expect(state.instant).toHaveBeenCalledTimes(1)
    expect(state.instant.mock.calls[0][1]).toBe('group by (service_name) (present_over_time(traces_span_metrics_calls_total[3600s]))')
    expect(state.instant.mock.calls[0][2]).toBe(3600)
    expect(state.search).not.toHaveBeenCalled()
    await m.click(m.find('service-detail-service'))
    await m.settle()
    await m.settle()
    expect(serviceReads()).toBe(2)
    expect(state.search).toHaveBeenCalledTimes(1)
    expect(state.search.mock.calls[0][1]).toBe('{ resource.service.name = "web" && duration > 40ms } | select(name)')
    expect(state.search.mock.calls[0][2]).toMatchObject({ limit: 50, spss: 3 })
    expect(mounted!.find('service-detail-endpoints-row')).not.toBeNull()
    expect(mounted!.find('service-detail-database-empty')).not.toBeNull()
    expect(mounted!.find('service-detail-span')).not.toBeNull()
  })

  it('searches again for another range that ends at the same moment', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    for (const fromMs of [0, 1_800_000]) {
      await mounted?.unmount()
      mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(ServiceDetailPanel, { cluster: 'c1', fromMs, toMs: 3_600_000, rangeNow: () => null, onClose: () => undefined }))))
      await mounted.settle()
      await mounted.click(mounted.find('service-detail-service'))
      await mounted.settle()
      await mounted.settle()
    }
    expect(state.search).toHaveBeenCalledTimes(2)
    expect(state.search.mock.calls[1][2]).toMatchObject({ start: new Date(1_800_000).toISOString() })
  })

  it('reads nothing again when the dashboard\'s refresh moves the range, until Refresh is pressed', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const panel = (toMs: number) => createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(ServiceDetailPanel, { cluster: 'c1', fromMs: toMs - 3_600_000, toMs, rangeNow: () => ({ fromMs: later - 3_600_000, toMs: later }), onClose: () => undefined })))
    const toMs = 3_600_000
    // ten minutes on with the dashboard's own range unmoved (no auto refresh)
    const later = toMs + 600_000
    const Moving = () => {
      const [to, setTo] = useState(toMs)
      tick = () => setTo((v) => v + 60_000)
      return panel(to)
    }
    let tick = () => {}
    mounted = await mount(createElement(Moving))
    await mounted.settle()
    await mounted.click(mounted.find('service-detail-service'))
    await mounted.settle()
    await mounted.settle()
    const { act } = await import('react')
    for (let i = 0; i < 4; i++) await act(async () => { tick() })
    await mounted.settle()
    expect(serviceReads()).toBe(2)
    expect(state.search).toHaveBeenCalledTimes(1)
    await mounted.click(mounted.find('service-detail-refresh'))
    await mounted.settle()
    await mounted.settle()
    expect(serviceReads()).toBe(4)
    expect(state.search).toHaveBeenCalledTimes(2)
    expect(state.search.mock.calls[1][2]).toMatchObject({ end: new Date(later).toISOString() })
    expect(state.instant.mock.calls.at(-1)![2]).toBe(later / 1000)
  })

  it.each([['off', 'tempo'], ['on', 'jaeger']])('sends no search where the trace store is %s (%s)', async (traces, store) => {
    state.traces = traces
    state.store = store
    const m = await draw()
    await m.click(m.find('service-detail-service'))
    await m.settle()
    await m.settle()
    expect(m.find('service-detail-no-search')).not.toBeNull()
    expect(state.search).not.toHaveBeenCalled()
  })

  it.each([['unknown', 'unreadable'], ['off', 'unreadable']])('says the trace store could not be read, not that it is another kind (%s, %s)', async (traces, store) => {
    state.traces = traces
    state.store = store
    const m = await draw()
    await m.click(m.find('service-detail-service'))
    await m.settle()
    await m.settle()
    expect(m.find('service-detail-store-unread')!.textContent).toBe('dashboards.serviceDetail.storeUnread')
    expect(m.find('service-detail-no-search')).toBeNull()
    expect(state.search).not.toHaveBeenCalled()
  })

  it.each([[null, 'dashboards.serviceDetail.noMetrics'], [['shop'], 'dashboards.serviceDetail.noMetricsLimited']])('says there are no span metrics (namespaces %s) and reads nothing more', async (namespaces, text) => {
    state.services = []
    state.namespaces = namespaces
    await draw()
    expect(mounted!.find('service-detail-no-metrics')!.textContent).toBe(text)
    expect(state.instant).toHaveBeenCalledTimes(1)
  })
})

describe('the Service details window of a cluster with no Prometheus', () => {
  it('says there is none to read, not that it has no span metrics', async () => {
    state.available = false
    const m = await draw()
    await vi.waitFor(() => expect(m.find('service-detail-no-metrics')).not.toBeNull())
    expect(m.text()).toContain('dashboards.panel.noPrometheus')
    state.available = true
    await m.unmount()
  })
})
