import { afterEach, describe, expect, it, vi } from 'vitest'

// "Why is it empty?" inside a panel, with the real hooks behind both and the doors faked: its answer is of the range it
// was pressed in, and one press reads once.

const api = vi.hoisted(() => ({ labels: vi.fn(), instant: vi.fn(), logql: vi.fn(), logLabels: vi.fn(), range: vi.fn() }))
vi.mock('react-i18next', async (actual) => ({ ...(await actual<Record<string, unknown>>()), useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => `${key.replace('dashboards.', '')}${o?.condition ? `[${String(o.condition)}]` : ''} ` }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({ useAfter: () => false, useNearScreen: () => [{ current: null }, true], usePageVisible: () => true, useWidth: () => [{ current: null }, 800] }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: 'kind-a', features: { prometheus: { enabled: true, namespaceLimited: false }, logSearch: { enabled: true, backend: 'loki', clusters: ['kind-a'] } } as never, prometheus: { available: true } as never, can: () => true }) }
})
vi.mock('./exemplars', async (actual) => ({ ...(await actual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('./api', async (actual) => { const a = await actual<Record<string, Record<string, unknown>>>(); return { ...a, queryApi: { ...a.queryApi, labels: api.labels, instant: api.instant, logql: api.logql, logLabels: api.logLabels } } })
import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, type Mounted } from './renderTest'
import PanelFrame from './PanelFrame'
import type { Panel } from './model'
let m: Mounted | null = null
afterEach(async () => { await m?.unmount(); m = null })
const H = 3_600_000
const panel = { kind: 'logs', title: 'Logs', queries: [{ refId: 'A', store: 'loki', expr: '{app="shop"}' }] } as unknown as Panel
const T = Date.UTC(2026, 0, 1)
describe('the button in a panel whose range moves', () => {
  const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const el = (c: QueryClient, range: string, from: number, to: number) => createElement(QueryClientProvider, { client: c }, createElement(MemoryRouter, null, createElement(PanelFrame, { name: 'p1', panel, title: 'Logs', ctx: { cluster: 'kind-a', range, fromMs: from, toMs: to, scope: { variables: [], fromMs: from, toMs: to } } } as never)))
  const doors = () => {
    for (const f of Object.values(api)) f.mockReset()
    api.logql.mockResolvedValue({ lines: [], truncated: false })
    api.logLabels.mockImplementation(async (_c: string, o: { label?: string }) => ({ values: o.label ? ['cart'] : ['app'] }))
  }

  it('is not pressed in another range, one read before included', async () => {
    doors()
    const c = client()
    m = await mount(el(c, 'later', T + 3 * H, T + 4 * H))
    await m.settle()
    await m.render(el(c, 'earlier', T + H, T + 2 * H))
    await m.settle()
    await m.click(m.find('why-empty-ask'))
    await m.settle()
    expect(m.find('why-condition')).not.toBeNull()
    const read = api.logLabels.mock.calls.length
    await m.render(el(c, 'later', T + 3 * H, T + 4 * H))
    await m.settle()
    expect(m.find('why-condition')).toBeNull()
    expect(m.find('why-empty-ask')).not.toBeNull()
    expect(api.logLabels).toHaveBeenCalledTimes(read)
  })

  it('reads once however often the panel refreshes', async () => {
    for (const [range, from] of [['now-1h|now', 60_000], ['now/d|now', 0]] as const) {
      doors()
      const c = client()
      m = await mount(el(c, range, T, T + H))
      await m.settle()
      await m.click(m.find('why-empty-ask'))
      await m.settle()
      const read = api.logLabels.mock.calls.length
      for (let i = 1; i <= 3; i++) {
        await m.render(el(c, range, T + i * from, T + H + i * 60_000))
        await m.settle()
      }
      expect(api.logLabels, range).toHaveBeenCalledTimes(read)
      expect(m.find('why-condition'), range).not.toBeNull()
      await m.unmount()
      m = null
    }
  })

  it('keys the answer by the ends where the host names no range, as Explore does', async () => {
    doors()
    const c = client()
    m = await mount(el(c, '', T + 3 * H, T + 4 * H))
    await m.settle()
    await m.click(m.find('why-empty-ask'))
    await m.settle()
    const read = api.logLabels.mock.calls.length
    await m.render(el(c, '', T + H, T + 2 * H))
    await m.settle()
    expect(m.find('why-condition')).toBeNull()
    expect(api.logLabels).toHaveBeenCalledTimes(read)
  })
})
