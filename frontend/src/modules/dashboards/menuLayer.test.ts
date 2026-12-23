import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mount, type Mounted } from '@/testing/renderTest'
import { createElement, type ReactNode } from 'react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'

import { ModalOverlay } from '@/components/ModalOverlay'
import en from '@/i18n/locales/en.json'
import PanelMenu from './PanelMenu'
import { ValueMenu } from './panels/ValueMenu'
import { addDashboardsStrings } from './strings'

// the fake page has no <html> element for the console's own i18next to set the language on
vi.mock('@/i18n', () => ({ default: { addResourceBundle: () => undefined } }))
vi.mock('@/components/ResourceDetailContext',() => ({ useResourceDetail: () => ({ open: () => undefined }) }))

// a window's focus trap asks the fake page for its controls; it has none to give
Object.assign(Object.getPrototypeOf(document.createElement('div')), { querySelectorAll: () => [], querySelector: () => null })

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const around = (el: ReactNode) => createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, el))
const draw = async (el: ReactNode) => {
  mounted = await mount(around(el))
  return mounted
}
// a window first, then a window opened from it, as a person opens them
const drawInWindows = async (el: ReactNode) => {
  const m = await draw(createElement(ModalOverlay, { children: null }))
  await m.render(around(inWindows(el)))
  return m
}
const z = (m: Mounted, id: string) => Number(m.find(id)?.style.zIndex)
const windowZ = (m: Mounted) => Number(m.findAll((n) => String(n.attributes?.class ?? '').includes('bg-black/50')).at(-1)?.style.zIndex)

const panelMenu = createElement(PanelMenu, {
  label: 'menu', tableView: false, canTable: true, showQueries: false, onTable: () => undefined, onQueries: () => undefined, explore: null, onCsv: null, actions: {},
})
const valueMenu = createElement(ValueMenu, {
  items: { chips: [], links: [] }, entries: [{ key: 'a', testId: 'a', label: 'a' }], anchor: { left: 0, right: 0, top: 0, bottom: 0 }, onClose: () => undefined,
})
const inWindows = (el: ReactNode) => createElement(ModalOverlay, { children: createElement(ModalOverlay, { children: el }) })

describe('a menu drawn on the page', () => {
  it('keeps the page layer outside a window', async () => {
    const m = await draw(panelMenu)
    await m.click(m.find('panel-menu'))
    expect(z(m, 'panel-menu-list')).toBe(50)
  })

  it('is above the window it is opened in, a window opened from a window too', async () => {
    const m = await drawInWindows(panelMenu)
    await m.click(m.find('panel-menu'))
    expect(windowZ(m)).toBeGreaterThan(1200)
    expect(z(m, 'panel-menu-list')).toBe(windowZ(m) + 1)
  })

  it('is above a window with a layer of its own', async () => {
    const m = await draw(createElement(ModalOverlay, { zIndex: 1400, children: valueMenu }))
    expect(z(m, 'value-menu')).toBe(1401)
  })

})
