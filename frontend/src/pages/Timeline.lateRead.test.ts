import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { useAnnotations } from '@/modules/dashboards/useAnnotations'
import { readTimeline } from '@/modules/dashboards/panels/consoleReads'
import type { TimelineResult } from '@/services/api'
import { client } from '@/services/api/client'
import { formatTime } from '@/utils/time'
import Timeline from './Timeline'

// Change History asks for a list past its time while the next takes long (late_ok), and says so when it is given one.
// The dashboards' annotations do not ask: they say no read time.

// the namespace the page's selector starts at, for the test ('' = its own default)
const picked = vi.hoisted(() => ({ namespace: '' }))
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>()
  return { ...react, useState: (initial: unknown) => react.useState(initial === '' && picked.namespace ? picked.namespace : initial) }
})
vi.mock('@/services/api/client', async (original) => ({ ...(await original<object>()), client: { get: vi.fn() } }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
type Layer = { source?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input && (input.source ?? 'base') === 'base') layers.push(input) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
const get = vi.mocked(client.get)
beforeEach(() => {
  layers.length = 0
  picked.namespace = ''
  get.mockReset().mockResolvedValue({ data: {} })
})

const AT = '2026-12-30T01:02:03Z'

function open(newerNotReady?: boolean, lng = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  qc.setQueryData(['namespaces'], [{ name: 'shop' }])
  const data: TimelineResult = {
    events: [],
    rollout_history: [],
    summary: { total_events: 0, normal_count: 0, warning_count: 0, time_range: { start: '', end: '' }, read_at: AT, newer_not_ready: newerNotReady },
  }
  qc.setQueryData(['timeline', picked.namespace || '*', 24, 'all'], data)
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n: i18n.cloneInstance({ lng }) }, createElement(QueryClientProvider, { client: qc }, createElement(Timeline))))
  return { qc, html, layer: layers[layers.length - 1] }
}

const run = async (qc: QueryClient, queryKey: unknown[]) => {
  const query = qc.getQueryCache().find({ queryKey, exact: true })
  await (query!.options.queryFn as (context: object) => Promise<unknown>)({ signal: new AbortController().signal })
  return get.mock.calls[get.mock.calls.length - 1]
}

describe('Change History read time', () => {
  it('says a newer list is not ready, on the page and to the chat', () => {
    for (const [lng, words] of [['en', 'A newer list is not ready yet. Press Refresh in a moment.'], ['ko', '새 목록은 아직 준비되지 않았습니다. 잠시 뒤 새로고침을 누르세요.']]) {
      const { html, layer } = open(true, lng)
      expect(html).toContain(words)
      expect(html).toContain(formatTime(AT))
      expect(layer?.data?.stats).toMatchObject({ read_at: AT, newer_not_ready: true })
    }
  })

  it('says only when it was read for a list that is not old', () => {
    const { html } = open()
    expect(html).toContain(`Read at ${formatTime(AT)}. A list this large`)
    expect(html).not.toContain('not ready')
  })

  it.each(['', 'shop'])('asks with late_ok (namespace "%s")', async (namespace) => {
    picked.namespace = namespace
    const { qc } = open()
    const [url, config] = await run(qc, ['timeline', namespace || '*', 24, 'all'])
    expect(url).toBe(namespace ? '/cluster/namespaces/shop/timeline' : '/cluster/timeline')
    expect(config?.params).toMatchObject({ late_ok: true })
  })

  it.each(['', 'shop'])("is not asked so by a dashboard's annotations (namespace \"%s\")", async (namespace) => {
    const qc = new QueryClient()
    const Marks = () => {
      useAnnotations({ namespace, rollouts: true, events: 'all', queries: [] }, true, Date.now() - 3_600_000, Date.now(), Date.now())
      return null
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Marks)))
    const [, config] = await run(qc, ['dashboards', 'annotations', namespace, 1, ''])
    expect(config?.params).toMatchObject({ shared: true })
    expect(config?.params).not.toHaveProperty('late_ok', true)
  })

  it('is not asked so by the annotation list panel', async () => {
    await readTimeline('self', 24, 500, '')
    expect(get.mock.calls[0]?.[1]?.params).not.toHaveProperty('late_ok')
  })
})
