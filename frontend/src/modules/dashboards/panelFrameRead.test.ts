import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('./screenHooks', async (original) => ({
  ...(await original<typeof import('./screenHooks')>()),
  useNearScreen: () => [{ current: null }, true],
  useWidth: () => [{ current: null }, 400],
  usePageVisible: () => true,
}))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import type { Panel } from './model'
import { panelRequests, requestKey } from './queries'
import PanelFrame from './PanelFrame'

// The panel frame as it draws an answer that was read: what it says when nothing, or nothing but empty values, came
// back (the number of queries sent, that every value is empty), and the frame of a panel with a transparent ground. The
// answer is put in the query cache under the key of the panel's own request, so the frame reads it as it reads a fetch.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const FROM = 1_700_000_000_000
const TO = FROM + 3_600_000
const ctx = { cluster: 'kind-a', fromMs: FROM, toMs: TO, scope: { variables: [], fromMs: FROM, toMs: TO, interval: '', intervalMs: 0 } }
const panel: Panel = { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up' }, { refId: 'B', expr: 'down' }] }

function frameWith(p: Panel, frames: object[] | null): string {
  const client = new QueryClient()
  if (frames) {
    for (const r of panelRequests(p, { ...ctx, widthPx: 400 })) client.setQueryData(requestKey(r), { frames, moreSeries: 0, logs: [], logsTruncated: false })
  }
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(I18nextProvider, { i18n }, createElement(PanelFrame, { name: 'p1', panel: p, title: p.title ?? '', ctx }))))
}

describe('a panel whose answer came back empty', () => {
  it('says how many queries were sent and answered with nothing', () => {
    const html = frameWith(panel, [])
    expect(html).toContain('data-testid="panel-no-data"')
    expect(html).toContain('the queries sent (2) were answered with nothing')
  })

  it('says every value came back empty, beside the series', () => {
    const html = frameWith(panel, [{ refId: 'A', name: 'a', labels: {}, times: [1, 2], values: [null, null] }])
    expect(html).toContain('every value empty')
    const some = frameWith(panel, [{ refId: 'A', name: 'a', labels: {}, times: [1, 2], values: [null, 3] }])
    expect(some).not.toContain('every value empty')
  })

  it('says in its middle that the series hold nothing but null, and draws the chart when one value is there (4-15)', () => {
    const html = frameWith(panel, [{ refId: 'A', name: 'a', labels: {}, times: [1, 2], values: [null, null] }])
    expect(html).toContain('data-testid="panel-all-null"')
    expect(html).toContain('every value in them is empty (null)')
    expect(html).not.toContain('data-testid="panel-no-data"')
    const some = frameWith(panel, [{ refId: 'A', name: 'a', labels: {}, times: [1, 2], values: [null, 3] }])
    expect(some).not.toContain('data-testid="panel-all-null"')
    const stat = frameWith({ ...panel, kind: 'stat' }, [{ refId: 'A', name: 'a', labels: {}, times: [1, 2], values: [null, null] }])
    expect(stat).not.toContain('data-testid="panel-all-null"')
  })
})

describe('the frame of a panel', () => {
  it('has no ground and no border when the panel is transparent, and the card ground otherwise', () => {
    const clear = frameWith({ ...panel, ext: { transparent: true } }, null)
    expect(clear).toContain('data-transparent="true"')
    expect(clear).toContain('bg-transparent')
    const card = frameWith(panel, null)
    expect(card).not.toContain('data-transparent')
    expect(card).toContain('bg-bg-layer-default')
  })
})
