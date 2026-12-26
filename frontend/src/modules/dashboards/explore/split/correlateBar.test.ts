import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../../strings'
import type { PanelResult } from '../../panels/common'
import CorrelateBar from './CorrelateBar'

// the cluster's features (the trace namespace attribute) are read through a query client this render has none of
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ traces: {} }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const logs: PanelResult = { frames: [], moreSeries: 0, logsTruncated: false, logs: [{ ts: '', namespace: 'apps', pod: 'web-1', container: 'web', line: 'x' }] }
const draw = (result: PanelResult | null, offered: Array<'prometheus' | 'loki' | 'tempo'>) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(CorrelateBar, { result, store: 'loki', offered, onPick: vi.fn() })))

describe('the correlation buttons', () => {
  it('list the fields of the answer and open no query until one is pressed', () => {
    const html = draw(logs, ['prometheus', 'loki', 'tempo'])
    expect(html).toContain('pod=web-1')
    expect(html).not.toContain('data-testid="explore-correlate-choices"')
  })
  it('are not drawn without an answer, or when no other store is offered', () => {
    expect(draw(null, ['prometheus', 'loki'])).toBe('')
    expect(draw(logs, ['loki'])).toBe('')
  })
})
