import { afterEach, describe, expect, it, vi } from 'vitest'

// The reason "Why is it empty?" gave is of one store and one namespace: a panel that now reads another with the same query
// offers the press again. The panel is drawn by react; the reads are replaced.

const api = vi.hoisted(() => ({ labels: vi.fn(), instant: vi.fn(), logql: vi.fn(), logLabels: vi.fn(), range: vi.fn() }))
vi.mock('react-i18next', async (actual) => ({ ...(await actual<Record<string, unknown>>()), useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => `${key.replace('dashboards.', '')}${o?.condition ? `[${String(o.condition)}]` : ''} ` }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({ useAfter: () => false, useNearScreen: () => [{ current: null }, true], usePageVisible: () => true, useWidth: () => [{ current: null }, 800] }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('./panelSources', async (actual) => ({ ...(await actual<Record<string, unknown>>()), missingSourcesOf: () => new Map() }))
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
let m: Mounted | null = null
afterEach(async () => { await m?.unmount(); m = null })
let ranged = true
const T = Date.UTC(2026, 0, 1)
const H = 3_600_000
const el = (c: QueryClient, source: string | undefined, namespace: string | undefined) => createElement(QueryClientProvider, { client: c }, createElement(MemoryRouter, null, createElement(PanelFrame, {
  name: 'p1', title: 'Logs', panel: { kind: 'logs', title: 'Logs', queries: [{ refId: 'A', store: 'loki', expr: '{app="shop"}', ...(source ? { source } : {}) }] },
  ctx: { cluster: 'kind-a', ...(ranged ? { range: 'now-1h|now' } : {}), fromMs: T, toMs: T + H, scope: { variables: [], fromMs: T, toMs: T + H }, ...(namespace ? { namespace } : {}) },
} as never)))
async function go(from: [string | undefined, string | undefined], to: [string | undefined, string | undefined]) {
  for (const f of Object.values(api)) f.mockReset()
  api.logql.mockResolvedValue({ lines: [], truncated: false })
  // the values of `app` where the reads go: the first place holds cart, the second pay
  api.logLabels.mockImplementation(async (_c: string, o: { label?: string; source?: string; namespace?: string }) => ({ values: !o.label ? ['app'] : o.source === to[0] && o.namespace === to[1] ? ['pay'] : ['cart'] }))
  const c = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  m = await mount(el(c, ...from))
  await m.settle()
  await m.click(m.find('why-empty-ask'))
  await m.settle()
  const first = m.find('why-condition')?.textContent
  await m.render(el(c, ...to))
  await m.settle()
  const lines = api.logql.mock.calls.length
  return { first, then: m.find('why-condition')?.textContent ?? null, button: m.find('why-empty-ask') !== null, panelReads: lines, labelReads: api.logLabels.mock.calls.map((x) => [x[1].label ?? '(names)', x[1].source ?? '', x[1].namespace ?? '']) }
}
describe('the reason after the panel reads another place with the same query', () => {
  it('another registered store', async () => {
    const r = await go(['a', undefined], ['b', undefined])
    expect(r.button || !!r.then?.includes('pay')).toBe(true)
  })
  it('Explore: no named range, fixed times, the namespace chip removed', async () => {
    ranged = false
    const r = await go([undefined, 'shop'], [undefined, undefined])
    ranged = true
    expect(r.button || !!r.then?.includes('pay')).toBe(true)
  })
  it('another namespace', async () => {
    const r = await go([undefined, 'shop'], [undefined, 'pay'])
    expect(r.button || !!r.then?.includes('pay')).toBe(true)
  })
})
