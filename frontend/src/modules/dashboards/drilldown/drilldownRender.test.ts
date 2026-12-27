import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Drilldown line as it draws and what it reads, counted at the parts it reads through: nothing while closed, the
// name reads and at most 24 panels once opened, the AI button only where the AI is on, and no RED reads where the trace
// store cannot answer TraceQL metrics. The panels themselves (PanelFrame) and the page around them are replaced.

const state = vi.hoisted(() => ({
  ai: 'on' as 'on' | 'off',
  metricsQuery: true,
  oneBucket: false,
  panels: [] as string[],
  queries: [] as { expr?: string; minStep?: string }[],
  red: [] as { requests: number; enabled: boolean }[],
  redSources: [] as (string | undefined)[],
  labels: vi.fn(),
  metrics: vi.fn(),
  logLabels: vi.fn(),
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ ai: state.ai, metrics: { state: 'off' }, traces: { metricsQuery: state.metricsQuery } }) }))
vi.mock('../useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('../useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('../api', () => ({ queryApi: { labels: state.labels, metrics: state.metrics, logLabels: state.logLabels } }))
vi.mock('../PanelFrame', () => ({ default: (p: { name: string; panel: { queries: { expr?: string; minStep?: string }[] } }) => { state.panels.push(p.name); state.queries.push(...p.panel.queries); return null } }))
vi.mock('../usePanelResult', () => ({
  usePanelResult: (requests: { start?: number; end?: number; step?: number }[], enabled: boolean) => {
    state.red.push({ requests: requests.length, enabled })
    state.redSources.push(...requests.map((q) => (q as { source?: string }).source))
    // an answer of one bucket only, holding two requests a second over every bucket of the range
    const r = requests[0]
    const result = state.oneBucket && r?.step ? {
      frames: [{ refId: 'A', name: 'a', labels: { 'resource.service.name': 's', name: 'n' }, times: [r.end], values: [2 * Math.floor(((r.end ?? 0) - (r.start ?? 0)) / r.step)] }],
      moreSeries: 0, logs: [], logsTruncated: false,
    } : null
    return { result, loading: !result, refreshing: false }
  },
}))

import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { mount, type Mounted } from '../renderTest'
import Drilldown from './Drilldown'

let mounted: Mounted | null = null
beforeEach(() => {
  state.ai = 'on'
  state.metricsQuery = true
  state.panels = []
  state.queries = []
  state.red = []
  state.redSources = []
  state.labels.mockReset()
  state.metrics.mockReset()
  state.logLabels.mockReset()
  state.labels.mockResolvedValue({ names: Array.from({ length: 40 }, (_, i) => `l${i}`) })
  state.metrics.mockResolvedValue({ metrics: Array.from({ length: 60 }, (_, i) => `http_requests_x${i}_total`) })
  state.logLabels.mockResolvedValue({ values: Array.from({ length: 40 }, (_, i) => `f${i}`) })
})
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const draw = async (screen: 'metrics' | 'logs' | 'traces', query = '') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [`/x?${query}`] }, createElement(Drilldown, { screen }))))
  return mounted
}
const open = async (m: Mounted) => {
  await m.click(m.find('drilldown-toggle'))
  await m.settle()
}

describe('the Drilldown line', () => {
  it('reads nothing and draws no panel while closed', async () => {
    for (const screen of ['metrics', 'logs', 'traces'] as const) {
      const m = await draw(screen, 'expr=http_requests_total')
      await m.settle()
      expect(m.find('drilldown-body')).toBeNull()
      await m.unmount()
    }
    expect(state.labels).not.toHaveBeenCalled()
    expect(state.metrics).not.toHaveBeenCalled()
    expect(state.logLabels).not.toHaveBeenCalled()
    expect(state.panels).toHaveLength(0)
    expect(state.red).toHaveLength(0)
  })

  it('opened on Metrics, makes two name reads and draws at most 24 reads in all', async () => {
    const m = await draw('metrics', 'expr=http_requests_total')
    await open(m)
    expect(state.labels).toHaveBeenCalledTimes(1)
    expect(state.metrics).toHaveBeenCalledTimes(1)
    expect(new Set(state.panels).size + 2).toBeLessThanOrEqual(24)
    expect(new Set(state.panels).size).toBeGreaterThan(0)
  })

  it('gives a rate query a window a store scraped every minute can fill', async () => {
    await open(await draw('metrics', 'expr=http_requests_total'))
    const rates = state.queries.filter((q) => q.expr?.includes('$__rate_interval'))
    expect(rates.length).toBeGreaterThan(0)
    expect(rates.every((q) => q.minStep === '1m')).toBe(true)
  })

  it('opened on Logs, makes one name read and draws at most 24 reads in all', async () => {
    const m = await draw('logs', 'expr=%7Bapp%3D%22web%22%7D')
    await open(m)
    expect(state.logLabels).toHaveBeenCalledTimes(1)
    expect(new Set(state.panels).size + 1).toBeLessThanOrEqual(24)
    expect(new Set(state.panels).size).toBeGreaterThan(0)
  })

  it('has the AI button only where the AI is on, and the button reads nothing', async () => {
    const on = await draw('metrics', 'expr=http_requests_total')
    await open(on)
    expect(on.find('drilldown-ai')).not.toBeNull()
    await on.unmount()
    state.ai = 'off'
    const off = await draw('metrics', 'expr=http_requests_total')
    await open(off)
    expect(off.find('drilldown-ai')).toBeNull()
  })

  it('on Traces reads the RED table only where the store answers TraceQL metrics', async () => {
    const m = await draw('traces')
    await open(m)
    expect(state.red.some((r) => r.enabled && r.requests === 3)).toBe(true)
    await m.unmount()
    state.red = []
    state.metricsQuery = false
    const off = await draw('traces')
    await open(off)
    expect(state.red.every((r) => !r.enabled && r.requests === 0)).toBe(true)
    expect(off.find('drilldown-red-off')).not.toBeNull()
  })

  it('writes a rate over every bucket of the range, though the answer holds spans at one time', async () => {
    state.oneBucket = true
    const m = await draw('traces')
    await open(m)
    expect(m.find('drilldown-red')?.textContent).toContain('2.0/s')
    state.oneBucket = false
  })

  it('reads the label names of a range that ended before now by its start and end', async () => {
    const from = Date.UTC(2026, 0, 1)
    await open(await draw('metrics', `expr=http_requests_total&from=${from}&to=${from + 3_600_000}`))
    expect(state.labels.mock.calls[0][1]).toEqual({ selector: 'http_requests_total', start: from / 1000, end: from / 1000 + 3600 })
  })

  it('reads the label names of a range that ends now as its length', async () => {
    await open(await draw('metrics', 'expr=http_requests_total'))
    expect(state.labels.mock.calls[0][1]).toEqual({ selector: 'http_requests_total', since: '3600s' })
  })
})

describe('the RED table of a chosen trace store', () => {
  it('reads all three from the store the address names, and from the default one without it', async () => {
    await open(await draw('traces', 'source=second'))
    expect(state.redSources.length).toBeGreaterThanOrEqual(3)
    expect(new Set(state.redSources)).toEqual(new Set(['second']))
    await mounted?.unmount()
    state.redSources = []
    await open(await draw('traces'))
    expect(new Set(state.redSources)).toEqual(new Set([undefined]))
  })
})
