import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it } from 'vitest'
import { PodDeleteChoice } from './PodDeleteChoice'
import type { SeenState } from './podRemoval'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: {} } }, interpolation: { escapeValue: false } })
})
const draw = (seen: SeenState) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null, createElement(PodDeleteChoice, {
  namespace: 'shop', mode: 'delete', onMode: () => {}, terminating: false, noController: null, evictRefusal: null, pdb: null, onRetry: () => {}, busy: false, seen,
}))))

describe('the Delete window of a pod the drawer may not know yet', () => {
  it('says the pod is being read while it is, and says it could not confirm the pod when the read failed', () => {
    expect(draw('reading')).toContain('pod-seen-reading')
    expect(draw('reading')).not.toContain('pod-seen-unknown')
    expect(draw('unknown')).toContain('Could not confirm this is the pod you were looking at.')
    expect(draw('known')).not.toContain('pod-seen')
  })
})
