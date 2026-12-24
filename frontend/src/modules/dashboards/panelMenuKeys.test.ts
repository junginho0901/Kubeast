import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'
import { act, createElement } from 'react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'

import en from '@/i18n/locales/en.json'
import PanelMenu from './PanelMenu'
import { addDashboardsStrings } from './strings'

// the fake page has no <html> element for the console's own i18next to set the language on
vi.mock('@/i18n', () => ({ default: { addResourceBundle: () => undefined } }))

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

// the fake page has no focus of its own: the list's buttons and the menu's button are given one that the page remembers
const page = () => document as unknown as { activeElement: FakeNode | null }
const focusable = (n: FakeNode) => { n.focus = () => { page().activeElement = n } }

async function openMenu() {
  mounted = await mount(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(PanelMenu, {
    label: 'menu', tableView: false, canTable: true, showQueries: false, onTable: () => undefined, onQueries: () => undefined,
    explore: null, onCsv: () => undefined, actions: { enlarge: () => undefined },
  }))))
  const m = mounted
  const button = m.find('panel-menu')!
  focusable(button)
  button.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0 })
  // the list is not there yet: every button drawn on the page afterwards answers the menu's query
  const proto = Object.getPrototypeOf(button) as { querySelectorAll?: () => FakeNode[] }
  proto.querySelectorAll = function (this: FakeNode) {
    const out = m.findAll((n) => n.nodeName === 'BUTTON' && this.childNodes.includes(n))
    out.forEach(focusable)
    return out
  }
  return { m, button }
}
afterEach(() => {
  const proto = Object.getPrototypeOf(document.createElement('div')) as { querySelectorAll?: unknown }
  delete proto.querySelectorAll
  page().activeElement = null
  vi.restoreAllMocks()
})

const key = async (m: Mounted, id: string, k: string) => {
  const preventDefault = vi.fn()
  await act(async () => { (m.props(m.find(id)).onKeyDown as (e: object) => void)({ key: k, preventDefault, stopPropagation: () => undefined }) })
  return preventDefault
}
const focused = () => page().activeElement?.attributes['data-testid']

// what the shared Menu listens for on the page: Escape, and a scroll that moves its button
const onPage = (type: string) => {
  const heard: ((e: object) => void)[] = []
  vi.spyOn(document, 'addEventListener').mockImplementation(((t: string, fn: (e: object) => void) => { if (t === type) heard.push(fn) }) as never)
  return heard
}

describe('the panel menu by keyboard', () => {
  it('takes the focus to the first item, moves with the arrows, Home and End, and gives it back on Escape and Tab', async () => {
    const { m, button } = await openMenu()
    const keys = onPage('keydown')
    await m.click(button)
    expect(focused()).toBe('panel-menu-enlarge')
    await key(m, 'panel-menu-list', 'ArrowDown')
    expect(focused()).toBe('panel-menu-queries')
    await key(m, 'panel-menu-list', 'End')
    expect(focused()).toBe('panel-menu-csv')
    await key(m, 'panel-menu-list', 'ArrowDown')
    expect(focused()).toBe('panel-menu-enlarge')
    await key(m, 'panel-menu-list', 'ArrowUp')
    expect(focused()).toBe('panel-menu-csv')
    await key(m, 'panel-menu-list', 'Home')
    expect(focused()).toBe('panel-menu-enlarge')
    await act(async () => { keys.at(-1)!({ key: 'Escape', preventDefault: () => undefined, stopPropagation: () => undefined }) })
    expect(m.find('panel-menu-list')).toBeNull()
    expect(focused()).toBe('panel-menu')
    await m.click(button)
    // Tab is not stopped on its way up: the window that holds the button keeps it in
    const stopPropagation = vi.fn()
    await act(async () => { (m.props(m.find('panel-menu-list')).onKeyDown as (e: object) => void)({ key: 'Tab', preventDefault: stopPropagation, stopPropagation }) })
    expect(stopPropagation).not.toHaveBeenCalled()
    expect(m.find('panel-menu-list')).toBeNull()
    expect(focused()).toBe('panel-menu')
  })

  it('stays open when something else scrolls, and gives the focus back to its button when the button moves', async () => {
    const { m, button } = await openMenu()
    const listeners = onPage('scroll')
    await m.click(button)
    expect(focused()).toBe('panel-menu-enlarge')
    await act(async () => { listeners.at(-1)!({ target: document.createElement('div') }) })
    expect(m.find('panel-menu-list')).not.toBeNull()
    await act(async () => { listeners.at(-1)!({ target: button.parentNode }) })
    expect(m.find('panel-menu-list')).toBeNull()
    expect(focused()).toBe('panel-menu')
  })

  it('opens on the last item with ArrowUp on its button', async () => {
    const { m } = await openMenu()
    await key(m, 'panel-menu', 'ArrowUp')
    expect(focused()).toBe('panel-menu-csv')
  })
})
