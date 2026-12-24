import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import { obsSourcesOf } from '@/utils/obsSources'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { HeatGrid } from './distribution'
import HeatmapSelectBar from './HeatmapSelectBar'

// the bar's two hooks read the console's contexts: with no source on and no AI grant, the zoom button is all the bar can offer
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => obsSourcesOf({ cluster: 'c', permissionsReady: true, can: () => false } as never) }))
vi.mock('../ai/analysis/useAnalysis', () => ({ useAnalysisAccess: () => false }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const grid = { times: [100, 160, 220], rows: [{ label: '1', upper: 1 }], cells: [[1, 1, 1]], max: 1, fromLe: false, turned: false, folded: false, notes: [] } as unknown as HeatGrid
const draw = (onZoom?: (a: number, b: number) => void) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n },
  createElement(HeatmapSelectBar, { panel: { kind: 'heatmap' } as Panel, cluster: 'c', grid, frames: [], unit: undefined, selection: { c0: 0, c1: 1, r0: 0, r1: 0 }, fromMs: 0, toMs: 400_000, onZoom, onClose: () => {} }))))

describe('the zoom button of the area bar', () => {
  it('is offered only where the panel can zoom the dashboard', () => {
    expect(draw(() => {})).toContain('data-testid="heatmap-zoom"')
    expect(draw(() => {})).toContain('Zoom to this time')
    expect(draw()).not.toContain('heatmap-zoom')
  })
})
