import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

// a server render has no box (0 by 0), so the tile's size is given: wide and short, or narrow
const sized = vi.hoisted(() => ({ box: { width: 600, height: 100 } }))
vi.mock('../screenHooks', async (original) => {
  const real = await original<typeof import('../screenHooks')>()
  return { ...real, useBox: () => [() => {}, sized.box], usePanelHeight: () => 100 }
})

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import StatPanel from './StatPanel'

// The stat panel's wide layout is read from the option and the text mode in the panel itself: the pure rule alone would pass
// with the panel not asking for it.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const qc = new QueryClient()
const frames = [{ refId: 'A', name: 'alpha', labels: {}, times: [1, 2], values: [1, 7] }]
const draw = (options: Record<string, unknown>, unit?: string) => {
  const panel: Panel = { kind: 'stat', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], title: 'T', options, fieldDefaults: { unit } }
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(StatPanel, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 1 })))))
}

describe('the stat panel wide layout', () => {
  it('sets the name beside the value of a wide, short tile with the text mode value and name', () => {
    sized.box = { width: 600, height: 100 }
    expect(draw({ textMode: 'value_and_name' })).toContain('data-layout="wide"')
  })
  it('keeps the name above the value when wideLayout is false', () => {
    sized.box = { width: 600, height: 100 }
    expect(draw({ textMode: 'value_and_name', wideLayout: false })).toContain('data-layout="stacked"')
  })
  it('does not apply to another text mode, even with the name shown', () => {
    sized.box = { width: 600, height: 100 }
    expect(draw({ textMode: 'name' })).toContain('data-layout="stacked"')
    expect(draw({ textMode: 'auto' })).toContain('data-layout="stacked"')
  })
  it('keeps a narrow tile stacked', () => {
    sized.box = { width: 200, height: 100 }
    expect(draw({ textMode: 'value_and_name' })).toContain('data-layout="stacked"')
  })
})

describe('a stat value in a tile too narrow for its unit', () => {
  it('cuts the unit, not the number, and says the whole value on hover', () => {
    sized.box = { width: 60, height: 60 }
    const html = draw({}, 'reqps')
    const [figure] = html.match(/<span[^>]*data-testid="stat-figure".*?<\/span><\/span>/)!
    expect(figure).toMatch(/title="7[^"]*req\/s"/)
    expect(figure).toMatch(/<span class="max-w-full shrink-0 truncate"[^>]*data-testid="stat-number"[^>]*>7</)
    expect(figure).toMatch(/<span class="min-w-0 truncate font-medium"[^>]*>[^<]*req\/s/)
  })
})
