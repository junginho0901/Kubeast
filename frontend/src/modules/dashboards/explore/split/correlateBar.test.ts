import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../../strings'
import type { PanelResult } from '../../panels/common'
import CorrelateBar from './CorrelateBar'
import { mount } from '../../renderTest'

// the cluster's features (the trace namespace attribute) are read through a query client this render has none of
const traces = vi.hoisted(() => ({ said: {} as { namespaceAttribute?: string; stores?: string[] } }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ traces: { stores: ['tempo'], ...traces.said } }) }))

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

// a press on a field, then the queries it lists
async function choices(field: string, onPick = vi.fn()) {
  const m = await mount(createElement(I18nextProvider, { i18n }, createElement(CorrelateBar, { result: logs, store: 'loki', offered: ['loki', 'tempo'], onPick })))
  await m.click(m.findAll((n) => n.attributes['data-testid'] === 'explore-correlate-field' && n.textContent.includes(field))[0])
  return m
}

describe('the traces query of a field', () => {
  afterEach(() => { traces.said = {} })

  it('names the namespace by the attribute the cluster says its traces hold', async () => {
    traces.said = { namespaceAttribute: 'team.space' }
    const onPick = vi.fn()
    const m = await choices('namespace=apps', onPick)
    await m.click(m.find('explore-correlate-pick'))
    expect(onPick.mock.calls[0][0].expr).toBe('{ resource.team.space = "apps" }')
    await m.unmount()
  })

  it('is not opened on a Jaeger cluster, which needs a service, and says why', async () => {
    traces.said = { stores: ['jaeger'] }
    const m = await choices('pod=web-1')
    const pick = m.find('explore-correlate-pick')
    expect(m.props(pick).disabled).toBe(true)
    expect(pick!.textContent).toContain('Jaeger searches only by service name')
    await m.unmount()
  })
})
