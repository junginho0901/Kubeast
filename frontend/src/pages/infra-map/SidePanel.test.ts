import { createElement } from 'react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import en from '@/i18n/locales/en.json'
import { podMap, reads, svc } from './fixtures.test-util'
import { buildInfraMap } from './model'
import SidePanel from './SidePanel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const model = buildInfraMap(
  reads({
    pods: podMap(Array.from({ length: 140 }, () => ({ health: 1 as const }))),
    services: { items: [svc('kubernetes', null, 'default')] },
    routes: { items: [{ name: 'away', namespace: 'shop', rules: [{ backendRefs: [{ name: 'x', namespace: 'other' }] }] }] },
    clusterWide: false,
  }),
)

const render = () => renderToStaticMarkup(
  createElement(
    I18nextProvider,
    { i18n },
    createElement(
      MemoryRouter,
      null,
      createElement(SidePanel, { model, selected: null, onSelect: () => {}, onNamespace: () => {}, shown: { services: true, entries: true }, onShown: () => {}, podLinesLeft: 0, entryLinesLeft: 3 }),
    ),
  ),
)

describe('the list beside the map', () => {
  let markup = ''
  beforeAll(() => {
    markup = render()
  })

  it('lists a Service with no selector and a route whose backend was not read, which are no problem', () => {
    expect([model.services[0].state, model.entries[0].state]).toEqual(['unknown', 'unknown'])
    expect(markup).toContain('default/kubernetes')
    expect(markup).toContain('shop/away')
  })

  it('keeps the place a selection is announced in, before anything is selected', () => {
    expect(markup).toContain('<div aria-live="polite" class="empty:-mb-4"></div>')
  })

  it('offers the rest of a long list and says how many lines are not drawn', () => {
    expect(markup).toContain('Show more (40 left)')
    expect(markup).toContain('lines not drawn: 3')
  })
})
