import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { traceKey } from '../queries'
import { TraceView } from './TraceDrawer'
import type { TraceAnswer } from './traceModel'

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const trace: TraceAnswer = {
  traceId: 'ab12', total: 1, hidden: 0, errors: 0, truncated: false,
  spans: [{ spanId: 'a', name: 'GET /orders', service: 'checkout', start: '2026-01-01T00:00:00Z', durationMs: 5 }],
}

// a client whose trace query holds an answer and then a failed read, as after "Read again" failed
function drawn(failure: boolean, withData: boolean): string {
  const client = new QueryClient()
  const key = traceKey('c', 'ab12', undefined, undefined)
  if (withData) client.setQueryData(key, trace)
  if (failure) {
    const q = client.getQueryCache().build(client, { queryKey: key })
    q.setState({ ...q.state, status: 'error', error: new Error('boom'), fetchStatus: 'idle', errorUpdateCount: 1 })
  }
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(I18nextProvider, { i18n }, createElement(TraceView, { cluster: 'c', traceId: 'ab12' }))))
}

describe('a failed read again (JG-G5)', () => {
  it('keeps the trace on screen with the reason and a Read again button', () => {
    const html = drawn(true, true)
    expect(html).toContain('data-testid="trace-waterfall"')
    expect(html).toContain('data-testid="trace-view-stale"')
    expect(html).toContain('boom')
    expect(html).toContain('data-testid="trace-view-reload"')
    expect(html).not.toContain('data-testid="trace-view-error"')
  })
  it('draws no note after a good read (a never-read failure is traceReadView\'s case: a fresh mount asks again)', () => {
    const good = drawn(false, true)
    expect(good).toContain('data-testid="trace-waterfall"')
    expect(good).not.toContain('trace-view-stale')
  })
})
