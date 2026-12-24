import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { Frame } from '../queries'
import HeatmapPanel from './HeatmapPanel'

// A heatmap nobody has dragged on draws no destination bar and so asks no source (the bar's hooks run inside it).
const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const frame = (le: string): Frame => ({ refId: 'A', name: le, labels: { le }, times: [0, 60], values: [1, 2] })
const base = { panel: { kind: 'heatmap' } as Panel, title: 't', result: { frames: [frame('0.1'), frame('1')], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 120_000 }
const draw = (cluster?: string) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(HeatmapPanel, { ...base, cluster })))

describe('the heatmap before an area is chosen', () => {
  it('draws the picture and no bar, with a cluster or without', () => {
    for (const c of [undefined, 'c']) {
      const html = draw(c)
      expect(html).toContain('data-testid="heatmap-panel"')
      expect(html).not.toContain('heatmap-select')
      expect(html).not.toContain('heatmap-selection')
    }
  })
})
