import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import type { Panel } from '../model'
import { addDashboardsStrings } from '../strings'
import { interpolateText } from '../variables'
import type { TraceAnswer } from '../traces/traceModel'
import { byTestId, walk, type FakeNode } from './fakeDom'
import TracesPanel from './TracesPanel'

// A traces panel's saved span filters hold the dashboard's variables: the first search is their written value, and a
// variable changed while the panel is open starts the waterfall again from the new one.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

let root: Root | null = null
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

const T0 = Date.UTC(2026, 11, 4, 0, 10, 0)
const TRACE: TraceAnswer = {
  traceId: '0af7651916cd43dd8448eb211c80319c', total: 2, hidden: 0, errors: 0, truncated: false,
  spans: [
    { spanId: 'a', service: 'api', namespace: 'apps', name: 'GET /a', start: new Date(T0).toISOString(), durationMs: 10 },
    { spanId: 'b', service: 'db', namespace: 'apps', name: 'select', start: new Date(T0 + 1).toISOString(), durationMs: 5, parentSpanId: 'a' },
  ],
}
const panel = { kind: 'traces', queries: [], options: { spanFilters: { serviceName: '$service', matchesOnly: true } } } as unknown as Panel
const scopeOf = (service: string) => ({ variables: [{ name: 'service', kind: 'textbox', value: [service], text: [service], options: [] }], fromMs: T0, toMs: T0 + 1000 }) as never

const tree = (service: string) => {
  const container = (document as unknown as { container: () => FakeNode }).container
  return { container, el: createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(TracesPanel, {
    panel, title: 't', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false, trace: TRACE } as never, fromMs: T0, toMs: T0 + 1000, cluster: 'c1',
    writeText: (s: string) => interpolateText(s, scopeOf(service)),
  })))) }
}
const searchValue = (c: FakeNode) => {
  const input = byTestId(c, 'trace-span-search') as FakeNode
  return String(input.value ?? input.attributes.value ?? '')
}
const rows = (c: FakeNode) => walk(c).filter((n) => n.attributes['data-testid'] === 'trace-span-row')

describe('a traces panel with span filters that hold a variable', () => {
  it('starts with the variable written in, and shows only the matching spans for "matches only"', async () => {
    const { container, el } = tree('api')
    const c = container()
    root = createRoot(c as unknown as Element)
    await act(async () => { root!.render(el) })
    expect(searchValue(c)).toBe('service=api')
    expect(rows(c).map((n) => n.attributes['data-span'])).toEqual(['a'])
  })

  it('starts again from the new value when the variable changes while the panel is open', async () => {
    const first = tree('api')
    const c = first.container()
    root = createRoot(c as unknown as Element)
    await act(async () => { root!.render(first.el) })
    expect(searchValue(c)).toBe('service=api')
    await act(async () => { root!.render(tree('db').el) })
    expect(searchValue(c)).toBe('service=db')
    expect(rows(c).map((n) => n.attributes['data-span'])).toEqual(['b'])
  })
})
