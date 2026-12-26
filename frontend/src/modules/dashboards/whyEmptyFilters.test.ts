import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The "Why is it empty?" button looks at the viewer's filters before the scrape targets: one read of a label's values per filter key,
// a fixed sentence for the answer, and the targets are read only when the filters are not the reason.

await vi.hoisted(async () => (await import('./panels/fakeDom')).installFakeDom())

const api = vi.hoisted(() => ({ labels: vi.fn(), get: vi.fn() }))
vi.mock('./api', () => ({ queryApi: { labels: api.labels }, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('@/services/api/client', () => ({ client: { get: api.get } }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import dashboardsEn from './locales/en.json'
import { injectPromQL, type AdhocFilter } from './adhoc'
import { byTestId, propsOf, type FakeNode, walk } from './panels/fakeDom'
import WhyEmpty from './WhyEmpty'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { ...en, ...dashboardsEn } } }, interpolation: { escapeValue: false } })
})

let root: Root | null = null
let container: FakeNode
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  api.labels.mockReset()
  api.get.mockReset()
})

const f = (key: string, operator: string, value: string): AdhocFilter => ({ key, operator, value })
const SERIES = [{ job: 'api', env: 'prod' }, { job: 'web', env: 'dev' }]

/** The label values of the metric's series that the selector's equality matchers keep. */
function labelsOf(series: Record<string, string>[], cut?: number) {
  return async (_cluster: string, opts: { label?: string; selector?: string }) => {
    const eq = [...(opts.selector ?? '').matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]] as const)
    const kept = series.filter((s) => eq.every(([k, v]) => s[k] === v))
    const label = opts.label ?? ''
    const values = [...new Set(kept.flatMap((s) => (label === '__name__' ? ['up'] : s[label] !== undefined ? [s[label]] : [])))]
    return { available: true, values: cut ? values.slice(0, cut) : values, truncated: cut ? values.length > cut : false }
  }
}

async function ask(filters: AdhocFilter[], expr = 'up') {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const injected = injectPromQL(expr, filters).expr
  const draw = (since: string) => act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(I18nextProvider, { i18n }, createElement(WhyEmpty, { cluster: 'c1', exprs: [injected], filters, since }))))
  })
  await draw('3600s')
  await act(async () => { propsOf(byTestId(container, 'why-empty-ask')!).onClick?.({}) })
  // the reads and the render that follows them
  const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
  await settle()
  return async (since: string) => { await draw(since); await settle() }
}
const text = () => walk(container).map((n) => (n.nodeType === 3 ? n.nodeValue ?? '' : '')).join(' ')

describe('why-empty with filters', () => {
  it('says a label the metric lacks, and reads no scrape targets', async () => {
    api.labels.mockImplementation(labelsOf(SERIES))
    await ask([f('region', '=', 'eu')])
    expect(byTestId(container, 'why-empty-label-missing')?.textContent).toBe('The metric has no label region, so the filter on it leaves nothing.')
    expect(api.get).not.toHaveBeenCalled()
  })

  it('says a value the label does not have, with the values it has', async () => {
    api.labels.mockImplementation(labelsOf(SERIES))
    await ask([f('env', '=', 'staging')])
    expect(byTestId(container, 'why-empty-no-match')?.textContent).toBe('No series matches env = staging. env has: prod, dev')
    expect(api.get).not.toHaveBeenCalled()
  })

  it('reads once a press: a range that grows with the clock (today so far) asks nothing again', async () => {
    api.labels.mockImplementation(labelsOf(SERIES))
    const refresh = await ask([f('env', '=', 'staging')])
    const read = api.labels.mock.calls.length
    for (const since of ['3660s', '3720s', '3780s']) await refresh(since)
    expect(api.labels).toHaveBeenCalledTimes(read)
    expect(byTestId(container, 'why-empty-no-match')).toBeDefined()
  })

  it('says each filter matches alone but not together', async () => {
    api.labels.mockImplementation(labelsOf(SERIES))
    await ask([f('job', '=', 'api'), f('env', '=', 'dev')])
    expect(byTestId(container, 'why-empty-together')).toBeDefined()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('reads the label values through the selector without the filters, over the panel range, once a key, then once through the selector with every filter', async () => {
    api.labels.mockImplementation(labelsOf(SERIES))
    const filters = [f('job', '=', 'api'), f('env', '=', 'dev')]
    await ask(filters)
    const calls = api.labels.mock.calls.map((c) => [c[1].label, c[1].selector, c[1].since])
    // each filter keeps something alone, so the last read asks whether any series keeps all of them: only then "together" is said (the answer here is none)
    expect(calls).toEqual([['job', 'up', '3600s'], ['env', 'up', '3600s'], ['__name__', injectPromQL('up', filters).expr, '3600s']])
  })

  it('goes on to the scrape targets when the filters are not the reason', async () => {
    api.labels.mockImplementation(labelsOf(SERIES))
    api.get.mockResolvedValue({ data: { available: true, targets: [{ job: 'api', instance: 'a:1', health: 'up' }] } })
    await ask([f('env', '=', 'prod')])
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(byTestId(container, 'why-empty-up')).toBeDefined()
    expect(byTestId(container, 'why-empty-no-match')).toBeUndefined()
  })

  it('says why a read of the labels failed and does not call that "no filter problem"', async () => {
    api.labels.mockRejectedValue({ response: { status: 403, data: { detail: 'not allowed in this namespace' } }, message: 'x' })
    await ask([f('env', '=', 'prod')])
    expect(byTestId(container, 'why-empty-filters-failed')?.textContent).toBe('The filters could not be checked: not allowed in this namespace')
    expect(api.get).not.toHaveBeenCalled()
  })

  it('reads at most nine times for eight filters on eight keys', async () => {
    const wide = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`k${i}`, 'v']))
    api.labels.mockImplementation(labelsOf([wide]))
    await ask(Array.from({ length: 8 }, (_, i) => f(`k${i}`, '=', 'v')))
    expect(api.labels.mock.calls.length).toBeLessThanOrEqual(9)
  })

  it('without filters it is the button it was: only the scrape targets are read', async () => {
    api.get.mockResolvedValue({ data: { available: true, targets: [{ job: 'api', instance: 'a:1', health: 'up' }] } })
    await ask([])
    expect(api.labels).not.toHaveBeenCalled()
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(text()).toContain('Every target')
  })

  it('reads nothing until the button is pressed', async () => {
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const client = new QueryClient()
    await act(async () => {
      root!.render(createElement(QueryClientProvider, { client }, createElement(I18nextProvider, { i18n }, createElement(WhyEmpty, { cluster: 'c1', exprs: ['up{env="prod"}'], filters: [f('env', '=', 'prod')] }))))
    })
    expect(api.labels).not.toHaveBeenCalled()
    expect(api.get).not.toHaveBeenCalled()
  })
})
