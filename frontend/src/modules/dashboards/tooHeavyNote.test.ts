import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { addDashboardsStrings } from './strings'
import { ReadNote } from './PanelFrame'
import { panelShown } from './panelState'
import type { Panel } from './model'

// Two different 422s reach a panel as too_heavy: the metrics store stopped the query at its limit, or the query pool refused an
// answer of more than 500,000 samples. The panel's body says the server's reason, so the person can tell which and what to change.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en }, ko: { translation: ko } },
    interpolation: { escapeValue: false },
  })
  addDashboardsStrings(i18n)
})

const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } as Panel
const refusal = (detail: string) => Object.assign(new Error('x'), { response: { status: 422, data: { detail } } })
const read = (error: unknown) => ({ result: null, loading: false, refreshing: false, unavailable: false, error })
const draw = (error: unknown, lng = 'en') => {
  void i18n.changeLanguage(lng)
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ReadNote, { panel, read: read(error), onQueries: () => {} })))
}

const STORE = 'the metrics store stopped this query at its limit: it took longer than the store\'s time limit. Take a shorter range, a longer step or a narrower selector'
const POOL = 'the answer holds more than 500,000 samples: take a longer step or a narrower query'

describe('the body of a panel whose query is too heavy to read', () => {
  it('says the server reason of a query the store stopped', () => {
    const html = draw(refusal(STORE))
    expect(html).toContain('data-testid="panel-too-heavy"')
    expect(html).toContain('This query is too heavy to read: ')
    expect(html).toContain('the metrics store stopped this query at its limit')
    expect(html).not.toContain('500,000 samples')
  })

  it('says the server reason of an answer past 500,000 samples, which no store stopped', () => {
    const html = draw(refusal(POOL))
    expect(html).toContain('data-testid="panel-too-heavy"')
    expect(html).toContain('the answer holds more than 500,000 samples')
    expect(html).not.toContain('metrics store stopped')
  })

  it('says it in Korean with the same reason', () => {
    const html = draw(refusal(POOL), 'ko')
    const korean = i18n.getFixedT('ko')('dashboards.panel.tooHeavy', { reason: POOL })
    expect(korean).not.toBe(i18n.getFixedT('en')('dashboards.panel.tooHeavy', { reason: POOL }))
    expect(html).toContain(korean)
    expect(html).toContain('500,000 samples')
  })

  it('tells the floating chat the reason of either', () => {
    expect(panelShown(read(refusal(POOL)) as never, 'CPU', 'timeseries')).toMatchObject({ state: 'too_heavy', reason: expect.stringContaining('500,000 samples') })
    expect(panelShown(read(refusal(STORE)) as never, 'CPU', 'timeseries')).toMatchObject({ state: 'too_heavy', reason: expect.stringContaining('stopped this query') })
  })
})
