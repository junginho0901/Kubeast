import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { mount, type Mounted } from '@/testing/renderTest'
import { createElement } from 'react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import { ModalOverlay } from '@/components/ModalOverlay'
import en from '@/i18n/locales/en.json'
import { WorkloadRowMenu } from './WorkloadRowMenu'

// a window's focus trap asks the fake page for its controls; it has none to give
Object.assign(Object.getPrototypeOf(document.createElement('div')), { querySelectorAll: () => [], querySelector: () => null })

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const rowMenu = createElement(WorkloadRowMenu, { kind: 'Deployment', name: 'web', onPick: () => undefined })
const around = (inside: boolean) => createElement(I18nextProvider, { i18n }, createElement(ModalOverlay, { children: inside ? createElement(ModalOverlay, { children: rowMenu }) : null }))

describe('a list row menu drawn on the page', () => {
  it('is above the window it is opened in', async () => {
    // a window first, then a window opened from it, as a person opens them
    const m = (mounted = await mount(around(false)))
    await m.render(around(true))
    const button = m.find('workload-row-menu')!
    button.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0 })
    await m.click(button)
    const windowZ = Number(m.findAll((n) => String(n.attributes?.class ?? '').includes('bg-black/50')).at(-1)?.style.zIndex)
    const menu = m.findAll((n) => n.attributes?.role === 'menu')[0]
    expect(Number(menu.style.zIndex)).toBe(windowZ + 1)
  })
})
