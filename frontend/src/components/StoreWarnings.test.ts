import { createElement } from 'react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { StoreWarnings } from './StoreWarnings'
// the server's words, read from where they are written: a change there fails here
import storeurl from '../../../services/pkg/storeurl/storeurl.go?raw'

const said = (name: string) => new RegExp(`const ${name} = "((?:[^"\\\\]|\\\\.)*)"`).exec(storeurl)![1]
const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
const text = async (lng: string, warning: string) => {
  await i18n.changeLanguage(lng)
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(StoreWarnings, { warnings: [warning] })))
    .replace(/<[^>]*>/g, '').replace(/&#x27;/g, "'").replace(/&quot;/g, '"')
}

describe('the two warnings about the registration of a metrics store', () => {
  it.each(['MixedClustersWarning', 'ServiceValueWarning'])('%s: the server\'s words in English, the screen\'s own in Korean', async (name) => {
    expect(await text('en', said(name))).toBe(said(name))
    const korean = await text('ko', said(name))
    expect(korean).not.toBe(said(name))
    expect(korean).toMatch(/[가-힣]/)
  })

  it('any other warning is shown as it came', async () => {
    expect(await text('ko', 'PromQL warning: something else')).toBe('PromQL warning: something else')
  })
})
