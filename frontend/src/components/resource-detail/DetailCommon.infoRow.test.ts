import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { InfoRow } from './DetailCommon'

vi.mock('@/components/FieldDocHint', () => ({ FieldDocHint: () => createElement('span', { 'data-testid': 'field-doc-hint' }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', ns: ['translation', 'detail'], defaultNS: 'translation', resources: { en: { translation: en, detail: {} } }, interpolation: { escapeValue: false } })
})
const row = (label: string, field?: { apiVersion: string; kind: string; path: string }) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(InfoRow, { label, value: 'x', field })))

describe('InfoRow: the help mark beside a label', () => {
  it('stays with the label\'s last word, so it never drops to a line of its own', () => {
    const out = row('External traffic policy', { apiVersion: 'v1', kind: 'Service', path: 'spec.externalTrafficPolicy' })
    expect(out).toMatch(/External traffic <span class="[^"]*whitespace-nowrap[^"]*">policy<span data-testid="field-doc-hint"><\/span><\/span>/)
  })
  it('gives back the few pixels the mark takes beyond the 140px name column, so a label that fits alone still fits with it', () => {
    expect(row('Session affinity', { apiVersion: 'v1', kind: 'Service', path: 'spec.sessionAffinity' })).toMatch(/<span class="[^"]*-mr-1[^"]*">affinity/)
  })
  it('draws a row with no mark, or a one-word label, as before', () => {
    expect(row('Type')).not.toContain('whitespace-nowrap')
    expect(row('Type', { apiVersion: 'v1', kind: 'Service', path: 'spec.type' })).toMatch(/<span class="[^"]*whitespace-nowrap[^"]*">Type<span data-testid="field-doc-hint">/)
  })
})
