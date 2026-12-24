import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import HistogramPanel from './HistogramPanel'

// A histogram on a dashboard with a filter or a data link draws a legend ⋯ for each series that has a menu. With dozens of
// series that line was as tall as its rows: the legend keeps to about three rows and scrolls inside itself, the bars
// keep their height, and every series' ⋯ is still in the page for the keyboard.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const qc = new QueryClient()
const env = () => ({ cluster: 'c1', rowEnv: { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [] } })
const panel: Panel = { kind: 'histogram', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], fieldDefaults: { links: [{ title: 'open ${__field.labels.pod}', url: 'https://example.com/p?x=${__field.labels.pod}' }] } }
const frames = (n: number) => Array.from({ length: n }, (_, i) => ({ refId: 'A', name: `s${i}`, labels: { pod: `p${i}` }, times: [1, 2, 3, 4], values: [i, i + 1, i + 2, i + 3] }))
const draw = (n: number) => renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n },
  createElement(HistogramPanel, { panel, title: 'x', result: { frames: frames(n), moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 4000, ...env() })))))
const legend = (html: string) => /<ul[^>]*data-testid="histogram-legend"[^>]*>/.exec(html)?.[0] ?? ''
const count = (html: string, part: string) => html.split(part).length - 1

describe('the legend of a histogram with many series', () => {
  it('has a height limit and scrolls inside itself, and gives the bars none of its rows', () => {
    const tag = legend(draw(40))
    expect(tag).toContain('max-h-[4.5rem]')
    expect(tag).toContain('overflow-y-auto')
    // the ⋯ buttons stand 4px above and below their row: the padding keeps the first one's top whole inside the scroll box
    expect(tag).toContain('py-1')
    expect(tag).toContain('shrink-0')
  })

  it('still has every series\' ⋯ in the page, so the keyboard reaches each one', () => {
    expect(count(draw(40), 'data-testid="histogram-row-menu"')).toBe(40)
  })

  it('holds the same limit for a few series, which fit in it', () => {
    const html = draw(3)
    expect(legend(html)).toContain('max-h-[4.5rem]')
    expect(count(html, 'data-testid="histogram-row-menu"')).toBe(3)
  })
})
